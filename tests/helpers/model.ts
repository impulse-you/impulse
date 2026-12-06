// A scripted stand-in for the model. Tests hand the agent loop a list of
// replies (text, tool calls, a refusal) and the loop, the tools, the database
// and the channels around it all run for real. It fails closed: once the
// script runs out it throws, so a test can never reach the real API, and it
// keeps a copy of every request it was sent so tests can check what the model
// was shown.
import assert from 'node:assert/strict'
import Anthropic from '@anthropic-ai/sdk'
import { setModelClient } from '../../src/agent/claude.ts'

export interface Call {
  name: string
  input?: Record<string, unknown>
  /** Marks a call to the computer toolset (screenshot, click, ...). */
  computer?: boolean
}
export interface Reply {
  text?: string
  calls?: Call[]
  stop?: 'end_turn' | 'tool_use' | 'refusal' | 'pause_turn' | 'max_tokens'
}
/** A reply, or a function that reads the request and returns one. */
export type Step = Reply | ((request: Request) => Reply)
export interface Request {
  model: string
  system: Array<{ text: string; cache_control?: unknown }> | string
  tools?: Array<{ name?: string; type?: string; cache_control?: unknown }>
  messages: Array<{ role: string; content: unknown }>
  [k: string]: unknown
}

const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

export class ScriptedModel {
  /** Requests from the agent loop, in order. */
  readonly requests: Request[] = []
  /** Requests from one-shot decisions (decide), in order. */
  readonly decisions: Request[] = []
  private n = 0
  private readonly steps: Step[]
  /** Answers to one-shot decisions, in order; a function sees the request. */
  private readonly answers: Array<unknown | ((request: Request) => unknown)>
  constructor(steps: Step[] = [], answers: Array<unknown | ((request: Request) => unknown)> = []) {
    this.steps = steps
    this.answers = answers
  }

  /** The Message Batches API, scripted: batches are made, then ended by the test with each call's answer. */
  readonly batches = new ScriptedBatches()

  /** Makes this the model for everything that follows. Call uninstall() when done. */
  install(): this {
    setModelClient({
      beta: { messages: { create: async (p: Request) => this.next(p) } },
      messages: { create: async (p: Request) => this.decide(p), batches: this.batches.client() },
    })
    return this
  }

  private next(p: Request) {
    this.requests.push(structuredClone(p))
    const step = this.steps.shift()
    if (!step) throw new Error(`ScriptedModel: the script ran out (request ${this.requests.length}). A test must script every model call.`)
    const r = typeof step === 'function' ? step(p) : step
    const content: unknown[] = []
    if (r.text) content.push({ type: 'text', text: r.text })
    for (const c of r.calls ?? []) content.push({ type: 'tool_use', id: `tu_${++this.n}`, name: c.name, input: c.input ?? {}, ...(c.computer ? { toolset_name: 'computer' } : {}) })
    return { id: `msg_${this.requests.length}`, model: p.model, role: 'assistant', content, stop_reason: r.stop ?? (r.calls?.length ? 'tool_use' : 'end_turn'), usage }
  }

  private decide(p: Request) {
    this.decisions.push(structuredClone(p))
    if (!this.answers.length) throw new Error(`ScriptedModel: no answer scripted for a decision (${String(p.system).slice(0, 80)}...)`)
    const a = this.answers.shift()
    const value = typeof a === 'function' ? (a as (r: Request) => unknown)(p) : a
    if (value === REFUSE) return { content: [], stop_reason: 'refusal', usage }
    if (value === CUT_OFF) return { content: [{ type: 'text', text: '{"observations":[{"text":"Flight to Goa on the 12' }], stop_reason: 'max_tokens', usage }
    return { content: [{ type: 'text', text: JSON.stringify(value) }], stop_reason: 'end_turn', usage }
  }

