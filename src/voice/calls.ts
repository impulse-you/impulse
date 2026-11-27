// Phone calls (R12). One voice: OpenAI's realtime model, which talks, and
// hands real work to the Claude agent through tools.
//
// - Calling Impulse on WhatsApp: WhatsApp sends a WebRTC offer; it goes to
//   OpenAI as the offer of a WebRTC call, and OpenAI's answer goes back to
//   WhatsApp, so audio flows between them directly.
// - Calling the Twilio number: Twilio dials OpenAI over SIP; OpenAI asks us
//   (webhook) whether to accept, and we attach to the call.
// - Concierge (US, early access): Twilio calls a business and bridges it to
//   OpenAI over SIP; the voice says it is an AI assistant calling for the
//   person, and the result comes back to the person's chat.
//
// In every case we control the call over OpenAI's sideband WebSocket:
// tools, transcripts, hangup.
import { ceilings } from '../safety/limits.ts'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { config, need } from '../config.ts'
import { orm } from '../db/pool.ts'
import { calls } from '../db/schema.ts'
import { events, users, type User } from '../db/repo.ts'
import { runAgent, type Tool } from '../agent/claude.ts'
import { mainTools, type TurnState } from '../agent/tools.ts'
import { buildContext } from '../agent/context.ts'

const API = 'https://api.openai.com/v1'
export const REALTIME_MODEL = process.env.IMPULSE_REALTIME_MODEL ?? 'gpt-realtime-2.1'
export const VOICE = process.env.IMPULSE_VOICE ?? 'marin'

const auth = () => ({ authorization: `Bearer ${need('OPENAI_API_KEY')}`, ...(config.openaiProject ? { 'openai-project': config.openaiProject } : {}) })

export function sipUri(headers: Record<string, string> = {}): string {
  const q = Object.entries(headers).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
  return `sip:${need('OPENAI_PROJECT_ID')}@sip.api.openai.com;transport=tls${q ? `?${q}` : ''}`
}

interface FnTool {
  type: 'function'
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface CallPlan {
  instructions: string
  tools: FnTool[]
  /** Runs a tool the voice model called. */
  run(name: string, args: Record<string, unknown>): Promise<string>
  /** At the end: what was said. */
  finish(transcript: string[]): Promise<void>
}

function session(plan: CallPlan) {
  return {
    type: 'realtime',
    model: REALTIME_MODEL,
    instructions: plan.instructions,
    audio: { output: { voice: VOICE }, input: { transcription: { model: 'gpt-4o-transcribe' } } },
    tools: plan.tools,
    tool_choice: 'auto',
  }
}

// ---- The person calls Impulse ---------------------------------------------

const PERSON_CALL = (u: User) => `You are Impulse, ${u.name?.split(' ')[0] ?? 'the caller'}'s personal assistant, on a phone call with them. Speak naturally and briefly, in the language they speak${u.language ? ` (usually ${u.language})` : ''}.
- For questions about their day, plans, tasks or what you remember, use lookup.
- For anything that needs doing (book, order, find, remind, email), confirm what they want in a sentence, then use hand_off; tell them you're on it and will text the result.
- Never take card numbers, passwords or one-time codes by voice; say you'll send a secure link in chat.`

const PERSON_TOOLS: FnTool[] = [
  { type: 'function', name: 'lookup', description: 'Ask Impulse (with their memory, tasks, calendar and email) a question and get a short answer to say.', parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } },
  { type: 'function', name: 'hand_off', description: 'Give Impulse something to do; the result goes to their chat.', parameters: { type: 'object', properties: { request: { type: 'string' } }, required: ['request'] } },
]

