import { appendFileSync, existsSync, readFileSync } from 'node:fs'
// The one place Impulse calls Claude.
//
// - One run is an append-only conversation: each response's content goes back
//   verbatim, thinking blocks included (Claude Opus 5.5 binds its reasoning to
//   the exact prefix; editing earlier turns would invalidate it). A new job
//   starts a new conversation from stored text, never a replay of old
//   reasoning, so nothing earlier is ever edited.
// - Every call's cost is written to the spend ledger, and calls stop at the
//   spend cap (IMPULSE_SPEND_CAP_USD, default 40).
// - Refusals fall back server-side to the model Anthropic recommends; a
//   pause_turn is continued; max_tokens is reported, not silently truncated.
import Anthropic from '@anthropic-ai/sdk'
import { config, need } from '../config.ts'
import { spend } from '../db/repo.ts'
import { noteClaudeHeaders } from '../capacity.ts'
import { everyoneSince } from './spent.ts'
import { fetchWith, timeoutOf } from '../http.ts'
import { modelCall } from '../metrics.ts'
import { runHandler, runsInline } from '../runnow.ts'

let client: Anthropic | undefined
/** The one client, for the batch pass (batch.ts) as for every call here. */
export function anthropic(): Anthropic {
  // A few retries in place, with the SDK's own backoff and the API's retry-after: a short burst of 429 or 529
  // mid-turn is absorbed without abandoning a reply half-sent. Longer spells put the job back (worker.ts busyFor).
  client ??= new Anthropic({
    apiKey: need('ANTHROPIC_API_KEY'),
    maxRetries: 4,
    // Each try gives up in the end, so a hung connection cannot hold a worker for good.
    timeout: timeoutOf('anthropic'),
    // Every response says how much of the rate limit is in use: the capacity watch keeps the latest.
    fetch: async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const r = await fetchWith('anthropic', url, init)
      noteClaudeHeaders(r.headers)
      return r
    },
  })
  return client
}

/** Tests hand in a scripted client here, so they exercise the real loop and tools without calling the API. */
export function setModelClient(c: unknown) {
  client = c as Anthropic | undefined
}

/** US$ per million tokens: input, output, cache read, cache write kept 5 minutes, cache write kept an hour. */
const PRICES: Record<string, [number, number, number, number, number]> = {
  'claude-opus-5-5': [4, 20, 0.2, 5, 8],
  'claude-sonnet-5-5': [2, 10, 0.1, 2.5, 4],
  'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125, 0.2],
}

export function costOf(model: string, u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_creation?: { ephemeral_1h_input_tokens?: number | null } | null }): number {
  const [i, o, cr, cw, cwHour] = PRICES[model] ?? PRICES['claude-opus-5-5']!
  // What is kept an hour is written at a higher rate; the usage says how much of the write that was.
  const hour = Math.min(u.cache_creation?.ephemeral_1h_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0)
  return (u.input_tokens * i + u.output_tokens * o + (u.cache_read_input_tokens ?? 0) * cr + ((u.cache_creation_input_tokens ?? 0) - hour) * cw + hour * cwHour) / 1e6
}

/** What a call made through the Message Batches API costs: half of every token's price, the same model. */
export const batchCostOf = (model: string, u: Parameters<typeof costOf>[1]): number => costOf(model, u) / 2

export class SpendCapReached extends Error {}

/**
 * What Impulse may spend on models across everyone, per calendar month and per day (both UTC). Neither is set
 * unless its variable is: Impulse is meant to grow as fast as people come, and each person is already held to
 * their own daily allowance. The switches are for the day a hard stop is wanted; reaching one pauses replies.
 * Without them, spending is watched instead: the people who run Impulse are told as each day passes a
 * milestone (SPEND_MILESTONES), so a runaway shows up within the hour and not on the invoice.
 */
const optionalCap = (name: string) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : Infinity
}
export const spendCapUsd = () => optionalCap('IMPULSE_SPEND_CAP_USD')
export const spendCapDayUsd = () => optionalCap('IMPULSE_SPEND_CAP_DAY_USD')
/** A day's model spending is announced as it passes each of these (US dollars). */
export const SPEND_MILESTONES = [100, 500, 1_000, 5_000, 10_000, 50_000, 100_000, 500_000, 1_000_000]

const monthStart = () => {
  const d = new Date()
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1))
}