  /** Everything scripted was used: the code made exactly the model calls the test expected. */
  done() {
    assert.equal(this.steps.length, 0, `${this.steps.length} scripted replies were never asked for`)
    assert.equal(this.answers.length, 0, `${this.answers.length} scripted decisions were never asked for`)
    assert.equal(this.batches.answers.length, 0, `${this.batches.answers.length} scripted batch answers were never asked for`)
  }

  /** The text of the opening user message of request i (what the agent was shown). */
  shown(i = 0): string {
    const first = this.requests[i]?.messages[0]?.content
    return typeof first === 'string' ? first : JSON.stringify(first)
  }

  /** The results the model was given for its tool calls, as sent in request i (i >= 1). */
  results(i: number): Array<{ content: unknown; is_error?: boolean }> {
    const last = this.requests[i]?.messages.at(-1)?.content
    return Array.isArray(last) ? (last as Array<{ type: string; content: unknown; is_error?: boolean }>).filter((b) => b.type === 'tool_result') : []
  }
}

/** One request of a batch as it was sent: its custom_id and its params. */
export interface BatchRequest { custom_id: string; params: Request }
/** What a batched call's answer may be: an answer (succeeded), or one of the symbols below. */
export type BatchAnswer = unknown | ((r: BatchRequest) => unknown)

/**
 * A stand-in for client.messages.batches: create, retrieve, results and delete, the calls batch.ts makes. A batch
 * is "in_progress" until the test ends it (end), which answers each of its calls in order from `answers` (or from
 * those given to end). Every call is counted, so a test can say no API call was made.
 */
export class ScriptedBatches {
  readonly made: Array<{ id: string; requests: BatchRequest[] }> = []
  readonly calls: Array<[string, string?]> = []
  /** Answers for batched calls, in the order the calls are answered. */
  readonly answers: BatchAnswer[] = []
  /** Usage each succeeded call reports. */
  usage = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  /** Set to make the next create throw (after making the batch when `made` is true: a reply lost on the way back). */
  failCreate?: { made: boolean }
  /** Batch ids the API no longer knows. */
  readonly gone = new Set<string>()
  private ended = new Map<string, Map<string, unknown>>()

  /** Ends batch `id` (the newest by default): each of its calls takes the next answer. */
  end(id = this.made.at(-1)?.id, answers?: BatchAnswer[]) {
    const b = this.made.find((m) => m.id === id)
    if (!b) throw new Error(`ScriptedBatches: no batch ${id}`)
    const from = answers ?? this.answers
    const out = new Map<string, unknown>()
    for (const r of b.requests) {
      if (!from.length) throw new Error(`ScriptedBatches: no answer scripted for call ${r.custom_id} of ${id}`)
      const a = from.shift()
      out.set(r.custom_id, typeof a === 'function' ? (a as (r: BatchRequest) => unknown)(r) : a)
    }
    this.ended.set(b.id, out)
  }

  private result(id: string, custom_id: string, value: unknown, model: string) {
    // The API names the model it ran, which may be a dated version: what is paid is priced by the model asked for.
    const msg = (content: unknown[], stop_reason: string) => ({ type: 'succeeded', message: { id: `msg_${custom_id}`, type: 'message', role: 'assistant', model: `${model}-20261201`, content, stop_reason, stop_details: null, usage: this.usage } })
    if (value === REFUSE) return { custom_id, result: msg([], 'refusal') }
    if (value === CUT_OFF) return { custom_id, result: msg([{ type: 'text', text: '{"profile":"Runs a bak' }], 'max_tokens') }
    if (value === ERRORED) return { custom_id, result: { type: 'errored', error: { type: 'error', error: { type: 'api_error', message: 'Internal server error' } } } }
    if (value === EXPIRED) return { custom_id, result: { type: 'expired' } }
    if (value === CANCELED) return { custom_id, result: { type: 'canceled' } }
    if (value === LEFT_OUT) return undefined
    return { custom_id, result: msg([{ type: 'text', text: JSON.stringify(value) }], 'end_turn') }
  }

