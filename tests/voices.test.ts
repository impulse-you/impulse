// A voice per person. Instinct lets each person pick the voice its notes are read in, and for many of its users
// voice is the main way they use it. Impulse's voice notes are read by OpenAI's speech model, which has thirteen
// voices; a person picks one by asking in chat ("use a deeper voice", "a female British voice") or in Settings,
// where each voice has a short sample. The choice is kept with their other preferences and used for every voice
// note sent to them. No real speech model or storage is reached: both are stand-ins.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { mainTools } from '../src/agent/tools.ts'
import { noteVoice } from '../src/voice/persona.ts'
import { VOICES, voiceChoice, voiceLine } from '../src/voice/voices.ts'
import { voiceIO, voiceSample } from '../src/voice/notes.ts'
import { writeOgg } from '../src/voice/audio.ts'
import { handle } from '../src/server.ts'
import { hashToken, newToken } from '../src/web/tokens.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const real = { ...voiceIO }
/** Every call the speech model would have had: the words, the style, the voice and the format. */
const spoken: Array<{ text: string; style?: string | undefined; voice: string; format: string }> = []
/** Storage, in memory. */
const stored = new Map<string, Uint8Array>()
let server: Server
/** A short sound in the format asked for: one Opus packet in an Ogg file, or one MP3 frame. */
function sound(format: 'opus' | 'mp3'): Uint8Array {
  if (format === 'mp3') return Object.assign(new Uint8Array(384), { 0: 0xff, 1: 0xf3, 2: 0xc4, 3: 0xc4 })
  const head = Object.assign(new Uint8Array(19), { 8: 1, 9: 1, 10: 0x38, 11: 1 })
  head.set(new TextEncoder().encode('OpusHead'))
  return writeOgg([{ kind: 'ogg', head, packets: [Uint8Array.of(0xf8, 0, 0)], trim: 0 }]).data
}
let base = ''

before(async () => {
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  process.env.IMPULSE_TYPING_DELAY = '0'
  process.env.IMPULSE_LIMITS = '0'
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  spoken.length = 0
  stored.clear()
  wa.sent.length = 0
  voiceIO.speak = async (text, style, voice = 'alloy', format = 'opus') => {
    spoken.push({ text, style, voice, format })
    return sound(format)
  }
  voiceIO.put = async (key, data) => void stored.set(key, typeof data === 'string' ? new TextEncoder().encode(data) : data)
  voiceIO.has = async (key) => stored.has(key)
  if (hasDb) await wipe()
})
afterEach(() => Object.assign(voiceIO, real))
after(async () => {
  setChannels(undefined)
  server.close()
  if (hasDb) await closeDb()
})

const PHONE = '+447700900123'
async function person(phone = PHONE, country = 'GB'): Promise<User> {
  const u = await users.create(phone, { country, timeZone: 'Europe/London', status: 'active', agentEmail: `${phone.slice(-6)}@mail.impulse.you` })
  await identities.upsert(u.id, 'whatsapp', phone)
  await users.touch(u.id, 'user')
  return (await users.byId(u.id))!
}
const toolsFor = (u: User) => {
  const all = mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' })
  return (name: string) => all.find((t) => t.name === name)!
}
/** Nothing shown to a person has a colon, a semicolon or an em dash (the owner's rule for Impulse's copy). */
const plainCopy = (s: string) => assert.doesNotMatch(s, /[:;—]/, s)