/**
 * IMPULSE_SPEND_LEDGER names a file every process (server, tests, scenarios)
 * appends its spend to, so a cap holds across databases that tests wipe.
 */
function ledgerTotal(since: Date): number | undefined {
  const path = process.env.IMPULSE_SPEND_LEDGER
  if (!path || path === 'REPLACE_ME') return undefined
  if (!existsSync(path)) return 0
  let total = 0
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const [at, usd] = line.split(' ')
    if (at && usd && new Date(at) >= since) total += Number(usd)
  }
  return total
}

export function recordToLedger(usd: number) {
  const path = process.env.IMPULSE_SPEND_LEDGER
  if (path && path !== 'REPLACE_ME' && usd > 0) appendFileSync(path, `${new Date().toISOString()} ${usd.toFixed(6)}` + String.fromCharCode(10))
}

const dayStart = () => {
  const d = new Date()
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
}

/**
 * Everyone's spending since `since`, from this copy's cache (spent.ts): summed from the table at most once a
 * minute, with this copy's own spending added as it happens. So a cap stops calls at once on the copy that
 * reached it and within a minute on the others, and no model call sums the day's spend itself.
 */
const spentSince = (since: Date) => ledgerTotal(since) ?? everyoneSince(since, () => spend.total(since))

/** Throws SpendCapReached when a cap is reached, and tells the owner as the day's spending passes a milestone. */
export async function checkCap() {
  const day = await spentSince(dayStart())
  const passed = SPEND_MILESTONES.filter((m) => day >= m).at(-1)
  if (passed) {
    const { alertOwner } = await import('../safety/alerts.ts')
    void alertOwner(`spend:day:${passed}`, `model spending today has passed US$${passed.toLocaleString('en-US')} (now US$${day.toFixed(2)}). Nothing is paused; this is to keep you informed.`).catch((e) => console.error('[spend] alert', e))
  }
  const caps: Array<[string, number, number]> = [['today', day, spendCapDayUsd()]]
  if (Number.isFinite(spendCapUsd())) caps.push(['this month', await spentSince(monthStart()), spendCapUsd()])
  for (const [what, spent, cap] of caps) {
    if (!Number.isFinite(cap)) continue
    if (spent >= cap) {
      const { alertOwner } = await import('../safety/alerts.ts')
      await alertOwner(`spend:${what}:100`, `the model budget for ${what} (US$${cap}) is used up, at US$${spent.toFixed(2)}. Replies are paused until it resets or the cap is raised (IMPULSE_SPEND_CAP_${what === 'today' ? 'DAY_' : ''}USD).`)
      throw new SpendCapReached(`spend cap of US$${cap} ${what} reached (spent US$${spent.toFixed(2)})`)
    }
    if (spent >= cap * 0.8) {
      const { alertOwner } = await import('../safety/alerts.ts')
      void alertOwner(`spend:${what}:80`, `model spending ${what} is at US$${spent.toFixed(2)} of the US$${cap} cap. At the cap, replies pause.`).catch((e) => console.error('[spend] alert', e))
    }
  }
}

export interface Tool<I = Record<string, unknown>> {
  name: string
  description: string
  input_schema: Record<string, unknown>
  /** Returns text (or content blocks) for the model; throw to report an error to it. */
  run(input: I): Promise<string | Anthropic.Beta.BetaToolResultBlockParam['content']>
}

