// Trusted people, phone to phone (codes.ts says how a code travels). The rules the hosted Impulse keeps hold here:
// - connecting needs both sides: a code is shared, the other accepts with a tap, and their code comes back;
// - what a trusted person may learn is set in plain words, free or busy without details to begin with;
// - a question outside what they may learn is refused, and the owner is told;
// - the owner is told every time something is shared;
// - nothing is sent by Impulse itself: each code goes in a message the person sends from the share sheet.
// What someone says of themselves in a code is their claim, so it is shown as theirs, with whether their number is in
// the phone's contacts.
import { Share } from 'react-native'
import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import nacl from 'tweetnacl'
import { emitLive } from '@/lib/live'
import { messages, people, profile, type Person } from '../db/repo'
import { askJson } from '../model/ask'
import { addSkill, type Said, type SkillFn } from '../engine/skills'
import { beforeRouting } from '../engine/turn'
import { askYes, onYes } from '../rules/gate'
import { route } from '../routes'
import { onErase } from '../erasers'
import { eventsBetween, eventLine, findPeople, freeTimes, rangeOf } from '../connect/phone'
import { whenLabel } from '../engine/when'
import { ACCESS_WORDS, accessOf, b64, connectCode, findCode, linkOf, newIdentity, NEEDS, sealFor, unb64, type Access, type Card, type Identity } from './codes'

const KEY = 'impulse.identity'

// The phone's engine may have no source of random bytes for tweetnacl: the phone's own is used then.
try {
  nacl.randomBytes(1)
} catch {
  nacl.setPRNG((x, n) => x.set(Crypto.getRandomBytes(n)))
}

let me: Identity | undefined
export async function identity(): Promise<Identity> {
  if (me) return me
  const raw = await SecureStore.getItemAsync(KEY)
  if (raw) {
    const j = JSON.parse(raw) as { pk: string; sk: string }
    return (me = { publicKey: unb64(j.pk), secretKey: unb64(j.sk) })
  }
  const made = newIdentity()
  await SecureStore.setItemAsync(KEY, JSON.stringify({ pk: b64(made.publicKey), sk: b64(made.secretKey) }))
  return (me = made)
}
onErase(async () => {
  me = undefined
  await SecureStore.deleteItemAsync(KEY).catch(() => undefined)
})

/** This phone's connect code, with what the person has said of themselves. */
export async function myCode(accept = false): Promise<string | undefined> {
  const p = await profile.get()
  if (!p?.name) return undefined
  return connectCode({ key: b64((await identity()).publicKey), name: p.name, ...(p.phone ? { phone: p.phone } : {}), ...(p.email ? { email: p.email } : {}), ...(accept ? { accept: true } : {}) })
}

/** Opens the share sheet with a code inside words a person can read, fit for any messaging app. */
async function share(words: string, code: string) {
  await Share.share({ message: `${words}\n\n${linkOf(code)}\n\nOr paste this into Impulse.\n${code}` }).catch(() => undefined)
}

const say = async (text: string, card?: Said['card']) => {
  await messages.add({ sender: 'impulse', text, ...(card ? { card } : {}) })
  emitLive({ t: 'thread', id: 'impulse' })
}

/** Whether a number someone gave is in the phone's contacts, as said beside their claim. */
async function known(c: Card): Promise<string> {
  if (!c.phone) return 'They gave no number.'
  const digits = c.phone.replace(/\D/g, '').slice(-8)
  const found = (await findPeople(c.name.split(' ')[0] ?? c.name, 10).catch(() => [])).some((p) => p.phones.some((n) => n.replace(/\D/g, '').endsWith(digits)))
  return found ? 'Their number is in your contacts.' : 'Their number is not in your contacts.'
}

// ---- Codes pasted into the chat --------------------------------------------------------------------------------

beforeRouting(async (text) => {
  const found = findCode(text)
  if (!found) return undefined
  if (found.kind === 'connect') return receiveConnect(found.card)
  const from = await people.byKey(found.from)
  if (!from || from.status !== 'trusted') return [{ text: 'That message is from an Impulse you have not connected with, so I did not open it.' }]
  let body: { t?: string; id?: string; kind?: string; range?: string; text?: string; answer?: string }
  try {
    body = found.open(await identity()) as typeof body
  } catch (e) {
    return [{ text: e instanceof Error ? e.message : 'I could not open that message.' }]
  }
  if (body.t === 'answer') return [{ text: `${from.name}'s Impulse answered. ${body.answer ?? ''}`.trim() }]
  if (body.t === 'ask') return answerAsk(from, body.kind === 'events' ? 'events' : body.kind === 'message' ? 'message' : 'free', body.range ?? '', body.text ?? '')
  return [{ text: 'I could not read that message.' }]
})