test('the voices offered are the speech model\'s thirteen, each known as a man\'s or a woman\'s', () => {
  assert.deepEqual(VOICES.map((v) => v.id), ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'])
  for (const v of VOICES) {
    assert.ok(v.gender === 'male' || v.gender === 'female', v.id)
    assert.ok(v.sound.length > 3, v.id)
    plainCopy(v.sound)
  }
  assert.ok(VOICES.some((v) => v.id === noteVoice()), 'the voice notes are read in today is one of them, and stays the default')
})

test('a chosen voice is used for every voice note sent to that person', opts, async () => {
  const u = await person()
  const other = await person('+447700900124')
  const tool = toolsFor(u)
  // "Use a deeper voice and send me that again": the choice and the note in one turn, on the same tools.
  const saved = String(await tool('set_voice').run({ voice: 'onyx' }))
  assert.match(saved, /onyx/i)
  await tool('send_voice_note').run({ text: 'Your table is booked for eight.' })
  assert.deepEqual(spoken.map((s) => s.voice), ['onyx'])
  // Kept: a later turn, with the person read afresh, uses it too.
  await toolsFor((await users.byId(u.id))!)('send_voice_note').run({ text: 'The car comes at four.' })
  assert.deepEqual(spoken.map((s) => s.voice), ['onyx', 'onyx'])
  assert.equal(voiceChoice((await users.byId(u.id))!).voice, 'onyx')
  // Someone who chose nothing hears the default.
  await toolsFor(other)('send_voice_note').run({ text: 'Your parcel is here.' })
  assert.equal(spoken[2]!.voice, noteVoice())
  assert.equal(wa.sent.filter((s) => s.message.kind === 'voice_note').length, 3, 'each note was sent')
})

test('an unknown voice is refused kindly, with the voices there are, and nothing changes', opts, async () => {
  const u = await person()
  const tool = toolsFor(u)
  await tool('set_voice').run({ voice: 'cedar' })
  const no = String(await tool('set_voice').run({ voice: 'Morgan Freeman' }))
  assert.match(no, /no voice called/i)
  for (const v of VOICES) assert.match(no, new RegExp(`\\b${v.id}\\b`, 'i'), `it names ${v.id}`)
  assert.equal(voiceChoice((await users.byId(u.id))!).voice, 'cedar', 'the earlier choice stands')
  const badAccent = String(await tool('set_voice').run({ voice: 'coral', accent: 'Martian' }))
  assert.match(badAccent, /no accent called/i)
  assert.equal(voiceChoice((await users.byId(u.id))!).voice, 'cedar')
  // Settings is refused the same way, in words fit to show.
  const cookie = await signIn(u)
  const r = await fetch(`${base}/api/voices`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ voice: 'morgan' }) })
  assert.equal(r.status, 400)
  const { error } = (await r.json()) as { error: string }
  assert.match(error, /no voice called/i)
  plainCopy(error)
})

test('"a female British voice" is a woman\'s voice and a British accent, used in place of the local one', opts, async () => {
  // Someone in India hears North Indian English by default.
  const u = await person('+919800000501', 'IN')
  const tool = toolsFor(u)
  await tool('send_voice_note').run({ text: 'Hello.' })
  assert.match(spoken[0]!.style ?? '', /North Indian/)
  await tool('set_voice').run({ voice: 'coral', accent: 'british' })
  await tool('send_voice_note').run({ text: 'Hello again.' })
  assert.equal(spoken[1]!.voice, 'coral')
  assert.match(spoken[1]!.style ?? '', /a British accent/)
  assert.doesNotMatch(spoken[1]!.style ?? '', /North Indian/)
  // A style asked for one note still wins for that note.
  await tool('send_voice_note').run({ text: 'Namaste.', style: 'Hindi, warm' })
  assert.equal(spoken[2]!.style, 'Hindi, warm')
  // "Back to my usual accent" clears it, and keeps the voice.
  await tool('set_voice').run({ accent: '' })
  await tool('send_voice_note').run({ text: 'Back again.' })
  assert.deepEqual([spoken[3]!.voice, /North Indian/.test(spoken[3]!.style ?? '')], ['coral', true])
})

