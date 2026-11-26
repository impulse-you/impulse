// One wake of a user's main agent: take every new event, build the context,
// let the agent reply (or stay silent), done. Waitlisted users get the fixed
// waitlist replies from code, without a model call.
import { events, memory, messages, users, type AgentEvent, type User } from '../db/repo.ts'
import { runAgent, WEB_SEARCH, type Tool } from './claude.ts'
import { buildContext, describeEvent } from './context.ts'
import { guardFor } from '../safety/monitor.ts'
import { MAIN_SYSTEM } from './prompts.ts'
import { mainTools, type TurnState } from './tools.ts'
import { sendToUser } from './outbox.ts'
import type { Origin } from './policy.ts'
import { config } from '../config.ts'
import { getObject } from '../storage/r2.ts'
import { usage } from './usage.ts'

/** Extra tool groups other modules add (vault, connectors, people, groups). */
type MainToolFactory = (user: User, state: TurnState) => Tool[] | Promise<Tool[]>
const extraTools: MainToolFactory[] = []
export function addMainTools(f: MainToolFactory) {
  extraTools.push(f)
}

/** Every tool the main agent has for this person: the core set plus each module's. */
export async function allMainTools(user: User, state: TurnState): Promise<Tool[]> {
  return [...mainTools(user, state), ...(await Promise.all(extraTools.map((f) => f(user, state)))).flat()]
}

export function originOf(evs: AgentEvent[]): { origin: Origin; userScheduled: boolean } {
  const kinds = new Set(evs.map((e) => e.kind))
  if (kinds.has('message') || kinds.has('answer') || kinds.has('reset')) return { origin: 'reply', userScheduled: false }
  if (kinds.has('nudge')) return { origin: 'nudge', userScheduled: false }
  if (kinds.has('task_done') || kinds.has('task_waiting') || kinds.has('task_failed') || kinds.has('agent_message') || kinds.has('connection_request') || kinds.has('grant_used') || kinds.has('probe')) return { origin: 'task', userScheduled: false }
  const timer = evs.find((e) => e.kind === 'timer')
  if (timer) return { origin: (timer.payload as { kind?: string }).kind === 'brief' ? 'brief' : 'reminder', userScheduled: true }
  if (kinds.has('connection')) return { origin: 'finding', userScheduled: false }
  if (kinds.has('admitted')) return { origin: 'task', userScheduled: false }
  return { origin: 'checkin', userScheduled: false }
}

export function waitlistReplies(name: string | null): string[] {
  const first = name?.split(' ')[0]
  return [
    `Hey${first ? ` ${first}` : ''}, welcome to Impulse!`,
    "We're letting people in a few at a time while we add capacity, so you're on the waitlist. Nothing to do: I'll text you right here the moment your spot opens.",
    'Know someone who already uses Impulse? They can ask their Impulse for an invite link. Open it and sign in with this same number to get in now.',
  ]
}

async function waitlistTurn(user: User, evs: AgentEvent[]) {
  const msg = evs.find((e) => e.kind === 'message')
  if (!msg) return
  const channel = String((msg.payload as { channel?: string }).channel ?? '')
  const texts = (await messages.hasReplied(user.id)) ? ["You're still on the waitlist. I'll text you here as soon as a spot opens."] : waitlistReplies(user.name)
  for (const text of texts) await sendToUser(user, { kind: 'text', text }, { origin: 'reply', channel })
}

