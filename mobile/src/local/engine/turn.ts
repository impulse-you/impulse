// Answering the person, one message at a time, in the order they wrote. Each message: shown as read, routed to the one
// skill it needs (a single short call), answered by that skill, and the answer stored. A message whose answer was cut
// off (the phone stopped the app) is taken up again at the next start. After the answer, in the work lane where it
// never holds up the chat: what is worth keeping is noted, the conversation's summary is brought up to date, and a
// thread that has grown is named.
import { emitLive } from '@/lib/live'
import { dbGeneration } from '../db/sql'
import { messages, profile, summary, topics, turns } from '../db/repo'
import { askJson } from '../model/ask'
import { theModel } from '../model'
import { ModelError, type LocalModel } from '../model/types'
import { cut, fit, roomFor } from './budget'
import { gather } from './context'
import { LEARN_RULE, LEARN_SCHEMA, ROUTE_RULE, ROUTE_SCHEMA, SUMMARY_RULE, TOPIC_RULE, type Skill } from './prompts'
import { skillFor, tidy, type Said } from './skills'
import { notes } from '../db/repo'

/** Words that say what is happening when there is no model to answer yet, or it failed. */
export const NOT_READY = "I'm still getting ready on this phone. I'll answer as soon as I can."
export const TROUBLE = "Sorry, I couldn't answer that just now. Please try again in a moment."

/** Picks the skill a message needs. */
export async function route(model: LocalModel, text: string, recent: string): Promise<{ kind: Skill; title?: string; goal?: string }> {
  return askJson(model, { system: ROUTE_RULE, prompt: fit([{ title: 'The last messages', text: recent, max: 1200 }, { title: 'The message to sort', text, max: 2400, keep: true }], roomFor(model.window, 300)), schema: ROUTE_SCHEMA, maxTokens: 300, lane: 'chat' })
}

/** Messages that need no model: a pasted code from someone's Impulse, and the like, register here. */
type Before = (text: string, messageId: string) => Promise<Said[] | undefined>
const before: Before[] = []
export function beforeRouting(f: Before) {
  before.push(f)
}

async function say(said: Said[], topicId: string | null, gen = dbGeneration()) {
  // Everything was erased while the answer was being written: it is not said into the fresh chat.
  if (dbGeneration() !== gen) return
  for (const s of said) await messages.add({ sender: 'impulse', text: s.text, ...(s.card ? { card: s.card } : {}), topicId })
  emitLive({ t: 'thread', id: 'impulse' })
}

/** Answers one message. Safe to call twice: a message already answered is left alone. */
export async function answer(messageId: string): Promise<void> {
  const gen = dbGeneration()
  if ((await turns.status(messageId)) === 'done') return
  const m = await messages.row(messageId)
  if (!m || m.sender !== 'me') return
  await turns.begin(messageId)
  await messages.markRead(messageId)
  emitLive({ t: 'typing', id: 'impulse' })
  const model = await theModel()
  if (!model) {
    // Left running: answered once the model is there (start.ts takes unanswered messages up again).
    return
  }
  try {
    for (const f of before) {
      const said = await f(m.text, messageId)
      if (said) {
        await say(said, m.topicId, gen)
        await turns.end(messageId)
        return
      }
    }
    const recent = (await messages.recent(5, m.topicId)).filter((x) => x.id !== messageId).map((x) => `${x.sender === 'me' ? 'Them' : 'You'}: ${cut(x.text, 300)}`).join('\n')
    const text = m.text || (m.files.length ? `(they sent ${m.files.map((f) => f.name ?? 'a file').join(', ')})` : '')
    if (!text) {
      // A voice note with no words: the phone could not make it out, or this build cannot listen (Expo Go).
      await say([{ text: "I couldn't make out that voice note. Could you say it again, or type it?" }], m.topicId, gen)
      await turns.end(messageId)
      return
    }
    const named = await listenForName(model, text).catch(() => undefined)
    // A message that only gives their name ("I am Vivek") is answered as conversation: routed, a few words about
    // themselves read as asking what Impulse knows about them. One that also asks for something is routed as usual.
    const r = named && onlyIntroduces(text, named) ? { kind: 'talk' as const } : await withRetry(() => route(model, text, recent))
    const said = await withRetry(() => skillFor(r.kind)({ model, text, messageId, topicId: m.topicId, route: r }))
    await say(said, m.topicId, gen)
    await turns.end(messageId)
    if (r.kind !== 'forget') void afterTurn(model, text, r.kind !== 'remember').catch(() => undefined)
  } catch (e) {
    if (e instanceof ModelError && e.kind === 'stopped') return
    await say([{ text: e instanceof ModelError && e.kind === 'unavailable' ? e.message : TROUBLE }], m.topicId, gen)
    await turns.end(messageId, 'failed')
  } finally {
    emitLive({ t: 'thread', id: 'impulse' })
  }
}