test('the voice and how much they want to hear unasked are kept apart in the same preferences', opts, async () => {
  const u = await person()
  const tool = toolsFor(u)
  await tool('set_voice').run({ voice: 'sage', accent: 'Irish' })
  await tool('set_pace').run({ pace: 'less', turn_off: ['ideas'] })
  let now = (await users.byId(u.id))!
  assert.deepEqual(voiceChoice(now), { voice: 'sage', accent: 'Irish' }, 'setting the pace kept the voice')
  assert.deepEqual(now.proactive, { pace: 'less', off: ['ideas'], voice: { id: 'sage', accent: 'Irish' } })
  await tool('set_voice').run({ voice: 'verse' })
  await tool('set_pace').run({ pace: 'normal', turn_on: ['ideas'] })
  now = (await users.byId(u.id))!
  assert.deepEqual(now.proactive, { voice: { id: 'verse', accent: 'Irish' } }, 'the default pace is stored as nothing, the voice stays')
  await tool('set_voice').run({ voice: 'default', accent: '' })
  assert.equal((await users.byId(u.id))!.proactive, null, 'back to the default voice and pace: nothing is stored')
})

test('a voice of the other gender is spoken of in that gender: the words match the voice', opts, async () => {
  const saved = process.env.IMPULSE_VOICE_GENDER
  process.env.IMPULSE_VOICE_GENDER = 'male'
  try {
    const u = await person()
    assert.match(voiceLine(u), /\bash\b|default/i)
    await toolsFor(u)('set_voice').run({ voice: 'shimmer' })
    const line = voiceLine((await users.byId(u.id))!)
    assert.match(line, /shimmer/)
    assert.match(line, /speak of yourself as a woman/)
    await toolsFor(u)('set_voice').run({ voice: 'onyx' })
    assert.doesNotMatch(voiceLine((await users.byId(u.id))!), /speak of yourself as a/)
  } finally {
    if (saved === undefined) delete process.env.IMPULSE_VOICE_GENDER
    else process.env.IMPULSE_VOICE_GENDER = saved
  }
})

test('a sample of each voice is made once and kept, not made again on every view', async () => {
  const [a, b] = await Promise.all([voiceSample('onyx', 'British'), voiceSample('onyx', 'British')])
  assert.equal(a, b)
  assert.equal(await voiceSample('onyx', 'British'), a)
  assert.equal(spoken.length, 1, 'one call to the speech model for that voice and accent')
  assert.equal(stored.size, 1)
  assert.match(a, /onyx/)
  assert.deepEqual([spoken[0]!.voice, spoken[0]!.format], ['onyx', 'mp3'])
  plainCopy(spoken[0]!.text)
  await voiceSample('onyx')
  assert.equal(spoken.length, 2, 'another accent is another sample')
  await assert.rejects(voiceSample('morgan'), /no voice called/i, 'only listed voices are ever made')
  await assert.rejects(voiceSample('onyx', 'Martian'), /no accent called/i)
})

test('Settings lists the voices with the person\'s choice, saves a pick, and gives a sample to play', opts, async () => {
  const u = await person()
  const cookie = await signIn(u)
  assert.equal((await fetch(`${base}/api/voices`)).status, 401, 'signed in only')
  const list = (await (await fetch(`${base}/api/voices`, { headers: { cookie } })).json()) as { voices: Array<{ id: string; gender: string; sound: string }>; chosen: string; default: string; accent: string | null; accents: string[]; localAccent: string | null }
  assert.equal(list.voices.length, 13)
  assert.deepEqual([list.chosen, list.default, list.accent, list.localAccent], [noteVoice(), noteVoice(), null, 'British'])
  assert.ok(list.accents.includes('Australian'))
  const r = await fetch(`${base}/api/voices`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ voice: 'marin', accent: 'Australian' }) })
  assert.equal(r.status, 200)
  assert.deepEqual(voiceChoice((await users.byId(u.id))!), { voice: 'marin', accent: 'Australian' })
  // A redirect to the stored file, so the page can play it from an audio element within the tap.
  const s = await fetch(`${base}/api/voices/marin/sample`, { headers: { cookie }, redirect: 'manual' })
  assert.equal(s.status, 302)
  assert.match(s.headers.get('location') ?? '', /\/m\/voice-samples\/.+\/marin\/australian\.mp3\?s=/)
  assert.equal((await fetch(`${base}/api/voices/morgan/sample`, { headers: { cookie } })).status, 400)
})

async function signIn(u: User): Promise<string> {
  const token = newToken()
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,now() + interval '1 day')`, [hashToken(token), u.id])
  return `imp_s=${token}`
}