/** Images and PDFs the person just sent, as content the model can see (at most 4, each under 5 MB). */
export async function withAttachments(text: string, evs: AgentEvent[]): Promise<string | Array<Record<string, unknown>>> {
  const files = evs.flatMap((e) => ((e.payload as { attachments?: Array<{ url: string; mime: string }> }).attachments ?? []).filter((a) => a.url.startsWith('r2:')))
  const blocks: Array<Record<string, unknown>> = []
  for (const a of files.slice(0, 4)) {
    const kind = a.mime.startsWith('image/') && /png|jpeg|gif|webp/.test(a.mime) ? 'image' : a.mime === 'application/pdf' ? 'document' : undefined
    if (!kind) continue
    const o = await getObject(a.url.slice(3)).catch(() => undefined)
    if (!o || o.data.length > 5 * 1024 * 1024) continue
    blocks.push({ type: kind, source: { type: 'base64', media_type: a.mime, data: Buffer.from(o.data).toString('base64') } })
    blocks.push({ type: 'text', text: `(above: the attachment ${a.url})` })
  }
  return blocks.length ? [{ type: 'text', text }, ...blocks] : text
}

export interface TurnResult {
  events: number
  sent: number
  usd: number
  skipped?: string
}

export async function agentTurn(userId: string, now = new Date(), run: typeof runAgent = runAgent): Promise<TurnResult> {
  const user = await users.byId(userId)
  if (!user) return { events: 0, sent: 0, usd: 0, skipped: 'no user' }
  // Events are marked handled only after the turn succeeds: if it throws, the
  // job is retried and sees them again.
  const evs = await events.pending(userId)
  if (!evs.length) return { events: 0, sent: 0, usd: 0, skipped: 'no events' }
  const consume = () => events.consume(evs.map((e) => e.id))
  if (user.status === 'waitlist') {
    await waitlistTurn(user, evs)
    await consume()
    return { events: evs.length, sent: 1, usd: 0 }
  }
  if (user.status !== 'active') {
    await consume()
    return { events: evs.length, sent: 0, usd: 0, skipped: user.status }
  }

  const { origin, userScheduled } = originOf(evs)
  // Past today's allowance: say so once, then wait for midnight (answers to approvals still flow).
  const u = await usage(user)
  if (u.over && !evs.some((e) => e.kind === 'answer')) {
    if (origin === 'reply' && !(await messages.hasNoticeToday(user.id, 'capacity', u.resetsAt))) {
      const at = u.resetsAt.toLocaleTimeString('en-GB', { timeZone: user.timeZone, hour: '2-digit', minute: '2-digit' })
      await sendToUser(user, { kind: 'text', text: `I've hit today's usage limit, so I'm pausing until ${at === '00:00' ? 'midnight' : at}. I'll pick up your message then.` }, { origin: 'reply', notice: 'capacity' })
    }
    return { events: evs.length, sent: 0, usd: 0, skipped: 'over allowance' }
  }
  const lastMsg = [...evs].reverse().find((e) => e.kind === 'message' || e.kind === 'answer')
  const state: TurnState = { ended: false, sent: 0, origin, userScheduled, channel: (lastMsg?.payload as { channel?: string } | undefined)?.channel }
  const tools = await allMainTools(user, state)
  const context = await buildContext(user, evs, now)
  const r = await run({
    userId,
    purpose: `main:${origin}`,
    model: config.models.main,
    system: MAIN_SYSTEM,
    tools,
    serverTools: [WEB_SEARCH],
    guard: guardFor(async () => ({
      userId,
      request: evs.map((e) => describeEvent(e, user.timeZone)).join('\n'),
      rules: (await memory.rules(userId)).map((r) => r.text),
    })),
    input: (await withAttachments(context, evs)) as Parameters<typeof runAgent>[0]['input'],
    effort: origin === 'reply' ? 'medium' : 'low',
    maxTurns: 20,
    shouldStop: () => state.ended,
  })
  // A reply wake that sent nothing would leave the person hanging; say so plainly.
  if (origin === 'reply' && state.sent === 0 && (r.refused || r.stopReason === 'max_tokens')) {
    await sendToUser(user, { kind: 'text', text: "Sorry, I couldn't help with that one. Could you put it another way?" }, { origin: 'reply', ...(state.channel ? { channel: state.channel } : {}) })
  }
  await consume()
  return { events: evs.length, sent: state.sent, usd: r.usd }
}