export function personCallPlan(u: User, callId: string, medium: string): CallPlan {
  return {
    instructions: PERSON_CALL(u),
    tools: PERSON_TOOLS,
    async run(name, args) {
      if (name === 'hand_off') {
        await events.add(u.id, 'message', { channel: 'call', providerId: `call:${callId}`, kind: 'text', text: `(said on a ${medium} call) ${String(args.request)}` })
        return 'Passed to Impulse; the result will come in chat.'
      }
      if (name === 'lookup') return lookup(u, String(args.question))
      return 'Unknown tool.'
    },
    async finish(transcript) {
      await orm().update(calls).set({ status: 'ended', endedAt: new Date(), summary: transcript.join('\n').slice(0, 8000) }).where(eq(calls.id, callId))
    },
  }
}

/** Answers a question during a call with the agent's own context and read-only tools. */
async function lookup(u: User, question: string): Promise<string> {
  const state: TurnState = { ended: false, sent: 0, origin: 'reply' }
  const readOnly = new Set(['recall', 'list_tasks', 'list_pages'])
  const tools: Tool[] = mainTools(u, state).filter((t) => readOnly.has(t.name))
  const { googleTools } = await import('../connect/google.ts')
  const { connected } = await import('../connect/oauth.ts')
  if (await connected(u.id, 'google')) tools.push(...googleTools(u.id).filter((t) => ['calendar_events', 'gmail_search', 'google_tasks'].includes(t.name)))
  const ctx = await buildContext(u, [{ id: 'q', kind: 'message', payload: { channel: 'call', text: question }, createdAt: new Date() }])
  const r = await runAgent({ userId: u.id, purpose: 'call_lookup', system: 'Answer the question for a voice assistant to say aloud: one or two short sentences, no lists or links. Use tools if needed.', tools, input: ctx, effort: 'low', maxTurns: 6 })
  return r.text || "I couldn't find that."
}

// ---- Concierge: Impulse calls a business ------------------------------------

const CONCIERGE = (u: User, purpose: string, details: string) => `You are an AI assistant calling a business on behalf of ${u.name ?? 'a customer'}. Say so at the start ("Hi, I'm an AI assistant calling on behalf of ${u.name?.split(' ')[0] ?? 'my client'}"), and that the call may be recorded if they ask.
Goal: ${purpose}
What you know and may agree to: ${details}
- Be polite and efficient. Don't agree to anything beyond the details (price, time window, card holds); if they need something else, say you'll check and call back.
- Never give card numbers or other sensitive details.
- When done (or if it can't be done), call end_call with the outcome and the key details (time, confirmation, name of the person you spoke to).`

export function conciergePlan(u: User, callId: string, purpose: string, details: string, replyTo: string | null): CallPlan {
  let outcome: { success: boolean; summary: string } | undefined
  return {
    instructions: CONCIERGE(u, purpose, details),
    tools: [{ type: 'function', name: 'end_call', description: 'End the call with the outcome.', parameters: { type: 'object', properties: { success: { type: 'boolean' }, summary: { type: 'string' } }, required: ['success', 'summary'] } }],
    async run(name, args) {
      if (name !== 'end_call') return 'Unknown tool.'
      outcome = { success: !!args.success, summary: String(args.summary) }
      setTimeout(() => void hangup(callId).catch(() => {}), 4000)
      return 'Say a brief goodbye.'
    },
    async finish(transcript) {
      const summary = outcome?.summary ?? 'The call ended before an outcome was reached.'
      await orm().update(calls).set({ status: outcome?.success ? 'done' : 'failed', endedAt: new Date(), summary: `${summary}\n\n${transcript.join('\n')}`.slice(0, 8000) }).where(eq(calls.id, callId))
      await events.add(u.id, outcome?.success ? 'task_done' : 'task_failed', { taskId: callId, title: `Call: ${purpose}`, result: summary, error: summary, replyTo })
    },
  }
}