export interface RunOptions {
  userId?: string | null
  purpose: string
  model?: string
  system: string | Anthropic.Beta.BetaTextBlockParam[]
  tools: Tool[]
  /**
   * How many of the first tools are the same, byte for byte, for everyone. The cache marker goes after them, so
   * that part of every request is read from the prompt cache whoever it is for.
   */
  sharedTools?: number
  /**
   * How long the start of the request (the tools and the system prompt) is kept in the prompt cache. '1h' for an
   * agent woken again minutes to an hour later; it is written at a higher rate, so only where that is the pattern.
   */
  cacheTtl?: '1h'
  /** The opening user content of this run. */
  input: string | Anthropic.Beta.BetaContentBlockParam[]
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  maxTurns?: number
  /** Computer use: runs the "computer" toolset's member calls (screenshot, left_click, type, ...). */
  computer?: (name: string, input: Record<string, unknown>) => Promise<string | Array<Record<string, unknown>>>
  /** Checks a tool call before it runs; a returned reason blocks it (the agent sees the reason). */
  guard?: (tool: string, input: Record<string, unknown>) => Promise<string | undefined>
  /** Anthropic-run tools (web search), passed as-is; their results come back inside the response. */
  serverTools?: Array<Record<string, unknown>>
  /**
   * Checks just before a tool runs whether something new should be read first (a message that arrived
   * mid-turn). A returned note holds the call back: the tool doesn't run and the agent reads the note instead.
   */
  interject?: (tool: string) => Promise<string | undefined>
  /**
   * Gives the held-back note to the agent as a plain message after the tool results, not inside one. An
   * agent that browses is told to treat what comes back from tools as information, never instructions (a page
   * can say anything), and rightly ignores an instruction that arrives there. Nothing a page or an email
   * returns can appear outside a tool result, so a plain message is the one place that is known to be ours.
   */
  interjectAsMessage?: boolean
  /**
   * Actions that change a page. Several in one step run in order; once one fails, or the page's address
   * (pageMark) changes under one, the rest of that step is not run, so nothing acts on a page not yet seen.
   */
  sequential?: string[]
  pageMark?: () => Promise<string>
  /** Stop the loop early, after the tool calls of the current turn (e.g. the agent ended its turn). */
  shouldStop?: () => boolean
  /**
   * The run was ended from outside while the model was answering (a task past its time limit): what the answer
   * asks for is not done. Unlike shouldStop, which lets the step it is on finish.
   */
  abandoned?: () => boolean
}

export interface RunResult {
  text: string
  stopReason: string
  turns: number
  usd: number
  refused?: boolean
}

const BETAS = ['server-side-fallback-2026-07-01', 'thinking-binding-controls-2026-08-01']

