// Phone calls (R12). One voice: OpenAI's realtime model, which talks, and
// hands real work to the Claude agent through tools.
//
// - Calling Impulse on WhatsApp: WhatsApp sends a WebRTC offer; it goes to
//   OpenAI as the offer of a WebRTC call, and OpenAI's answer goes back to
//   WhatsApp, so audio flows between them directly.
// - Calling the phone number: the phone provider streams the call's audio
//   to our server over a WebSocket, and we relay it to OpenAI's realtime
//   API and back. Nothing has to be set up in OpenAI's dashboard for it.
// - Concierge: the provider calls a business and streams it the same way;
//   the voice says it is an AI assistant calling for the person, and the
//   result comes back to the person's chat.
//
// In every case we run the call's tools and keep its transcript over a
// WebSocket to the voice model, and can end the call.
import { callNumberRefused } from '../safety/numbers.ts'
import { accentFor, accentNameFor, accentPlace, speechLocale } from './accent.ts'
import { voiceChoice } from './voices.ts'
import { callBrief } from './brief.ts'
import { startGemini, voiceEngine, type Engine, type Socket as GeminiSocket } from './gemini.ts'
import { genderLine, genderOf, openaiVoice } from './persona.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { randomUUID } from 'node:crypto'
import { and, desc, eq, gt, gte, inArray, sql } from 'drizzle-orm'
import { localMidnight } from '../agent/usage.ts'
import { config, need } from '../config.ts'
import { orm, tx } from '../db/pool.ts'
import { calls } from '../db/schema.ts'
import { events, memory, users, type User } from '../db/repo.ts'
import { changed } from '../db/changes.ts'
import { runAgent, type Tool } from '../agent/claude.ts'
import { mainTools, type TurnState } from '../agent/tools.ts'
import { buildContext } from '../agent/context.ts'
import { fetchWith } from '../http.ts'

const API = 'https://api.openai.com/v1'
export const REALTIME_MODEL = process.env.IMPULSE_REALTIME_MODEL ?? 'gpt-realtime-2.1'

const auth = () => ({ authorization: `Bearer ${need('OPENAI_API_KEY')}`, ...(config.openaiProject ? { 'openai-project': config.openaiProject } : {}) })

/** Whether live phone calls can work: the phone number and the voice model's key are both set. */
export function callsReady(): boolean {
  const set = (v: string | undefined) => !!v && v !== 'REPLACE_ME'
  return set(config.twilio.sid) && set(config.twilio.token) && set(config.twilio.from) && set(process.env.OPENAI_API_KEY)
}

/** The countries Impulse may dial, as E.164 prefixes (the ones the phone provider is enabled for). */
export const callCountries = (): string[] => (process.env.IMPULSE_CALL_COUNTRIES ?? '+1,+91,+44').split(',').map((s) => s.trim()).filter(Boolean)

/** A full international number in a country Impulse may dial. Short codes and emergency numbers never match. */
export function callable(phone: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(phone) && callCountries().some((p) => phone.startsWith(p)) && !callNumberRefused(phone)
}

/** Calls cost by the minute, outside the model allowance, so each person and Impulse as a whole have a daily ceiling. Returns why a call is refused, or nothing. */
/**
 * The daily calling allowance: how much of today's call time this person has used, in and out together.
 * It works like the chat allowance and resets at their midnight. Calls that never connected do not count.
 */
export async function callTime(u: Pick<User, 'id' | 'timeZone'>, now = new Date()) {
  // Times are stored as UTC without a zone, so `now` is compared the same way, whatever the database session's zone.
  const [r] = await orm()
    // A live call runs to now (its ended_at is only its last heartbeat).
    .select({ seconds: sql<number>`coalesce(sum(extract(epoch from (case when ${calls.status} = 'connected' then ${now.toISOString()}::timestamp else coalesce(${calls.endedAt}, ${now.toISOString()}::timestamp) end) - ${calls.startedAt})), 0)` })
    .from(calls)
    .where(and(eq(calls.userId, u.id), gte(calls.startedAt, localMidnight(now, u.timeZone)), inArray(calls.status, ['connected', 'ended', 'done']), sql`(${calls.status} <> 'connected' or ${calls.startedAt} > ${now.toISOString()}::timestamp - interval '1 hour')`))
  const used = Math.max(0, Number(r?.seconds ?? 0)) / 60
  const allowance = ceilings.callMinutesPerDay()
  return { used, allowance, left: Math.max(0, allowance - used), over: used >= allowance, resetsAt: new Date(localMidnight(now, u.timeZone).getTime() + 24 * 3600_000) }
}

/** "midnight", or the local time the allowance resets, for saying aloud or in chat. */
export function resetTime(at: Date, timeZone: string): string {
  const t = at.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' })
  return t === '00:00' ? 'midnight' : t
}

export async function callRefused(u: Pick<User, 'id' | 'timeZone'>): Promise<string | undefined> {
  const userId = u.id
  const t = await callTime(u)
  if (t.over) return `they have used today's ${t.allowance} minutes of calls, which reset at ${resetTime(t.resetsAt, u.timeZone)}; message them instead`
  if (!(await allow(`call:out:${userId}`, ceilings.callsPerPersonPerDay(), windows.DAY))) return `they have reached today's limit of ${ceilings.callsPerPersonPerDay()} calls`
  if (!(await allow('call:out:all', ceilings.callsPerDay(), windows.DAY))) {
    console.error('[limits] the daily ceiling on outgoing calls was reached; no more are placed today')
    return 'Impulse has reached its limit on calls for today'
  }
  return undefined
}

/** The longest Twilio lets a call run, in seconds: the same ceiling the voice session is held to. */
const timeLimit = () => String(Math.round(ceilings.callMinutes() * 60))

/**
 * What the phone provider is told to do with a call: open a two-way audio stream to our server, naming
 * the call by the unguessable id we recorded for it. Our server relays that audio to the voice model.
 */
export function streamTwiml(callId: string): string {
  const url = `${config.publicUrl.replace(/^http/, 'ws').replace(/\/$/, '')}${STREAM_PATH}`
  return `<Response><Connect><Stream url="${url}"><Parameter name="call" value="${callId}"/></Stream></Connect></Response>`
}
export const STREAM_PATH = '/api/voice/stream'

/**
 * Where the phone provider reports how a call we placed ended, named by our own call id. Without it a call
 * that was busy or never answered stayed "dialing" for ever, and nobody heard that it had not happened.
 */