/** Places a Concierge call: Twilio dials the business and bridges it to the voice model. */
export async function callBusiness(u: User, phone: string, purpose: string, details: string, replyTo: string | null): Promise<string> {
  const t = config.twilio
  if (!t.sid || !t.token || !t.from) throw new Error('Calling is not set up.')
  const [c] = await orm().insert(calls).values({ userId: u.id, medium: 'pstn', direction: 'out', peer: phone, purpose: JSON.stringify({ purpose, details, replyTo }), status: 'dialing' }).returning({ id: calls.id })
  const twiml = `<Response><Dial><Sip>${sipUri({ 'X-Impulse-Call': c!.id }).replace(/&/g, '&amp;')}</Sip></Dial></Response>`
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${t.sid}/Calls.json`, {
    method: 'POST',
    headers: { authorization: 'Basic ' + Buffer.from(`${t.sid}:${t.token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: phone, From: t.from, Twiml: twiml, TimeLimit: '1800' }),
  })
  if (!r.ok) throw new Error(`Twilio call ${r.status}: ${(await r.text()).slice(0, 200)}`)
  return c!.id
}

/** Impulse phones the person, only for something urgent (R9.8). */
export async function callPerson(u: User, reason: string): Promise<string> {
  const t = config.twilio
  if (!t.sid || !t.token || !t.from) throw new Error('Calling is not set up.')
  const [c] = await orm().insert(calls).values({ userId: u.id, medium: 'pstn', direction: 'out', peer: u.phone, purpose: JSON.stringify({ person: true, reason }), status: 'dialing' }).returning({ id: calls.id })
  const twiml = `<Response><Dial><Sip>${sipUri({ 'X-Impulse-Call': c!.id }).replace(/&/g, '&amp;')}</Sip></Dial></Response>`
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${t.sid}/Calls.json`, {
    method: 'POST',
    headers: { authorization: 'Basic ' + Buffer.from(`${t.sid}:${t.token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: u.phone, From: t.from, Twiml: twiml, TimeLimit: '900' }),
  })
  if (!r.ok) throw new Error(`Twilio call ${r.status}: ${(await r.text()).slice(0, 200)}`)
  return c!.id
}

// ---- OpenAI calls ----------------------------------------------------------

export async function acceptSip(openaiCallId: string, plan: CallPlan) {
  const r = await fetch(`${API}/realtime/calls/${openaiCallId}/accept`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify(session(plan)) })
  if (!r.ok) throw new Error(`accept ${r.status}: ${(await r.text()).slice(0, 200)}`)
}

export async function rejectSip(openaiCallId: string, status = 486) {
  await fetch(`${API}/realtime/calls/${openaiCallId}/reject`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ status_code: status }) })
}

export async function hangup(openaiCallId: string) {
  await fetch(`${API}/realtime/calls/${openaiCallId}/hangup`, { method: 'POST', headers: auth() })
}

/** Starts a WebRTC call from an SDP offer (WhatsApp's); returns OpenAI's answer and the call id. */
export async function webrtcCall(offer: string, plan: CallPlan): Promise<{ answer: string; callId: string }> {
  const form = new FormData()
  form.set('sdp', offer)
  form.set('session', JSON.stringify(session(plan)))
  const r = await fetch(`${API}/realtime/calls`, { method: 'POST', headers: auth(), body: form })
  const answer = await r.text()
  if (!r.ok) throw new Error(`webrtc ${r.status}: ${answer.slice(0, 200)}`)
  const callId = (r.headers.get('location') ?? '').split('/').pop() ?? ''
  if (!callId) throw new Error('no call id in the response')
  return { answer, callId }
}