/** A busy model is tried again a few times, with a growing wait. */
async function withRetry<T>(f: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await f()
    } catch (e) {
      if (!(e instanceof ModelError && e.kind === 'busy') || i >= tries) throw e
      await new Promise((r) => setTimeout(r, 400 * 2 ** i + Math.random() * 300))
    }
  }
}

/** After an answer, in the work lane: notes, the summary, a thread's name. */
/**
 * Until Impulse knows the person's name (there is no account to read it from), it listens for it, before it answers,
 * so the answer already knows it. Asked only while the name is unknown, so it costs one short call, once.
 */
/** Words that only introduce a person: a message made of these and their name asks for nothing else. */
const INTRO = new Set(['i', 'am', 'im', "i'm", 'my', 'name', 'names', "name's", 'is', 'call', 'me', 'you', 'can', 'it', 'its', "it's", 'this', 'here', 'hi', 'hello', 'hey', 'and', 'please', 'just', 'the', 'thanks', 'so', 'yes', 'sure', 'oh'])
/** True when the message only gives their name ("I am Vivek", "call me Sam please"), and asks for nothing more. */
export function onlyIntroduces(text: string, name: string): boolean {
  const rest = text.toLowerCase().split(name.toLowerCase()).join(' ').replace(/[’]/g, "'").replace(/[^a-z' ]+/g, ' ').split(/\s+/).filter(Boolean)
  return rest.every((w) => INTRO.has(w))
}

/** Learns their name from what they wrote, until it is known. Answers the name when this message gave it. */
export async function listenForName(model: LocalModel, text: string): Promise<string | undefined> {
  if ((await profile.get())?.name || text.trim().length > 200) return undefined
  const r = await askJson<{ name: string }>(model, { system: 'If the person says what their name is or what to call them in this message, give that name, as they wrote it. Otherwise give an empty name. Answer in JSON.', prompt: `They wrote: ${text}`, schema: { type: 'object', properties: { name: { type: 'string', maxLength: 60 } }, required: ['name'], additionalProperties: false }, maxTokens: 30, lane: 'chat' })
  const name = r.name.trim()
  if (!name || name.length > 60 || /\d/.test(name)) return undefined
  await profile.set({ name })
  return name
}

export async function afterTurn(model: LocalModel, text: string, learn = true): Promise<void> {
  if (learn && text.trim().length >= 15) {
    const r = await askJson<{ notes: Array<{ kind: string; subject?: string; text: string; basis: 'said' | 'inferred' }> }>(model, { system: LEARN_RULE, prompt: `They wrote: ${cut(text, 2000)}`, schema: LEARN_SCHEMA, maxTokens: 300, lane: 'work' })
    for (const n of r.notes) await notes.keep({ kind: n.kind, subject: n.subject ?? null, text: n.text, basis: n.basis })
  }
  await summarise(model)
  for (const id of await topics.unnamed()) {
    const said = (await messages.page({ topic: id, limit: 8 })).items.map((x) => `${x.from === 'me' ? 'Them' : 'Impulse'}: ${cut(x.text, 200)}`).join('\n')
    const name = tidy(await model.ask({ system: TOPIC_RULE, prompt: said, maxTokens: 20, lane: 'work' })).replace(/["“”.]/g, '').slice(0, 40)
    if (name) await topics.name(id, name)
  }
}

/** Every six new messages, the summary is written again from the old one and what was said since. */
export async function summarise(model: LocalModel, every = 6): Promise<void> {
  const s = await summary.get()
  const since = await messages.since(s?.upto ?? null, 60)
  if (since.length < every) return
  const said = since.map((x) => `${x.sender === 'me' ? 'Them' : 'Impulse'}: ${cut(x.text, 300)}`).join('\n')
  const prompt = fit([{ title: 'The old summary', text: s?.text ?? '(none yet)', max: 1500 }, { title: 'New messages', text: said, max: 12000, keep: true }], roomFor(model.window, 400))
  const text = tidy(await model.ask({ system: SUMMARY_RULE, prompt, maxTokens: 400, lane: 'work' }))
  if (text) await summary.set(text, since.at(-1)!.at)
}

// ---- One answer at a time, in order ----------------------------------------------------------------------------

let chain: Promise<void> = Promise.resolve()

/** Answers every message not answered yet, in order. Safe to call as often as wanted. */
export function kickChat(): Promise<void> {
  chain = chain.then(async () => {
    for (const { id } of await messages.unanswered()) await answer(id)
  }).catch(() => undefined)
  return chain
}

/** For the screen: true while an answer is being written. */
export const busy = () => turns.busy()

/** The context a skill would see, for tests. */
export { gather }