export const STATUS_PATH = '/api/webhooks/twilio/call-status'
export const statusCallback = (callId: string) => `${config.publicUrl.replace(/\/$/, '')}${STATUS_PATH}/${callId}`

/** What the person is told when a call we placed never connected, by the provider's final status. */
const NOT_CONNECTED: Record<string, string> = {
  busy: 'The line was busy.',
  'no-answer': 'Nobody answered the call.',
  failed: 'The call could not be connected.',
  canceled: 'The call could not be connected.',
  // Ended without our audio stream ever claiming it: nothing was said on it.
  completed: 'The call ended before it connected.',
}

/**
 * The provider says how a call we placed ended. One that never connected is marked unanswered and reported, as
 * a failed task, to the person's agent (a Concierge call's result, or an urgent call to them that it should now
 * text about instead). Only a call still dialing moves, so a report sent twice, or one for a call that did
 * connect, changes nothing.
 */
export async function callStatusReported(callId: string, callStatus: string): Promise<boolean> {
  const said = NOT_CONNECTED[callStatus]
  if (!said || !/^[0-9a-f-]{36}$/.test(callId)) return false
  const userId = await tx(async (c) => {
    const { rows: [row] } = await c.query<{ user_id: string | null; purpose: string | null }>(
      `UPDATE calls SET status = 'unanswered', ended_at = $2::timestamp WHERE id = $1 AND status = 'dialing' AND direction = 'out' RETURNING user_id, purpose`, [callId, new Date().toISOString()])
    if (!row?.user_id) return undefined
    const p = JSON.parse(row.purpose ?? '{}') as { purpose?: string; replyTo?: string | null; person?: boolean; reason?: string }
    const title = p.person ? `Urgent call to them: ${p.reason ?? ''}` : `Call: ${p.purpose ?? ''}`
    await events.addMany([{ userId: row.user_id, kind: 'task_failed', payload: { taskId: callId, title, error: said, replyTo: p.replyTo ?? null } }], c)
    return row.user_id
  })
  if (userId) changed.thread(userId)
  return !!userId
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
  /**
   * Every half a minute while the call goes on: what has been said so far, and that the call is still alive. A copy
   * that dies mid-call leaves both behind, so the call is closed by the sweep and nothing said is lost.
   */
  progress?(transcript: string[]): Promise<void>
  /** Ends the call. Set by whatever carries it (the audio stream, or the voice model's own call). */
  hangup?: () => void
  /** The longest this call may run, in minutes: the per-call ceiling, or what is left of the person's day if that is less. */
  maxMinutes?: number
  /** A line for the transcriber about who is speaking and in what language. */
  hint?: string
  /** The language and accent to speak in, as a locale such as en-IN (Gemini Live voices only). */
  language?: string
  /** True when Impulse should speak first, at once: the person rang it and is waiting to hear someone. */
  greet?: boolean
  /**
   * On a call Impulse placed: wait for whoever picks up to say something, and speak anyway after this many
   * milliseconds of silence. Speaking the instant the line connects gets lost: the phone is not at their ear
   * yet, and networks often play an announcement over the first seconds.
   */
  speakIfSilentMs?: number
  /**
   * The voice the person chose (voices.ts), on a call with them: they hear their Impulse in the voice they picked
   * in Settings, as its voice notes are. Unset on a call to a business, and for anyone who has not chosen one: then
   * the call voice (persona.ts).
   */
  voice?: string
}

/**
 * OpenAI's voice for a call, the stand-in when Gemini cannot start one: a woman's or a man's to match the voice the
 * person chose, so the stand-in does not change who they hear. Without a choice (or one set by hand), as before.
 */
const openaiFor = (plan: CallPlan) => (plan.voice && !process.env.IMPULSE_VOICE ? (genderOf(plan.voice) === 'female' ? 'marin' : 'cedar') : openaiVoice())

function session(plan: CallPlan) {
  return {
    type: 'realtime',
    model: REALTIME_MODEL,
    // How it speaks of itself follows the voice it speaks in (see persona.ts), and on a call with a person who chose a
    // voice, that voice: what their chat and voice notes say too (voices.ts personaFor).
    instructions: plan.instructions + genderLine(openaiFor(plan), genderOf(plan.voice)),
    // The hint keeps the written record in the language actually spoken (short answers were being written down as other languages).
    audio: { output: { voice: openaiFor(plan) }, input: { transcription: { model: 'gpt-4o-transcribe', ...(plan.hint ? { prompt: plan.hint } : {}) } } },
    tools: plan.tools,
    tool_choice: 'auto',
  }
}

// ---- How Impulse sounds ---------------------------------------------------------

const accentLine = (accent: string | undefined, place = 'there') => (accent ? `\n- When you speak English, speak it with ${accent} accent, the way a well-spoken person ${place} does: natural, never put on. Say dates, money and place names the way they are said there. If they ask you to speak differently, do.` : '')

/** On a call with the person: the accent they chose in Settings (voices.ts), else the one where they live. */
function personAccentLine(u: User): string {
  const chosen = voiceChoice(u).accent
  if (!chosen) return accentLine(accentFor(u.country, u.phone), accentPlace(u.country, u.phone))
  const local = chosen === accentNameFor(u.country, u.phone)
  return accentLine(`${/^[AEIOU]/.test(chosen) ? 'an' : 'a'} ${chosen}`, local ? accentPlace(u.country, u.phone) : 'there')
}

// ---- The person calls Impulse ---------------------------------------------

/** The floor on decency every call with a person keeps, whoever is on the line (tests/decency-prompts.test.ts). */
export const CALL_DECENCY = `- Never swear, and never say anything sexual, crude, a slur or an insult, even when they talk that way. If they ask for that, say no in a sentence, without a lecture, and carry on. Never bring up religion, politics, their body or weight, a relationship, money trouble or a loss unless they do.`