async function receiveConnect(c: Card): Promise<Said[]> {
  if (c.key === b64((await identity()).publicKey)) return [{ text: 'That is your own code. Send it to someone you trust, and paste theirs here.' }]
  const had = await people.byKey(c.key)
  if (c.accept && had?.status === 'asked') {
    await people.set(had.id, { status: 'trusted' })
    return [{ text: `You are now connected with ${c.name}'s Impulse. They can learn ${ACCESS_WORDS[had.access as Access] ?? ACCESS_WORDS.free_busy}, and I will tell you every time.` }]
  }
  if (had?.status === 'trusted') return [{ text: `You are already connected with ${had.name}'s Impulse.` }]
  // An answer to a code of theirs this phone has no record of (it cannot know whom a code was sent to): it still
  // needs the person's tap, or anyone could connect themselves by sending an answer.
  const id = await people.put({ name: c.name, phone: c.phone ?? null, email: c.email ?? null, boxKey: c.key, status: 'asking_me', access: 'free_busy' })
  const q = await askYes({ kind: 'people_accept', text: `Connect with ${c.name}'s Impulse?`, yes: 'Connect', reason: `Says they are ${c.name}${c.phone ? `, ${c.phone}` : ''}. ${await known(c)} They will learn only when you are free or busy until you say more.`, args: { id, answered: !!c.accept } })
  return [{ text: c.accept ? `${c.name} answered your code to connect.` : `${c.name} wants to connect their Impulse with yours.`, card: { kind: 'choice', question: q } }]
}

onYes('people_accept', async (a) => {
  const p = await people.byId(String(a.id))
  if (!p) return 'That request is no longer here.'
  await people.set(p.id, { status: 'trusted' })
  // They answered a code of this phone's, so theirs already knows this one: nothing goes back.
  if (a.answered) return `Connected with ${p.name}'s Impulse. They can learn when you are free or busy, and I will tell you every time.`
  const code = await myCode(true)
  if (!code) return `Connected. Tell me your name first, so ${p.name}'s Impulse knows who it is talking to, then I will give you your code to send back.`
  await share(`Your Impulse and mine are connected now.`, code)
  return `Connected with ${p.name}'s Impulse. Send them the message from the share sheet, so theirs knows yours too.`
})

/** Answers another Impulse's question within what its person may learn, and tells the owner, every time. */
async function answerAsk(from: Person, kind: 'free' | 'events' | 'message', range: string, text: string): Promise<Said[]> {
  const access = (from.access as Access) || 'free_busy'
  if (!NEEDS[kind].includes(access)) {
    return [{ text: `${from.name}'s Impulse asked ${kind === 'events' ? 'what is on your calendar' : 'when you are free'}, which is more than you let them learn, so I did not answer. You can tell me to share more with ${from.name}.` }]
  }
  if (kind === 'message') return [{ text: `${from.name}'s Impulse passed on a message. ${text}` }]
  const now = new Date()
  const { from: start, to } = rangeOf(range, now)
  const events = await eventsBetween(start, to).catch(() => [])
  const answer = kind === 'events'
    ? events.length ? events.slice(0, 12).map((e) => eventLine(e, now)).join('\n') : 'Nothing on the calendar then.'
    : freeTimes(events, start, to).slice(0, 8).map((f) => `${whenLabel(f.start, now)} until ${f.end.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase()}`).join('\n') || 'Not free then.'
  const code = sealFor(from.boxKey, await identity(), { t: 'answer', answer: `${kind === 'free' ? 'Free' : 'On the calendar'} ${range || 'today'}.\n${answer}` })
  await share(`An answer from my Impulse to ${from.name}'s.`, code)
  return [{ text: `${from.name}'s Impulse asked ${kind === 'free' ? 'when you are free' : 'what is on your calendar'} ${range || 'today'}. I shared ${kind === 'free' ? 'only the times you are free' : 'what is on your calendar'}. Send it from the share sheet.` }]
}

// ---- The chat skill --------------------------------------------------------------------------------------------

const PEOPLE_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['connect', 'ask_free', 'ask_events', 'pass_message', 'access', 'list'] },
    who: { type: 'string', maxLength: 80 },
    range: { type: 'string', maxLength: 80 },
    text: { type: 'string', maxLength: 600 },
  },
  required: ['action'],
  additionalProperties: false,
}
const PEOPLE_RULE = 'They asked about connecting with, or asking, someone else’s Impulse. Say what to do: connect (share their code with someone), ask_free (ask when someone is free), ask_events (ask what is on someone’s calendar), pass_message (pass someone a message), access (change what someone may learn about them, in their words in text), or list (who they are connected with). who is the person’s name. Copy their words for the days in range. Answer in JSON.'