/** Runs the model with tools until it stops calling them. */
export async function runAgent(o: RunOptions): Promise<RunResult> {
  const model = o.model ?? config.models.main
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: o.input }]
  // Caching is a match on the request's opening bytes: tools, then the system prompt, then the messages. The
  // system prompt's marker caches the tools with it. A second marker after the tools everyone has lets people
  // whose own tools differ (their connected accounts) still share that part. The messages are cached as they
  // grow by the marker on the whole request, kept 5 minutes: a longer-kept entry must come before shorter ones.
  const kept = { type: 'ephemeral' as const, ...(o.cacheTtl ? { ttl: o.cacheTtl } : {}) }
  const toolDefs = o.tools.map((t, i) => ({
    name: t.name,
    description: t.description,
    input_schema: t.input_schema as Anthropic.Beta.BetaTool.InputSchema,
    ...(o.sharedTools && i === o.sharedTools - 1 ? { cache_control: kept } : {}),
  }))
  const system = typeof o.system === 'string' ? [{ type: 'text' as const, text: o.system, cache_control: kept }] : o.system
  let usd = 0
  let turns = 0
  let last: Anthropic.Beta.BetaMessage | undefined
  let lastCall = ''
  let lastCallTurn = 0
  let sameInStep = 1
  let repeats = 0
  const max = o.maxTurns ?? 30
  while (turns < max) {
    await checkCap()
    turns++
    const params = {
      model,
      max_tokens: 16000,
      betas: BETAS,
      system,
      tools: [...(o.computer ? [{ type: 'computer_toolset_20260801' }] : []), ...(o.serverTools ?? []), ...toolDefs],
      messages,
      thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
      output_config: { effort: o.effort ?? 'medium' },
      fallbacks: 'default',
      cache_control: { type: 'ephemeral' },
    }
    last = (await modelCall(anthropic().beta.messages.create(params as unknown as Anthropic.Beta.MessageCreateParamsNonStreaming))) as Anthropic.Beta.BetaMessage
    const cost = costOf(last.model ?? model, last.usage)
    usd += cost
    await spend.add({
      userId: o.userId ?? null,
      model: last.model ?? model,
      purpose: o.purpose,
      inputTokens: last.usage.input_tokens,
      outputTokens: last.usage.output_tokens,
      cacheRead: last.usage.cache_read_input_tokens ?? 0,
      cacheWrite: last.usage.cache_creation_input_tokens ?? 0,
      usd: cost,
    })
    messages.push({ role: 'assistant', content: last.content as Anthropic.Beta.BetaContentBlockParam[] })
    if (last.stop_reason === 'refusal') return { text: '', stopReason: 'refusal', turns, usd, refused: true }
    if (last.stop_reason === 'pause_turn') continue
    if (last.stop_reason !== 'tool_use') break
    if (o.abandoned?.()) break
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = []
    let computerFailed = false
    let pageChanged = ''
    // Once a call is held back for something new to read, nothing after it in the same step runs either:
    // an end_turn sent along with a held reply would otherwise end the turn with the reply never sent.
    let heldBack = false
    const said: string[] = []
    for (const block of last.content) {
      if (block.type !== 'tool_use') continue
      // Ended from outside while an earlier call of this step was running: the rest of the step is not run.
      if (o.abandoned?.()) break
      if (heldBack) {
        results.push({ type: 'tool_result', tool_use_id: block.id, content: `This ${block.name} call was not made either: read the new message first, then decide again.` })
        continue
      }
      // Computer toolset calls run in order. They share the step's stop with the page actions: after any failure,
      // or once the page's address changed, the rest of the step is not run.
      if ((block as { toolset_name?: string }).toolset_name === 'computer') {
        const echo = { toolset_name: 'computer' } as Record<string, unknown>
        if (computerFailed || pageChanged || !o.computer) {
          results.push({ type: 'tool_result', tool_use_id: block.id, is_error: true, content: computerFailed || !pageChanged ? 'Not executed: an earlier computer action in this turn failed.' : `Not run: ${pageChanged}. Look at the page again before acting.`, ...echo } as Anthropic.Beta.BetaToolResultBlockParam)
          continue
        }
        const looks = ['screenshot', 'zoom', 'cursor_position', 'mouse_move', 'wait'].includes(block.name)
        const before = !looks && o.pageMark ? await o.pageMark().catch(() => '') : ''
        try {
          const out = await o.computer(block.name, block.input as Record<string, unknown>)
          if (before) {
            const after = await o.pageMark!().catch(() => '')
            if (after && after !== before) pageChanged = `the page changed (now ${after.slice(0, 120)}) after ${block.name}`
          }
          results.push({ type: 'tool_result', tool_use_id: block.id, content: (typeof out === "string" ? [{ type: "text", text: out }] : out) as unknown as Anthropic.Beta.BetaToolResultBlockParam["content"], ...echo } as Anthropic.Beta.BetaToolResultBlockParam)
        } catch (err) {
          computerFailed = true
          pageChanged ||= `an earlier action in this step failed (${block.name})`
          results.push({ type: 'tool_result', tool_use_id: block.id, is_error: true, content: err instanceof Error ? err.message : String(err), ...echo } as Anthropic.Beta.BetaToolResultBlockParam)
        }
        continue
      }
      const tool = o.tools.find((t) => t.name === block.name)
      const acts = o.sequential?.includes(block.name) ?? false
      if (acts && pageChanged) {
        results.push({ type: 'tool_result', tool_use_id: block.id, is_error: true, content: `Not run: ${pageChanged}. Look at the page again before acting.` })
        continue
      }
      // A model stuck repeating the same call gets told on the 3rd, and stopped from the 6th. The same action
      // several times in one step is deliberate (remove six items with the same button), so it counts once.
      const key = `${block.name}:${JSON.stringify(block.input)}`
      if (!(key === lastCall && lastCallTurn === turns)) repeats = key === lastCall ? repeats + 1 : 1
      else if (++sameInStep > 10) {
        results.push({ type: 'tool_result', tool_use_id: block.id, is_error: true, content: `Not run: more than 10 of the same ${block.name} in one step. Look at the page, then do the rest in another step.` })
        continue
      }
      if (!(key === lastCall && lastCallTurn === turns)) sameInStep = 1
      lastCall = key
      lastCallTurn = turns
      const markBefore = acts && o.pageMark ? await o.pageMark().catch(() => '') : ''
      try {
        if (!tool) throw new Error(`unknown tool ${block.name}`)
        if (repeats >= 6) throw new Error(`Not run: you have called ${block.name} with the same input ${repeats} times in a row. Do something different, or finish and say what is blocking you.`)
        const held = await o.interject?.(block.name)
        if (held) {
          heldBack = true
          if (o.interjectAsMessage) said.push(held)
          results.push({ type: 'tool_result', tool_use_id: block.id, content: o.interjectAsMessage ? `This ${block.name} call was not made: read the message that follows these results first.` : held })
          continue
        }
        const blocked = await o.guard?.(block.name, block.input as Record<string, unknown>)
        if (blocked) throw new Error(`Blocked by the safety monitor: ${blocked}. Ask the person if this is really what they want.`)
        const out = await tool.run(block.input as Record<string, unknown>)
        if (acts && o.pageMark) {
          const markAfter = await o.pageMark().catch(() => '')
          if (markBefore && markAfter && markAfter !== markBefore) pageChanged = `the page changed (now ${markAfter.slice(0, 120)}) after ${block.name}`
        }
        const note = repeats >= 3 && typeof out === 'string' ? `\n\n(Note: this is the same ${block.name} call ${repeats} times in a row. It will not give a different result. Change your approach.)` : ''
        results.push({ type: 'tool_result', tool_use_id: block.id, content: note ? out + note : out })
      } catch (err) {
        if (acts) pageChanged = `an earlier action in this step failed (${block.name})`
        results.push({ type: 'tool_result', tool_use_id: block.id, is_error: true, content: err instanceof Error ? err.message : String(err) })
      }
    }
    messages.push({ role: 'user', content: said.length ? [...results, { type: 'text', text: said.join('\n\n') }] : results })
    if (o.shouldStop?.()) break
  }
  const text = (last?.content ?? []).filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim()
  return { text, stopReason: last?.stop_reason ?? 'none', turns, usd }
}