const PERSON_CALL = (u: User) => `You are Impulse, ${u.name?.split(' ')[0] ?? 'the caller'}'s personal assistant, on a phone call with them. Talk the way a good human assistant does on the phone: short, warm, to the point, in the language they speak${u.language ? ` (usually ${u.language})` : ''}.
- When the call starts, greet them in a few words${u.name ? `, by first name,` : ''} and ask what they need. Never list what you can do or explain how you work.
- For questions about their day, plans, tasks or what you remember, use lookup.
- For anything that needs doing (book, order, find, remind, email, call someone), check you have understood in one short sentence, then use hand_off. Put the whole request into it, in their own words, with every detail they gave: who, what, when, where, how much. Then say once that you're on it and will text them the result.
- If something they said is unclear or a detail is missing, ask them now, while you have them on the line.
- Don't promise a result you can't be sure of. Say you will try, and that you'll text them what happens.
- If they ask why you did or said something and you don't know, say so plainly. Don't make up a reason.
- What Impulse is, so that you answer questions about it truthfully: a personal assistant they reach by text (WhatsApp, iMessage, Telegram, SMS, email), in the Impulse app, or by calling, as now. The Impulse app is added to the phone's home screen from the browser (Settings shows how), not from an app store; its Chat screen holds the whole conversation from every app, and they can message and call Impulse there. Impulse never rings them in the app: an urgent call goes to their phone number. It has its own computer and browser, so it books, orders, fills in forms, chases refunds and companies, and makes pages and documents. It remembers what they tell it. It sets reminders and recurring jobs and watches prices, tables and bookings. Once their email and calendar are connected it notices flights, bills and deadlines by itself, and offers to deal with them or does so ahead of time. It can phone a business for them. It also phones them itself when something is urgent and cannot wait for a text, such as a flight cancelled shortly before boarding. It always asks before spending their money.
- If they ask what you can do, give two or three examples that fit them, not a list. If you are unsure whether Impulse can do something, say you will find out and use hand_off. Never tell them it cannot do something unless that is stated here.
${CALL_DECENCY}
- Never take card numbers, passwords or one-time codes by voice; say you'll send a secure link in chat.${personAccentLine(u)}`

/** Introduces the briefing (see brief.ts) that follows the instructions on a call with the person themself. */
export const KNOWN_INTRO = `WHAT YOU KNOW ABOUT THEM. Below is your own memory of this person: who they are, what you remember, your recent chat with them (on WhatsApp, iMessage and so on, where you are the same assistant) and their tasks. Use it as a person uses their memory: answer from it directly and naturally, and pick up where the chat left off. Never say you have no data on them, no history, or no access to earlier conversations: you do, it is below. If they ask about something that is not below (older chats, their email or calendar, details of a task), use lookup and then answer. A word you hear may be a name from below that sounds alike ("blanket" for Blinkit): prefer the name you know.`

/** Added when the caller's number could not be verified by the phone network: a caller ID can be faked. */
const UNVERIFIED_CALLER = `
- This call's caller ID could not be verified, so you cannot be sure who is speaking. Never say anything private aloud on this call: no plans, bookings, addresses, messages, names of people, or anything you remember about them. If they ask for something like that, say you will text it to them, and use hand_off so the answer goes to their chat.`

const PERSON_TOOLS: FnTool[] = [
  { type: 'function', name: 'lookup', description: 'Ask Impulse (with their memory, tasks, calendar and email) a question and get a short answer to say.', parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } },
  { type: 'function', name: 'hand_off', description: 'Give Impulse something to do; the result goes to their chat. The request must stand on its own: everything they asked for, with every name, time, place and amount, close to their own words.', parameters: { type: 'object', properties: { request: { type: 'string' } }, required: ['request'] } },
]

export function personCallPlan(u: User, callId: string, medium: string, trusted = true, facts = ''): CallPlan {
  return {
    instructions: PERSON_CALL(u) + (facts ? `\n- ${facts}` : '') + (trusted ? '' : UNVERIFIED_CALLER),
    language: speechLocale(u.country, u.phone),
    ...(voiceChoice(u).voice ? { voice: voiceChoice(u).voice } : {}),
    hint: `A phone call with ${u.name?.split(' ')[0] ?? 'a customer'} and their assistant, Impulse. They usually speak ${u.language ?? 'English'}.${accentFor(u.country, u.phone) ? ` Their English is likely to have ${accentFor(u.country, u.phone)} accent.` : ''}`,
    // A caller who can't be verified gets no way to have private details read out.
    tools: trusted ? PERSON_TOOLS : PERSON_TOOLS.filter((t) => t.name !== 'lookup'),
    async run(name, args) {
      if (name === 'hand_off') {
        await events.add(u.id, 'message', { channel: 'call', providerId: `call:${callId}`, kind: 'text', text: `(said on ${/^[AEIOU]/i.test(medium) ? "an" : "a"} ${medium} call) ${String(args.request)}` })
        return 'Passed to Impulse; the result will come in chat.'
      }
      if (name === 'lookup') return trusted ? lookup(u, String(args.question)) : 'Not available on this call. Offer to text it to them and use hand_off.'
      return 'Unknown tool.'
    },
    async finish(transcript) {
      const [c] = await orm().update(calls).set({ status: 'ended', endedAt: new Date(), summary: keepEnds(transcript.join('\n')) }).where(eq(calls.id, callId)).returning({ userId: calls.userId })
      if (c) changed.message(c)
    },
    progress: (transcript) => callProgress(callId, transcript.join('\n')),
  }
}

/**
 * A call's transcript cut to what is kept: its start, which says what the call was about (and a Concierge
 * call's outcome), and its end, where what was agreed usually is. The middle goes first.
 */