const peopleSkill: SkillFn = async (t) => {
  const r = await askJson<{ action: string; who?: string; range?: string; text?: string }>(t.model, { system: PEOPLE_RULE, prompt: `They wrote: ${t.text}`, schema: PEOPLE_SCHEMA, maxTokens: 200, lane: 'chat' })
  const all = await people.list()
  if (r.action === 'connect') {
    const code = await myCode()
    if (!code) return [{ text: 'What should I tell their Impulse your name is? Once I know, I will give you your code to send.' }]
    await share('I would like to connect my Impulse with yours, so they can find times and pass on messages for us.', code)
    return [{ text: 'Send that from the share sheet to whoever you trust. When their code comes back, paste it here, or tap it if your messaging app shows it as a link.' }]
  }
  if (r.action === 'list') {
    const trusted = all.filter((p) => p.status === 'trusted')
    return [{ text: trusted.length ? `You are connected with ${trusted.map((p) => `${p.name}, who can learn ${ACCESS_WORDS[p.access as Access] ?? ACCESS_WORDS.free_busy}`).join('. ')}.` : 'You are not connected with anyone yet. Ask me to connect you with someone you trust.' }]
  }
  const who = (r.who ?? '').toLowerCase().split(/\s+/)[0] ?? ''
  const person = all.find((p) => p.status === 'trusted' && who && p.name.toLowerCase().includes(who))
  if (!person) return [{ text: `I'm not connected with ${r.who ? `${r.who}'s` : 'their'} Impulse yet. Ask me to connect, and I will give you a code to send them.` }]
  if (r.action === 'access') {
    const access = accessOf(r.text ?? t.text)
    await people.set(person.id, { access })
    return [{ text: `Done. ${person.name}'s Impulse can now learn ${ACCESS_WORDS[access]}.` }]
  }
  const kind = r.action === 'ask_events' ? 'events' : r.action === 'pass_message' ? 'message' : 'free'
  const code = sealFor(person.boxKey, await identity(), { t: 'ask', kind, range: r.range ?? '', text: r.text ?? '' })
  await share(`A message from my Impulse to ${person.name}'s.`, code)
  return [{ text: `Send that to ${person.name} from the share sheet. Their Impulse will answer once they open it, and I will tell you what it says.` }]
}
addSkill('people', peopleSkill)

// ---- The Trusted people screen ---------------------------------------------------------------------------------

const statusOf = (p: Person) => (p.status === 'trusted' ? 'active' : p.status === 'asking_me' ? 'pending_mine' : p.status === 'asked' ? 'pending_theirs' : 'blocked')

route('GET', /^\/connections$/, async () => {
  const code = await myCode()
  return { status: 200, body: { link: code ? linkOf(code) : '', code: code ?? '', contacts: (await people.list()).map((p) => ({ userId: p.id, connectionId: p.id, name: p.name, phone: p.phone ?? '', status: statusOf(p), access: ACCESS_WORDS[p.access as Access] ?? ACCESS_WORDS.free_busy })) } }
})
route('POST', /^\/connections\/share$/, async () => {
  const code = await myCode()
  if (!code) return { status: 400, body: { error: 'Tell Impulse your name first, in the chat or in Your account.' } }
  await share('I would like to connect my Impulse with yours, so they can find times and pass on messages for us.', code)
  return { status: 200, body: {} }
})
route('POST', /^\/connections\/paste$/, async ({ body }) => {
  const said = await (async () => {
    const found = findCode(String(body.text ?? ''))
    if (!found) return [{ text: 'That is not an Impulse code. It starts with IMPC1 or impulse://.' }]
    return found.kind === 'connect' ? receiveConnect(found.card) : undefined
  })()
  for (const s of said ?? []) await say(s.text, s.card)
  return { status: said ? 200 : 400, body: said ? {} : { error: 'Paste a message from someone’s Impulse into the chat to open it.' } }
})
route('POST', /^\/connections\/([\w-]+)\/accept$/, async ({ params }) => {
  const p = await people.byId(params[0]!)
  if (p?.status === 'asking_me') {
    const q = await askYes({ kind: 'people_accept', text: `Connect with ${p.name}'s Impulse?`, yes: 'Connect', args: { id: p.id } })
    const { answer } = await import('../rules/gate')
    const r = await answer(q, 0)
    if (r.said) await say(r.said)
  }
  return { status: 200, body: {} }
})
route('POST', /^\/connections\/([\w-]+)\/(decline|remove)$/, async ({ params }) => {
  await people.remove(params[0]!)
  return { status: 200, body: {} }
})