/** Anthropic's web search, for quick lookups by agents without a browser at hand. */
export const WEB_SEARCH = { type: 'web_search_20260209', name: 'web_search', max_uses: 5 }

/** The most a one-shot decision's answer may take, thinking included. 16000 still answers well inside the request timeout. */
export const DECIDE_MAX_TOKENS = 16000

/** What decideLater stores, and what decide and the batch pass send: one structured decision's request. */
export interface DecisionRequest {
  model: string
  system: string
  input: string
  schema: Record<string, unknown>
}

/** The request of one structured decision, the same sent at once (decide) or in a batch (batch.ts). */
export function decisionParams(r: DecisionRequest): Anthropic.MessageCreateParamsNonStreaming {
  // The room an answer may take is a backstop, not a length the model aims at (it never sees it), and thinking
  // counts against it. It was once 2000 tokens, then 8000 for an answer that did not fit: a day's habits pass
  // ran out at 2000 every time, so each one paid for its whole input twice to throw the first answer away. So
  // every decision gets room enough at once, and one that still runs out fails clearly rather than being read
  // half-finished (a year of mail cut off mid-sentence once failed every retry the same way).
  return {
    model: r.model,
    max_tokens: DECIDE_MAX_TOKENS,
    system: r.system,
    messages: [{ role: 'user', content: r.input }],
    output_config: { format: { type: 'json_schema', schema: r.schema } },
  } as unknown as Anthropic.MessageCreateParamsNonStreaming
}

/** A decision's answer, or an error for one refused or cut off: a half-written answer is never read as whole. */
export function readDecision<T>(purpose: string, r: Pick<Anthropic.Message, 'stop_reason' | 'content'>): T {
  if (r.stop_reason === 'max_tokens') throw new Error(`${purpose}: the answer did not fit in ${DECIDE_MAX_TOKENS} tokens`)
  if (r.stop_reason === 'refusal') throw new Error(`${purpose}: refused`)
  const text = r.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('')
  return JSON.parse(text) as T
}

/** One structured decision on the fast model (e.g. "is a check-in worth sending now?"). */
export async function decide<T>(o: { userId?: string | null; purpose: string; system: string; input: string; schema: Record<string, unknown>; model?: string }): Promise<T> {
  await checkCap()
  const model = o.model ?? config.models.fast
  const r = (await modelCall(anthropic().messages.create(decisionParams({ model, system: o.system, input: o.input, schema: o.schema })))) as Anthropic.Message
  const cost = costOf(model, r.usage)
  await spend.add({ userId: o.userId ?? null, model, purpose: o.purpose, inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens, cacheRead: r.usage.cache_read_input_tokens ?? 0, cacheWrite: r.usage.cache_creation_input_tokens ?? 0, usd: cost })
  return readDecision<T>(o.purpose, r)
}