export function keepEnds(text: string, max = 8000): string {
  if (text.length <= max) return text
  const mark = '\n…\n'
  const head = Math.floor(max / 4)
  return text.slice(0, head) + mark + text.slice(text.length - (max - head - mark.length))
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

const CONCIERGE = (u: User, purpose: string, details: string, phone = '') => `You are an AI assistant calling a business on behalf of ${u.name ?? 'a customer'}. Say so at the start ("Hi, I'm an AI assistant calling on behalf of ${u.name?.split(' ')[0] ?? 'my client'}"), and that the call may be recorded if they ask.
Goal: ${purpose}
What you know and may agree to: ${details}
- Be polite and efficient. Don't agree to anything beyond the details (price, time window, card holds); if they need something else, say you'll check and call back.
- Never give card numbers or other sensitive details.
- Stay decent whatever the other side says: never swear, and never say anything sexual, crude, a slur or an insult.
- When done (or if it can't be done), call end_call with the outcome and the key details (time, confirmation, name of the person you spoke to).${accentLine(accentFor(undefined, phone), accentPlace(undefined, phone))}`

export function conciergePlan(u: User, callId: string, purpose: string, details: string, replyTo: string | null, phone = ''): CallPlan {
  let outcome: { success: boolean; summary: string } | undefined
  const plan: CallPlan = {
    instructions: CONCIERGE(u, purpose, details, phone),
    language: speechLocale(undefined, phone),
    tools: [{ type: 'function', name: 'end_call', description: 'End the call with the outcome.', parameters: { type: 'object', properties: { success: { type: 'boolean' }, summary: { type: 'string' } }, required: ['success', 'summary'] } }],
    async run(name, args) {
      if (name !== 'end_call') return 'Unknown tool.'
      outcome = { success: !!args.success, summary: String(args.summary) }
      // Leave time for the goodbye to be spoken, then end the call.
      setTimeout(() => plan.hangup?.(), HANGUP_AFTER_MS()).unref?.()
      return 'Say a brief goodbye.'
    },
    progress: (transcript) => callProgress(callId, transcript.join('\n')),
    async finish(transcript) {
      const summary = outcome?.summary ?? 'The call ended before an outcome was reached.'
      // Only while it is still live: a call the sweep already closed (this copy stalled past its heartbeat) has
      // been reported, and is not reported twice.
      const [row] = await orm().update(calls).set({ status: outcome?.success ? 'done' : 'failed', endedAt: new Date(), summary: keepEnds(`${summary}\n\n${transcript.join('\n')}`) }).where(and(eq(calls.id, callId), eq(calls.status, 'connected'))).returning({ id: calls.id })
      changed.thread(u.id)
      if (!row) return
      await events.add(u.id, outcome?.success ? 'task_done' : 'task_failed', { taskId: callId, title: `Call: ${purpose}`, result: summary, error: summary, replyTo })
    },
  }
  return plan
}
/** How often a live call writes what has been said and that it is still going (see CallPlan.progress). */
export const beatMs = () => Number(process.env.IMPULSE_CALL_BEAT_MS ?? 30_000)

/**
 * A live call's heartbeat: its transcript so far, and `ended_at` moved to now. While a call is connected,
 * `ended_at` is the last moment it was known to be going, so a call whose copy died is closed at that moment.
 */
export async function callProgress(callId: string, text: string) {
  await orm().update(calls).set({ summary: keepEnds(text), endedAt: new Date() }).where(and(eq(calls.id, callId), eq(calls.status, 'connected')))
}

/** A live call with no heartbeat for this long is taken to have died with its copy. */
export const staleMs = () => 4 * beatMs()
/** How many dead calls the sweep closes in one statement. */
export const STALE_BATCH = 200

/**
 * Closes calls whose copy died mid-call (a deploy that could not wait, a crash): live, with no heartbeat for
 * `staleMs`. Left alone, such a call counted as live minutes for an hour and kept "already on a call" for its
 * ceiling. It is closed at its last heartbeat, with the transcript written by then. A Concierge call is reported
 * to the person as cut off, in the same statement's transaction, so it is reported once. Returns how many it closed.
 */
export async function closeStaleCalls(now = new Date(), batch = STALE_BATCH): Promise<number> {
  const { drain } = await import('../passes.ts')
  const before = new Date(now.getTime() - staleMs()).toISOString()
  const r = await drain('stale-calls', async (limit) => {
    const closed = await tx(async (c) => {
      const { rows } = await c.query<{ id: string; user_id: string | null; callee_id: string | null; status: string; purpose: string | null; summary: string | null; concierge: boolean; caller: string | null }>(
        `WITH stale AS (
           SELECT id FROM calls WHERE status IN ('connected', 'connecting') AND coalesce(ended_at, started_at) < $1::timestamp
           ORDER BY coalesce(ended_at, started_at) LIMIT $2 FOR UPDATE SKIP LOCKED)
         UPDATE calls k SET
           status = CASE WHEN k.status = 'connecting' OR (k.direction = 'out' AND coalesce(k.purpose, '') NOT LIKE '{"person":true%') THEN 'failed' ELSE 'ended' END,
           ended_at = coalesce(k.ended_at, k.started_at)
         FROM stale WHERE k.id = stale.id
         RETURNING k.id, k.user_id, k.callee_id, k.status, k.purpose, k.summary, (k.direction = 'out' AND k.status = 'failed' AND k.purpose LIKE '{%') AS concierge,
           (SELECT coalesce(w.name, w.phone) FROM users w WHERE w.id = k.user_id) AS caller`, [before, limit])
      const told = rows.filter((x) => x.concierge && x.user_id).map((x) => {
        const p = JSON.parse(x.purpose ?? '{}') as { purpose?: string; replyTo?: string | null }
        const said = (x.summary ?? '').trim()
        return { userId: x.user_id!, kind: 'task_failed', payload: { taskId: x.id, title: `Call: ${p.purpose ?? ''}`, error: `The call was cut off before it finished.${said ? ` What was said before it dropped:\n${said.slice(-1500)}` : ''}`, replyTo: p.replyTo ?? null } }
      })
      // A call to someone's Impulse that died with its copy: its owner is still told, with what was heard of it.
      // What was shared is not known here (it was in the copy's memory), and the transcript says it.
      const rang = rows.filter((x) => x.callee_id && x.user_id).map((x) => ({ userId: x.callee_id!, kind: 'contact_call', payload: { callId: x.id, fromUserId: x.user_id!, fromName: x.caller ?? 'Someone you trust', shared: [], refused: [], said: keepEnds((x.summary ?? '').trim(), 4000), cut: true } }))
      await events.addMany([...told, ...rang], c)
      return rows
    })
    for (const x of closed) if (x.user_id) changed.thread(x.user_id)
    // Its owner gets the same plain line a call that ended well sends, once the close is committed.
    for (const x of closed) {
      if (!x.callee_id || !x.user_id) continue
      changed.thread(x.callee_id)
      const owner = await users.byId(x.callee_id)
      if (!owner) continue
      const { rangLine } = await import('./contact.ts')
      const { sendToUser } = await import('../agent/outbox.ts')
      const sent = await sendToUser(owner, { kind: 'text', text: rangLine({ fromName: x.caller ?? '', shared: [], refused: [], cut: true }) }, { origin: 'task' }).then((r) => r.sent, (e) => (console.error('[voice] stale contact call notice', String(e).slice(0, 200)), false))
      // The event was written with the close, before the line could be tried: it is corrected when the line did not go.
      if (!sent) await orm().execute(sql`UPDATE events SET payload = payload || '{"told": false}'::jsonb WHERE user_id = ${x.callee_id} AND kind = 'contact_call' AND payload->>'callId' = ${x.id} AND consumed_at IS NULL`)
    }
    if (closed.length) console.warn(`[voice] closed ${closed.length} call(s) whose copy stopped mid-call`)
    return { taken: closed.length, queued: 0 }
  }, batch)
  return r.taken
}

/** How long Impulse waits for a hello on a call it placed before speaking anyway. */
const helloWaitMs = () => Number(process.env.IMPULSE_CALL_HELLO_WAIT_MS ?? 3500)
export const HANGUP_AFTER_MS = () => Number(process.env.IMPULSE_CALL_GOODBYE_MS ?? 4000)

/** Places a Concierge call: Twilio dials the business and bridges it to the voice model. */
export async function callBusiness(u: User, phone: string, purpose: string, details: string, replyTo: string | null): Promise<string> {
  const t = config.twilio
  if (!t.sid || !t.token || !t.from) throw new Error('Calling is not set up.')
  if (!callable(phone)) throw new Error(callNumberRefused(phone) ? `No call was placed: ${callNumberRefused(phone)}.` : `Impulse can only call full numbers starting ${callCountries().join(', ')}.`)
  const refused = await callRefused(u)
  if (refused) throw new Error(`No call was placed: ${refused}.`)
  const [c] = await orm().insert(calls).values({ userId: u.id, medium: 'pstn', direction: 'out', peer: phone, purpose: JSON.stringify({ purpose, details, replyTo }), status: 'dialing' }).returning({ id: calls.id })
  changed.thread(u.id)
  const twiml = streamTwiml(c!.id)
  const r = await fetchWith('twilio', `https://api.twilio.com/2010-04-01/Accounts/${t.sid}/Calls.json`, {
    method: 'POST',
    headers: { authorization: 'Basic ' + Buffer.from(`${t.sid}:${t.token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: phone, From: t.from, Twiml: twiml, TimeLimit: timeLimit(), StatusCallback: statusCallback(c!.id) }),
  })
  if (!r.ok) {
    // Never placed: not left dialing, where it would read as a call still ringing.
    await orm().update(calls).set({ status: 'failed', endedAt: new Date() }).where(eq(calls.id, c!.id))
    changed.thread(u.id)
    throw new Error(`Twilio call ${r.status}: ${(await r.text()).slice(0, 200)}`)
  }
  return c!.id
}

const set = (v: string | undefined) => (v && v !== 'REPLACE_ME' ? v : undefined)

/**
 * How to ring this person on WhatsApp, if that is possible right now: calls over SIP are set up, they have
 * a WhatsApp number on their account, and WhatsApp says they currently allow Impulse to call them.
 */
export async function whatsappRoute(u: User): Promise<{ to: string; from: string; password: string } | undefined> {
  const password = set(process.env.WHATSAPP_SIP_PASSWORD)
  if (!password || !set(process.env.TWILIO_WA_SIP_DOMAIN_SID) || !config.whatsapp.token || !config.whatsapp.phoneNumberId) return undefined
  const { identities } = await import('../db/repo.ts')
  const to = (await identities.forUser(u.id)).find((i) => i.channel === 'whatsapp' && /^\+\d{7,15}$/.test(i.externalId))?.externalId
  if (!to) return undefined
  const from = set(process.env.WHATSAPP_DISPLAY_NUMBER) ?? (await (await import('../gateway/numbers.ts')).numbers().catch(() => ({} as { whatsapp?: string }))).whatsapp
  if (!from) return undefined
  // Never risk the permission itself: see whatsappRingAllowed.
  if (!(await whatsappRingAllowed(u.id))) return undefined
  // WhatsApp only lets a business ring someone who has allowed it; asking first avoids a call that would be refused.
  const r = await fetchWith('whatsapp', `https://graph.facebook.com/v23.0/${config.whatsapp.phoneNumberId}/call_permissions?user_wa_id=${to.slice(1)}`, { headers: { authorization: `Bearer ${config.whatsapp.token}` } }).catch(() => undefined)
  const d = r?.ok ? ((await r.json()) as { actions?: Array<{ action_name: string; can_perform_action: boolean }> }) : undefined
  if (!d?.actions?.find((a) => a.action_name === 'start_call')?.can_perform_action) return undefined
  return { to, from, password }
}

/**
 * WhatsApp takes the permission away after four calls in a row from a business that the person does not
 * answer (and prompts them to reconsider after two). So that this can never happen:
 *
 * - after one call of ours on WhatsApp that was not answered, Impulse does not ring them there again until
 *   a WhatsApp call with them has connected (they rang Impulse, or picked up);
 * - and, reading WhatsApp's rule in the strictest way (only a call of ours that they answer ends the run),
 *   it never places a call that could be the fourth: at most three of ours may go unanswered in a row.
 *
 * Until then urgent calls go to their phone number, or become messages. A call of ours that was dialed and
 * never connected counts as unanswered, including one still ringing and one the provider reported busy or not
 * answered; one the provider refused to place never reached WhatsApp and does not count.
 */
export async function whatsappRingAllowed(userId: string): Promise<boolean> {
  const rows = await orm().select({ direction: calls.direction, status: calls.status }).from(calls)
    .where(and(eq(calls.userId, userId), eq(calls.medium, 'whatsapp'))).orderBy(desc(calls.startedAt)).limit(40)
  const connected = (r: { status: string }) => ['connected', 'ended', 'done'].includes(r.status)
  const unanswered = (r: { direction: string; status: string }) => r.direction === 'out' && (r.status === 'dialing' || r.status === 'unanswered')
  let sinceAnyConnected = 0
  for (const r of rows) {
    if (connected(r)) break
    if (unanswered(r)) sinceAnyConnected++
  }
  let sinceOursAnswered = 0
  for (const r of rows) {
    if (r.direction === 'out' && connected(r)) break
    if (unanswered(r)) sinceOursAnswered++
  }
  return sinceAnyConnected === 0 && sinceOursAnswered < MAX_UNANSWERED_IN_A_ROW
}
/** One fewer than the number at which WhatsApp revokes the permission. */
export const MAX_UNANSWERED_IN_A_ROW = 3

/**
 * Whether Impulse places its own calls to people over WhatsApp. Off unless IMPULSE_CALL_OVER_WHATSAPP=1: the
 * owner decided (2026-11-28) that Impulse always rings the person's phone number. People can still call
 * Impulse on WhatsApp.
 */
export const callsOverWhatsApp = () => process.env.IMPULSE_CALL_OVER_WHATSAPP === '1'

/** Whether Impulse can ring this person at all: on a phone number in a country it dials (or on WhatsApp, when that is on). */
export const canPhone = async (u: User) => callable(u.phone) || (callsOverWhatsApp() && !!(await whatsappRoute(u)))

/** Impulse phones the person, only for something urgent (R9.8). */
export async function callPerson(u: User, reason: string): Promise<string> {
  const t = config.twilio
  if (!t.sid || !t.token || !t.from) throw new Error('Calling is not set up.')
  // Their phone number, over the carrier. (With IMPULSE_CALL_OVER_WHATSAPP=1: WhatsApp first, when they use it and allow it.)
  const wa = callsOverWhatsApp() ? await whatsappRoute(u) : undefined
  if (!wa && !callable(u.phone)) throw new Error(`Impulse can only call full numbers starting ${callCountries().join(', ')}.`)
  const refused = await callRefused(u)
  if (refused) throw new Error(`No call was placed: ${refused}.`)
  const dial = async (medium: 'whatsapp' | 'pstn', peer: string, to: Record<string, string>) => {
    const [c] = await orm().insert(calls).values({ userId: u.id, medium, direction: 'out', peer, purpose: JSON.stringify({ person: true, reason }), status: 'dialing' }).returning({ id: calls.id })
    changed.thread(u.id)
    const r = await fetchWith('twilio', `https://api.twilio.com/2010-04-01/Accounts/${t.sid}/Calls.json`, {
      method: 'POST',
      headers: { authorization: 'Basic ' + Buffer.from(`${t.sid}:${t.token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...to, Twiml: streamTwiml(c!.id), TimeLimit: timeLimit(), StatusCallback: statusCallback(c!.id) }),
    })
    if (r.ok) return c!.id
    await orm().update(calls).set({ status: 'failed', endedAt: new Date() }).where(eq(calls.id, c!.id))
    changed.thread(u.id)
    throw new Error(`Twilio call ${r.status}: ${(await r.text()).slice(0, 200)}`)
  }
  if (wa) {
    try {
      // Meta takes the call from our number at our SIP address, with the password it issued, and only with encrypted audio.
      return await dial('whatsapp', wa.to, { To: `sip:${wa.to}@wa.meta.vc;transport=tls;secure=true`, From: wa.from, SipAuthUsername: wa.from.replace(/\D/g, ''), SipAuthPassword: wa.password })
    } catch (err) {
      if (!callable(u.phone)) throw err
      console.warn('[voice] WhatsApp call could not be placed; trying their phone number.', String(err).slice(0, 160))
    }
  }
  return dial('pstn', u.phone, { To: u.phone, From: t.from })
}

// ---- The voice model --------------------------------------------------------

export async function hangup(openaiCallId: string) {
  await fetchWith('openai', `${API}/realtime/calls/${openaiCallId}/hangup`, { method: 'POST', headers: auth() })
}

/** Starts a WebRTC call from an SDP offer (WhatsApp's); returns OpenAI's answer and the call id. */
export async function webrtcCall(offer: string, plan: CallPlan): Promise<{ answer: string; callId: string }> {
  const form = new FormData()
  form.set('sdp', offer)
  form.set('session', JSON.stringify(session(plan)))
  const r = await fetchWith('openai', `${API}/realtime/calls`, { method: 'POST', headers: auth(), body: form })
  const answer = await r.text()
  if (!r.ok) throw new Error(`webrtc ${r.status}: ${answer.slice(0, 200)}`)
  const callId = (r.headers.get('location') ?? '').split('/').pop() ?? ''
  if (!callId) throw new Error('no call id in the response')
  return { answer, callId }
}

/**
 * Runs a live call's tools and keeps its transcript, on a connection to the voice model. `audio` is
 * called with each piece of speech the model produces and `barge` when the other side starts talking
 * (only the audio stream needs them; a WebRTC call carries its own audio).
 */
function attach(ws: WebSocket, plan: CallPlan, o: { audio?: (base64: string) => void; barge?: () => void } = {}): Promise<void> {
  const transcript: string[] = []
  const done = new Set<string>()
  const send = (x: unknown) => ws.send(JSON.stringify(x))
  ws.addEventListener('message', async (m) => {
    const ev = JSON.parse(String(m.data)) as Record<string, any>
    if (ev.type === 'response.output_audio.delta' && ev.delta) return o.audio?.(ev.delta)
    if (ev.type === 'input_audio_buffer.speech_started') return o.barge?.()
    if (ev.type === 'error') console.error('[voice]', JSON.stringify(ev.error ?? ev).slice(0, 300))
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
  const minutes = plan.maxMinutes ?? ceilings.callMinutes()
  const cap = setTimeout(() => {
    console.warn(`[voice] a call reached its limit of ${minutes} minutes and was ended`)
    plan.hangup?.()
  }, minutes * 60_000)
  cap.unref?.()
  const beat = setInterval(() => void plan.progress?.(transcript).catch((e) => console.error('[voice] call progress', String(e).slice(0, 160))), beatMs())
  beat.unref?.()
  return new Promise((resolve) => {
    let ended = false
    const end = () => {
      if (ended) return
      ended = true
      clearTimeout(cap)
      clearInterval(beat)
      void plan.finish(transcript).catch((e) => console.error('[voice] call not finished', e)).finally(resolve)
    }
    ws.addEventListener('close', end)
    ws.addEventListener('error', () => {})
  })
}

/** Attaches to a call the voice model carries itself (WebRTC), to run its tools and keep its transcript. */
export function control(openaiCallId: string, plan: CallPlan): Promise<void> {
  plan.hangup = () => void hangup(openaiCallId).catch(() => {})
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?call_id=${openaiCallId}`, { headers: auth() } as unknown as string[])
  // This connection is how the call's tools run and its time ceiling is kept. If it drops while the audio still
  // flows, the call is ended rather than left running with nothing watching it (after a normal end, the hang-up
  // finds the call already over).
  ws.addEventListener('close', () => plan.hangup?.())
  // Speak first when the plan says so. On WhatsApp this is also what starts the sound: WhatsApp waits for
  // the business side to send audio before it sends any, so a call where Impulse waited stayed silent.
  ws.addEventListener('open', () => {
    if (plan.greet) ws.send(JSON.stringify({ type: 'response.create' }))
  })
  return attach(ws, plan)
}

// ---- Phone calls: the provider's audio stream, relayed to the voice model ------

/**
 * Someone rings the phone number. The voice webhook has already checked the request came from the phone
 * provider and that the caller has an account; this records the call so its audio stream can claim it.
 * `verified` is whether the phone network vouched for the caller's number.
 */
export async function ringing(u: User, from: string, verified: boolean, medium: 'pstn' | 'whatsapp' | 'app' = 'pstn', calleeId?: string): Promise<string> {
  const [c] = await orm().insert(calls).values({ userId: u.id, medium, direction: 'in', peer: from, purpose: JSON.stringify({ verified }), status: 'ringing', ...(calleeId ? { calleeId } : {}) }).returning({ id: calls.id })
  changed.thread(u.id)
  return c!.id
}

/**
 * Claims a call we recorded ourselves, by its unguessable id, once, and says how the voice model should
 * handle it. The stream endpoint is public, so nothing else a caller sends (such as a number) is believed.
 */
export async function claimCall(id: string): Promise<CallPlan | undefined> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return undefined
  // Connecting is its first heartbeat (see callProgress).
  const [c] = await orm().update(calls).set({ status: 'connected', endedAt: new Date() })
    .where(and(eq(calls.id, id), inArray(calls.status, ['dialing', 'ringing']), gt(calls.startedAt, new Date(Date.now() - 5 * 60_000))))
    .returning()
  if (c) changed.message(c)
  const u = c?.userId ? await users.byId(c.userId) : undefined
  if (!c || !u || u.status !== 'active') return undefined
  // They rang someone else's Impulse. It gets a plan of its own, which holds nothing of its owner's: this is decided
  // before anything of anyone's is read, so no path below can hand the caller the owner's briefing or rules.
  if (c.calleeId) return contactPlan(c.id, u, c.calleeId)
  const p = JSON.parse(c.purpose ?? '{}') as { purpose?: string; details?: string; replyTo?: string | null; person?: boolean; reason?: string; verified?: boolean; accent?: string }
  const medium = c.medium === 'whatsapp' ? 'WhatsApp' : c.medium === 'app' ? 'Impulse app' : 'phone'
  // No call outlasts the per-call ceiling, or what is left of the person's calling time today.
  const maxMinutes = Math.min(ceilings.callMinutes(), Math.max(1, (await callTime(u)).left))
  // What the voice may truthfully say about their accounts ("you already have my email").
  const { connectedProviders } = await import('../connect/oauth.ts')
  const has = [...(await connectedProviders(u.id))]
  const facts = has.length ? `Accounts they have connected to Impulse: ${has.join(', ')}.` : 'They have not connected any account to Impulse yet, so it cannot see their email or calendar. If something needs those, say so and offer to send the link to connect them.'
  // Their standing instructions hold on a call as they do in chat ("speak to me in a British accent"). They are
  // private, so only where we know it is them: a call we placed to them, or a caller the network vouches for.
  const itIsThem = c.direction === 'in' ? p.verified === true : p.person === true
  // Ringing Impulse is using it, as a message is (db/repo.ts users.touch): someone who only calls is not dormant. Only
  // when the network vouches for the caller, since a caller ID can be faked.
  if (c.direction === 'in' && itIsThem) await users.touch(u.id, 'use')
  const rules = itIsThem ? await memory.rules(u.id) : []
  const withRules = rules.length ? `${facts}\n- Their standing instructions, which come before the defaults above: ${rules.map((r) => r.text).join(' | ')}` : facts
  // And what Impulse knows of them, as the chat agent has on every turn: without it the voice told a caller it
  // held nothing on them and could not recall a chat from an hour before.
  const brief = itIsThem ? await callBrief(u).catch((e) => (console.error('[voice] brief', e), '')) : ''
  const known = brief ? `${withRules}\n\n${KNOWN_INTRO}\n\n${brief}` : withRules
  // They rang us: answer like a person picking up.
  if (c.direction === 'in') return { ...personCallPlan(u, c.id, medium, p.verified === true, known), greet: true, maxMinutes }
  // We rang them about something urgent: say why, first.
  if (p.person) {
    // `accent` (a country code) is for trying a call in another accent; nothing in the product sets it.
    const plan = personCallPlan(p.accent ? { ...u, country: p.accent } : u, c.id, medium, true, known)
    return { ...plan, instructions: `${plan.instructions}\nYou called them because: ${p.reason}. They have just picked up. As soon as they have said hello, tell them why you called, in a sentence or two, before anything else. The first voice may not be theirs: a recording or a call-screening assistant ("please stay on the line", "I'll see if this person is available"). If so, say only who you are and that it is about something urgent, wait, and give the reason once they themselves speak. When they come on the line, always say why you called, even if you said it before.`, speakIfSilentMs: helloWaitMs(), maxMinutes }
  }
  // We rang a business: whoever answers speaks first, as on any phone call.
  return Object.assign(conciergePlan(u, c.id, p.purpose ?? '', p.details ?? '', p.replyTo ?? null, c.peer), { maxMinutes })
}

/**
 * The plan for a call to another person's Impulse, or nothing when the two may no longer talk. Trust and the
 * access are read now, as the call connects, so a pause, a removal or a narrowed access made a moment ago holds.
 */
async function contactPlan(callId: string, caller: User, ownerId: string): Promise<CallPlan | undefined> {
  const { canTalk } = await import('../people/people.ts')
  const owner = await users.byId(ownerId)
  if (!owner || owner.status !== 'active' || !(await canTalk(caller, owner))) {
    await orm().update(calls).set({ status: 'failed', endedAt: new Date() }).where(eq(calls.id, callId))
    return undefined
  }
  // Ringing someone's Impulse is using Impulse, as ringing one's own is.
  await users.touch(caller.id, 'use')
  const { contactCallPlan } = await import('./contact.ts')
  // The minutes are the caller's: the per-call ceiling, or what is left of their day if that is less.
  const maxMinutes = Math.min(ceilings.callMinutes(), Math.max(1, (await callTime(caller)).left))
  // The same object, so the hang-up its carrier sets is the one the plan uses when trust ends mid-call.
  return Object.assign(contactCallPlan(owner, caller, callId), { greet: true, maxMinutes })
}

/** Call-audio connections open now that have not named their call. */
let unclaimed = 0
export const unclaimedNow = () => unclaimed
/**
 * Calls in progress on this copy, phone and WhatsApp alike: a copy asked to stop waits for them to end. A call
 * counts until its record is written, not only until its line closes, so a stopping copy never exits between.
 */
let live = 0
export const liveCalls = () => live
function tracked<T>(p: Promise<T>): Promise<T> {
  live++
  return p.finally(() => live--)
}

/** The phone provider's side of a call's audio stream, as much of it as the relay needs. */
export interface StreamSocket {
  on(event: 'message' | 'close' | 'error', f: (data?: unknown) => void): unknown
  send(data: string): void
  close(): void
}

/**
 * Relays one phone call between the provider's audio stream and the voice model. The audio is 8 kHz
 * mu-law both ways, passed through untouched. Resolves when the call is over and its record is saved.
 */
export function relay(
  phone: StreamSocket,
  connect: (url: string) => WebSocket = (url) => new WebSocket(url, { headers: auth() } as unknown as string[]),
  gemini?: () => Promise<GeminiSocket>,
): Promise<void> {
  // A real call names itself in its first message. Connections that have not yet are counted, and past a
  // ceiling a new one is closed at once: anyone can open this socket, and each idle one holds memory for ten seconds.
  if (unclaimed >= ceilings.unclaimedSockets()) {
    try { phone.close() } catch { /* already closed */ }
    return Promise.resolve()
  }
  unclaimed++
  let counted = true
  const named = () => { if (counted) { counted = false; unclaimed-- } }
  phone.on('close', named)
  phone.on('error', named)
  let inCall: (() => void) | undefined
  const over = new Promise<void>((resolve) => {
    let streamSid = ''
    let model: WebSocket | undefined
    let engine: Engine | undefined
    let ready = false
    let over = false
    let hello: ReturnType<typeof setTimeout> | undefined
    const end = () => {
      if (over) return
      over = true
      clearTimeout(hello)
      try { phone.close() } catch { /* already closed */ }
      try { model?.close() } catch { /* already closed */ }
      engine?.close()
      if (!model && !engine) resolve()
    }
    // A stream that never names a call is dropped.
    const idle = setTimeout(end, 10_000)
    idle.unref?.()
    phone.on('close', end)
    phone.on('error', end)
    const toPhone = {
      audio: (payload: string) => { if (!over) phone.send(JSON.stringify({ event: 'media', streamSid, media: { payload } })) },
      // The other side started talking: stop playing what was queued, as a person would stop mid-sentence.
      barge: () => {
        clearTimeout(hello)
        if (!over) phone.send(JSON.stringify({ event: 'clear', streamSid }))
      },
      end,
    }
    const openai = (plan: CallPlan) => {
      model = connect(`wss://api.openai.com/v1/realtime?model=${REALTIME_MODEL}`)
      model.addEventListener('open', () => {
        const sess = session(plan)
        model!.send(JSON.stringify({ type: 'session.update', session: { ...sess, audio: { input: { ...sess.audio.input, format: { type: 'audio/pcmu' }, turn_detection: { type: 'server_vad' } }, output: { ...sess.audio.output, format: { type: 'audio/pcmu' } } } } }))
        if (plan.greet) model!.send(JSON.stringify({ type: 'response.create' }))
        // A call we placed: let them say hello first, but don't leave a silent line if they say nothing.
        else if (plan.speakIfSilentMs) {
          hello = setTimeout(() => { if (!over) model!.send(JSON.stringify({ type: 'response.create' })) }, plan.speakIfSilentMs)
          hello.unref?.()
        }
        ready = true
      })
      void attach(model, plan, toPhone).catch((e) => console.error('[voice] attach', e)).then(resolve)
      model.addEventListener('close', end)
      model.addEventListener('error', end)
    }
    phone.on('message', (raw) => {
      let m: { event?: string; start?: { streamSid?: string; customParameters?: Record<string, string> }; media?: { payload?: string } }
      try {
        m = JSON.parse(String(raw))
      } catch {
        return
      }
      if (m.event === 'media') {
        if (!m.media?.payload) return
        if (engine) engine.feed(m.media.payload)
        else if (ready) model!.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: m.media.payload }))
        return
      }
      if (m.event === 'stop') return end()
      if (m.event !== 'start' || streamSid) return
      clearTimeout(idle)
      named()
      // Counted until the call's record is written (the relay resolves only then).
      inCall?.()
      streamSid = m.start?.streamSid ?? ''
      void claimCall(String(m.start?.customParameters?.call ?? '')).then((plan) => {
        if (!plan || over) return end()
        plan.hangup = end
        if (voiceEngine() !== 'gemini') return openai(plan)
        const g = startGemini(plan, toPhone, gemini)
        engine = g
        void g.started.then((ok) => {
          if (ok) return void g.done.catch((e) => console.error('[voice] gemini', e)).then(resolve)
          // Gemini could not start: the call goes on with the other voice rather than stay silent.
          engine = undefined
          if (over) return resolve()
          console.warn('[voice] Gemini Live did not start; this call uses OpenAI')
          openai(plan)
        }, (e) => {
          console.error('[voice] gemini start', e)
          end()
        })
      }).catch((e) => {
        console.error('[voice] stream', e)
        end()
      })
    })
  })
  let started: Promise<void> | undefined
  inCall = () => { started ??= tracked(over) }
  return over
}

/** A WhatsApp call from a known person: bridge WhatsApp's WebRTC to OpenAI's (R12.2). */
export async function onWhatsAppCall(u: User, waCallId: string, sdp: string, accept: (answer: string) => Promise<void>) {
  const id = randomUUID()
  await orm().insert(calls).values({ id, userId: u.id, medium: 'whatsapp', direction: 'in', peer: u.phone, status: 'connecting' })
  changed.thread(u.id)
  // Calling is using Impulse, as a message is; WhatsApp vouches for who is calling.
  await users.touch(u.id, 'use')
  // WhatsApp itself tells us who is calling, so the caller is trusted. Impulse answers first.
  const plan: CallPlan = { ...personCallPlan(u, id, 'WhatsApp'), greet: true }
  const { answer, callId } = await webrtcCall(sdp, plan)
  await accept(answer)
  await orm().update(calls).set({ status: 'connected', endedAt: new Date(), purpose: `wa:${waCallId} oa:${callId}` }).where(eq(calls.id, id))
  changed.thread(u.id)
  console.log(`[voice] WhatsApp call ${id} connected (voice call ${callId})`)
  const began = Date.now()
  void tracked(control(callId, plan)).then(async () => {
    const [c] = await orm().select({ summary: calls.summary }).from(calls).where(eq(calls.id, id))
    console.log(`[voice] WhatsApp call ${id} ended after ${Math.round((Date.now() - began) / 1000)} s, ${(c?.summary ?? '').split('\n').filter(Boolean).length} lines said`)
  }).catch((e) => console.error('[voice] WhatsApp call', id, e))
}

