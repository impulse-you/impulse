// A scripted stand-in for the model. Tests hand the agent loop a list of
// replies (text, tool calls, a refusal) and the loop, the tools, the database
// and the channels around it all run for real. It fails closed: once the
// script runs out it throws, so a test can never reach the real API, and it
// keeps a copy of every request it was sent so tests can check what the model
// was shown.
import assert from 'node:assert/strict'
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

  /** Makes this the model for everything that follows. Call uninstall() when done. */
  install(): this {
    setModelClient({
      beta: { messages: { create: async (p: Request) => this.next(p) } },
      messages: { create: async (p: Request) => this.decide(p) },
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

/** Script this as a decision's answer to have the model refuse it. */
export const REFUSE = Symbol('refuse')
/** Script this as a decision's answer to have it run out of room and stop mid-answer. */
export const CUT_OFF = Symbol('cut off')

/** Puts back a model that fails on any call, so nothing after a test can reach the API. */
export function uninstall() {
  const fail = async () => {
    throw new Error('No model is installed: this test made a model call it did not script.')
  }
  setModelClient({ beta: { messages: { create: fail } }, messages: { create: fail } })
}

/** The text of a tool result, whatever shape it came back in. */
export const resultText = (r: { content: unknown } | undefined): string => (typeof r?.content === 'string' ? r.content : JSON.stringify(r?.content ?? ''))