/** Attaches to a live call to run its tools and keep its transcript. */
export function control(openaiCallId: string, plan: CallPlan): Promise<void> {
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?call_id=${openaiCallId}`, { headers: auth() } as unknown as string[])
  const transcript: string[] = []
  const done = new Set<string>()
  const send = (o: unknown) => ws.send(JSON.stringify(o))
  ws.addEventListener('message', async (m) => {
    const ev = JSON.parse(String(m.data)) as Record<string, any>
    if (ev.type === 'conversation.item.input_audio_transcription.completed' && ev.transcript) transcript.push(`Them: ${ev.transcript}`)
    if (ev.type === 'response.output_audio_transcript.done' && ev.transcript) transcript.push(`Impulse: ${ev.transcript}`)
    const call = ev.type === 'response.function_call_arguments.done' ? ev : ev.type === 'response.output_item.done' && ev.item?.type === 'function_call' ? ev.item : undefined
    if (!call || done.has(call.call_id)) return
    done.add(call.call_id)
    let output: string
    try {
      output = await plan.run(call.name, JSON.parse(call.arguments || '{}'))
    } catch (err) {
      output = `Error: ${String(err).slice(0, 200)}`
    }
    send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.call_id, output } })
    send({ type: 'response.create' })
  })
  // A call is billed by the minute, so none runs for ever: it is ended at the ceiling.
  const cap = setTimeout(() => {
    console.warn(`[voice] call ${openaiCallId} reached ${ceilings.callMinutes()} minutes and was ended`)
    void hangup(openaiCallId).catch(() => {})
  }, ceilings.callMinutes() * 60_000)
  cap.unref?.()
  return new Promise((resolve) => {
    ws.addEventListener('close', () => { clearTimeout(cap); void plan.finish(transcript).finally(resolve) })
    ws.addEventListener('error', () => {})
  })
}

// ---- Entry points -----------------------------------------------------------

/** OpenAI's realtime.call.incoming: a Twilio caller, or one of our Concierge calls connecting. */
export async function onIncomingSip(data: { call_id: string; sip_headers?: Array<{ name: string; value: string }> }) {
  const h = (name: string) => data.sip_headers?.find((x) => x.name.toLowerCase() === name.toLowerCase())?.value
  const ours = h('X-Impulse-Call')
  if (ours) {
    const [c] = await orm().select().from(calls).where(eq(calls.id, ours))
    const u = c?.userId ? await users.byId(c.userId) : undefined
    if (!c || !u) return rejectSip(data.call_id, 404)
    const p = JSON.parse(c.purpose ?? '{}') as { purpose: string; details: string; replyTo: string | null; person?: boolean; reason?: string }
    const plan = p.person ? { ...personCallPlan(u, c.id, 'phone'), instructions: `${personCallPlan(u, c.id, 'phone').instructions}\nYou called them because: ${p.reason}. Say that first, briefly.` } : conciergePlan(u, c.id, p.purpose, p.details, p.replyTo)
    await acceptSip(data.call_id, plan)
    await orm().update(calls).set({ status: 'connected' }).where(eq(calls.id, c.id))
    void control(data.call_id, plan)
    return
  }
  const from = decodeURIComponent(h('X-Impulse-From') ?? '').trim()
  const u = from ? await users.byPhone(from) : undefined
  if (!u || u.status !== 'active') return rejectSip(data.call_id, 403)
  const id = randomUUID()
  await orm().insert(calls).values({ id, userId: u.id, medium: 'pstn', direction: 'in', peer: from, status: 'connected' })
  const plan = personCallPlan(u, id, 'phone')
  await acceptSip(data.call_id, plan)
  void control(data.call_id, plan)
}

/** A WhatsApp call from a known person: bridge WhatsApp's WebRTC to OpenAI's (R12.2). */
export async function onWhatsAppCall(u: User, waCallId: string, sdp: string, accept: (answer: string) => Promise<void>) {
  const id = randomUUID()
  await orm().insert(calls).values({ id, userId: u.id, medium: 'whatsapp', direction: 'in', peer: u.phone, status: 'connecting' })
  const plan = personCallPlan(u, id, 'WhatsApp')
  const { answer, callId } = await webrtcCall(sdp, plan)
  await accept(answer)
  await orm().update(calls).set({ status: 'connected', purpose: `wa:${waCallId} oa:${callId}` }).where(eq(calls.id, id))
  void control(callId, plan)
}