  client() {
    const notFound = (id: string) => new Anthropic.NotFoundError(404, { type: "error", error: { type: "not_found_error", message: `batch ${id} not found` } }, undefined, new Headers())
    return {
      create: async (p: { requests: BatchRequest[] }, o?: unknown) => {
        this.calls.push(['create'])
        assert.ok(o, 'every call to the Batches API carries its own timeout')
        assert.equal((o as { maxRetries?: number }).maxRetries, 0, 'making a batch is never retried in place: a retry could make a second one')
        const fail = this.failCreate
        this.failCreate = undefined
        if (fail && !fail.made) throw new Anthropic.APIConnectionError({ message: 'Connection error.' })
        const id = `msgbatch_${this.made.length + 1}`
        this.made.push({ id, requests: structuredClone(p.requests) })
        if (fail) throw new Anthropic.APIConnectionTimeoutError()
        return { id, type: 'message_batch', processing_status: 'in_progress' }
      },
      retrieve: async (id: string, _p?: unknown, o?: unknown) => {
        this.calls.push(['retrieve', id])
        assert.ok(o, 'every call to the Batches API carries its own timeout')
        if (this.gone.has(id) || !this.made.some((m) => m.id === id)) throw notFound(id)
        return { id, type: 'message_batch', processing_status: this.ended.has(id) ? 'ended' : 'in_progress' }
      },
      delete: async (id: string, _p?: unknown, o?: unknown) => {
        this.calls.push(['delete', id])
        assert.ok(o, 'every call to the Batches API carries its own timeout')
        if (this.gone.has(id) || !this.made.some((m) => m.id === id)) throw notFound(id)
        if (!this.ended.has(id)) throw new Anthropic.BadRequestError(400, { type: 'error', error: { type: 'invalid_request_error', message: 'a batch must end before it is deleted' } }, undefined, new Headers())
        this.gone.add(id)
        return { id, type: 'message_batch_deleted' }
      },
      results: async (id: string, _p?: unknown, o?: unknown) => {
        this.calls.push(['results', id])
        assert.ok(o, 'every call to the Batches API carries its own timeout')
        if (this.gone.has(id)) throw notFound(id)
        const answers = this.ended.get(id)
        if (!answers) throw new Error(`ScriptedBatches: results of ${id} asked for before it ended`)
        const b = this.made.find((m) => m.id === id)!
        const model = (r: string) => String(b.requests.find((x) => x.custom_id === r)?.params.model)
        // Results come in any order: newest call first, so nothing relies on the order they were sent in.
        const items = [...answers].reverse().map(([cid, v]) => this.result(id, cid, v, model(cid))).filter((x) => x !== undefined)
        return (async function* () {
          yield* items
        })()
      },
    }
  }
}

/** Script these as a batched call's answer: it errored, expired, was cancelled, or is missing from the results. */
export const ERRORED = Symbol('errored')
export const EXPIRED = Symbol('expired')
export const CANCELED = Symbol('canceled')
export const LEFT_OUT = Symbol('left out')

/** Script this as a decision's answer to have the model refuse it. */
export const REFUSE = Symbol('refuse')
/** Script this as a decision's answer to have it run out of room and stop mid-answer. */
export const CUT_OFF = Symbol('cut off')

/** Puts back a model that fails on any call, so nothing after a test can reach the API. */
export function uninstall() {
  const fail = async () => {
    throw new Error('No model is installed: this test made a model call it did not script.')
  }
  setModelClient({ beta: { messages: { create: fail } }, messages: { create: fail, batches: { create: fail, retrieve: fail, results: fail, delete: fail } } })
}

/** The text of a tool result, whatever shape it came back in. */
export const resultText = (r: { content: unknown } | undefined): string => (typeof r?.content === 'string' ? r.content : JSON.stringify(r?.content ?? ''))