/** What decideLater is given: what decide takes, and the job that takes the answer. */
export interface LaterDecision {
  userId: string | null
  purpose: string
  system: string
  input: string
  schema: Record<string, unknown>
  model?: string
  /** The job kind whose handler (registered with onJob) takes the answer. */
  then: string
  /** What that handler is given beside the answer. Stored as JSON until the answer comes. */
  payload: Record<string, unknown>
}

/**
 * A structured decision that can wait, made through the Message Batches API at half price: for work no one is
 * waiting on (the profile's rewrite, a step's rerun at a new version). It returns once the call is stored; the
 * answer comes later, minutes or hours on (the batch pass, batch.ts).
 *
 * The contract, for the handler registered for `then`:
 * - it receives `{ ...payload, result }` (the answer, as decide would return it) exactly once per successful call;
 * - payload and result go through JSON, as they are stored, so only what JSON holds survives (no Date, no Map);
 * - it must be idempotent all the same: a job may run twice, and it runs as a job of its own, not in the caller.
 * Its kind is queued through queueOrRun (runnow.ts), as every kind #304 adds.
 *
 * A call that fails (refused, cut off, errored or expired in its batch) is sent again in a later batch, a few
 * times, and then given up and reported to the owner; its handler is not run.
 *
 * On a copy that runs the new kinds in place (runsInline, the preview), no batch pass runs, so it decides at once
 * and runs the handler in place; an error in deciding or in the handler then reaches the caller.
 */
export async function decideLater(o: LaterDecision): Promise<void> {
  if (runsInline()) {
    const result = await decide<unknown>({ userId: o.userId, purpose: o.purpose, system: o.system, input: o.input, schema: o.schema, ...(o.model ? { model: o.model } : {}) })
    await runHandler(o.then, o.userId, JSON.parse(JSON.stringify({ ...o.payload, result })) as Record<string, unknown>)
    return
  }
  const { store } = await import('./batch.ts')
  await store({ userId: o.userId, purpose: o.purpose, request: { model: o.model ?? config.models.fast, system: o.system, input: o.input, schema: o.schema }, then: o.then, payload: o.payload })
}

/** What decideAllLater is given: several decisions, and the job that takes their answers together. */
export interface LaterDecisions {
  userId: string | null
  asks: Array<{ purpose: string; system: string; input: string; schema: Record<string, unknown>; model?: string }>
  then: string
  payload: Record<string, unknown>
  /** The group's id, when the caller must know it before the answers come (connect/read.ts marks a step with it). */
  group?: string
}

/**
 * Several decisions that can wait, answered together through the Message Batches API: for work that needs all of
 * its answers at once (a year of mail read in chunks). Returns the group's id once the calls are stored.
 *
 * The handler registered for `then` receives `{ ...payload, answers }` once, when every call has its answer or has
 * failed for good (each tried a few times, as decideLater's are): `answers[i]` is `{ result }` or `{ error }`, in the
 * order asked. The rest of decideLater's contract holds (JSON only, idempotent, queued through queueOrRun).
 * In place (runsInline), each is decided at once, an error becoming its `{ error }`, and the handler runs here.
 */
export async function decideAllLater(o: LaterDecisions): Promise<string> {
  const { randomUUID } = await import('node:crypto')
  const group = o.group ?? randomUUID()
  // The group's rows are found by `<group>_<i>`: an id with an underscore of its own would be read wrongly.
  if (group.includes('_')) throw new Error(`a group id may not contain "_": ${group}`)
  if (runsInline() || !o.asks.length) {
    const answers: Array<{ result: unknown } | { error: string }> = []
    for (const a of o.asks) {
      answers.push(await decide<unknown>({ userId: o.userId, purpose: a.purpose, system: a.system, input: a.input, schema: a.schema, ...(a.model ? { model: a.model } : {}) })
        .then((result) => ({ result }), (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })))
    }
    await runHandler(o.then, o.userId, JSON.parse(JSON.stringify({ ...o.payload, answers })) as Record<string, unknown>)
    return group
  }
  const { storeGroup } = await import('./batch.ts')
  await storeGroup({ userId: o.userId, group, asks: o.asks.map((a) => ({ purpose: a.purpose, request: { model: a.model ?? config.models.fast, system: a.system, input: a.input, schema: a.schema } })), then: o.then, payload: o.payload })
  return group
}
