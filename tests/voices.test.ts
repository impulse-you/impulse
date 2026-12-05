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
import { identities, messages, tasks, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { mainTools } from '../src/agent/tools.ts'
import { buildContext } from '../src/agent/context.ts'
import { postProgress, taskInput } from '../src/agent/task.ts'
import { persona } from '../src/voice/persona.ts'
import { personaFor, voiceChoice, voiceLine, voices } from '../src/voice/voices.ts'
import { engine } from '../src/voice/tts.ts'
import { google, googleIO, languageFor } from '../src/voice/tts-google.ts'
import { voiceIO, voiceSample } from '../src/voice/notes.ts'
import { writeOgg } from '../src/voice/audio.ts'
import { handle } from '../src/server.ts'
import { hashToken, newToken } from '../src/web/tokens.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const real = { ...voiceIO }
/** Every call the speech model would have had: the words, the style, the voice and the format. */
const spoken: Array<{ text: string; style?: string | undefined; voice: string; format: string; language?: string | null | undefined }> = []
/** Storage, in memory. */
const stored = new Map<string, Uint8Array>()
let server: Server
/** A short sound in the format asked for: one Opus packet in an Ogg file, or one MP3 frame. */
function sound(format: 'ogg' | 'mp3'): Uint8Array {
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
  voiceIO.speak = async (text, { style, voice, format, language }) => {
    spoken.push({ text, style, voice, format, language })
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

test('the voices offered are Google\'s thirty, each a man\'s or a woman\'s, with Google\'s word for how it sounds', () => {
  assert.equal(engine().name, 'google')
  const ids = voices().map((v) => v.id)
  assert.equal(ids.length, 30)
  assert.deepEqual(ids.slice(0, 5), ['zephyr', 'puck', 'charon', 'kore', 'fenrir'])
  for (const v of voices()) {
    assert.ok(v.gender === 'male' || v.gender === 'female', v.id)
    assert.ok(v.sound.length > 2, v.id)
    plainCopy(v.sound)
  }
  assert.equal(voices().filter((v) => v.gender === 'female').length, 14)
  // The default is the voice calls are taken in, so a note sounds like the Impulse people speak to.
  assert.equal(engine().defaultVoice(), 'charon')
})

test('OpenAI\'s engine can still be chosen until it shuts down, and a voice of the other engine falls back to the default', () => {
  process.env.IMPULSE_TTS = 'openai'
  try {
    assert.equal(engine().name, 'openai')
    assert.equal(voices().length, 13)
    assert.deepEqual(voiceChoice({ proactive: { voice: { id: 'charon' } } }), {}, 'a Gemini voice is not offered here')
  } finally {
    delete process.env.IMPULSE_TTS
  }
  assert.deepEqual(voiceChoice({ proactive: { voice: { id: 'onyx', accent: 'Irish' } } }), { accent: 'Irish' }, 'and an OpenAI voice is not offered by Google')
})

test('Google is asked for the model, the voice, the language the words are in, the style and the format', async () => {
  const sent: Array<{ url: string; body: any }> = []
  const real = { ...googleIO }
  let refuse = ''
  googleIO.token = async () => 'tok'
  googleIO.fetch = async (url, init) => {
    const body = JSON.parse(String(init.body))
    sent.push({ url, body })
    if (refuse && body.voice.languageCode === refuse) return Response.json({ error: { code: 400, message: `Unsupported language ${refuse}` } }, { status: 400 })
    return Response.json({ audioContent: Buffer.from('OggS-sound').toString('base64') })
  }
  try {
    const got = await google.speak('आज बैंक जाना है।', { voice: 'charon', style: 'Hindi, warm', language: 'hi', country: 'IN', format: 'ogg' })
    assert.equal(Buffer.from(got).toString(), 'OggS-sound')
    assert.equal(sent[0]!.url, 'https://texttospeech.googleapis.com/v1/text:synthesize')
    assert.deepEqual(sent[0]!.body.voice, { languageCode: 'hi-IN', name: 'Charon', modelName: 'gemini-2.5-flash-tts' })
    assert.deepEqual(sent[0]!.body.audioConfig, { audioEncoding: 'OGG_OPUS' })
    assert.equal(sent[0]!.body.input.text, 'आज बैंक जाना है।')
    assert.match(sent[0]!.body.input.prompt, /Hindi, warm$/)
    await google.speak('Hello.', { voice: 'kore', format: 'mp3' })
    assert.deepEqual([sent[1]!.body.voice.languageCode, sent[1]!.body.audioConfig.audioEncoding], ['en-US', 'MP3'])
    // A language Google does not read: asked again as English rather than nothing sent.
    refuse = 'sw-KE'
    await google.speak('Habari yako.', { voice: 'puck', language: 'sw', country: 'KE', format: 'ogg' })
    assert.deepEqual(sent.slice(2).map((x) => x.body.voice.languageCode), ['sw-KE', 'en-US'])
    googleIO.fetch = async () => Response.json({ error: { code: 403, message: 'permission denied' } }, { status: 403 })
    await assert.rejects(google.speak('Hello.', { voice: 'kore', format: 'ogg' }), /speech 403: permission denied/)
  } finally {
    Object.assign(googleIO, real)
  }
  // The language, from the words and what is known of the person.
  assert.equal(languageFor('Namaste, kal milte hain.', 'hi', 'IN'), 'en-IN', 'Hindi in Latin letters is read as Indian English')
  assert.equal(languageFor('See you at eight.', null, 'GB'), 'en-US')
  assert.equal(languageFor('See you at eight.', 'en', 'IN'), 'en-IN')
  assert.equal(languageFor('Hasta luego.', 'es', 'MX'), 'es-MX')
  assert.equal(languageFor('Bis später.', 'de', null), 'de-DE')
  // A part is never more than the 4,000 bytes Google takes.
  assert.ok(Buffer.byteLength('अ'.repeat(google.partChars('अ'))) <= 4000)
})

test('a chosen voice is used for every voice note sent to that person', opts, async () => {
  const u = await person()
  const other = await person('+447700900124')
  const tool = toolsFor(u)
  // "Use a deeper voice and send me that again": the choice and the note in one turn, on the same tools.
  const saved = String(await tool('set_voice').run({ voice: 'algenib' }))
  assert.match(saved, /algenib/i)
  await tool('send_voice_note').run({ text: 'Your table is booked for eight.' })
  assert.deepEqual(spoken.map((s) => s.voice), ['algenib'])
  // Kept: a later turn, with the person read afresh, uses it too.
  await toolsFor((await users.byId(u.id))!)('send_voice_note').run({ text: 'The car comes at four.' })
  assert.deepEqual(spoken.map((s) => s.voice), ['algenib', 'algenib'])
  assert.equal(voiceChoice((await users.byId(u.id))!).voice, 'algenib')
  // Someone who chose nothing hears the default.
  await toolsFor(other)('send_voice_note').run({ text: 'Your parcel is here.' })
  assert.equal(spoken[2]!.voice, engine().defaultVoice())
  assert.equal(wa.sent.filter((s) => s.message.kind === 'voice_note').length, 3, 'each note was sent')
})

test('an unknown voice is refused kindly, with the voices there are, and nothing changes', opts, async () => {
  const u = await person()
  const tool = toolsFor(u)
  await tool('set_voice').run({ voice: 'puck' })
  const no = String(await tool('set_voice').run({ voice: 'Morgan Freeman' }))
  assert.match(no, /no voice called/i)
  for (const v of voices()) assert.match(no, new RegExp(`\\b${v.id}\\b`, 'i'), `it names ${v.id}`)
  assert.equal(voiceChoice((await users.byId(u.id))!).voice, 'puck', 'the earlier choice stands')
  const badAccent = String(await tool('set_voice').run({ voice: 'kore', accent: 'Martian' }))
  assert.match(badAccent, /no accent called/i)
  assert.equal(voiceChoice((await users.byId(u.id))!).voice, 'puck')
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
  await tool('set_voice').run({ voice: 'kore', accent: 'british' })
  await tool('send_voice_note').run({ text: 'Hello again.' })
  assert.equal(spoken[1]!.voice, 'kore')
  assert.match(spoken[1]!.style ?? '', /a British accent/)
  assert.doesNotMatch(spoken[1]!.style ?? '', /North Indian/)
  // A style asked for one note still wins for that note.
  await tool('send_voice_note').run({ text: 'Namaste.', style: 'Hindi, warm' })
  assert.equal(spoken[2]!.style, 'Hindi, warm')
  // "Back to my usual accent" clears it, and keeps the voice.
  await tool('set_voice').run({ accent: '' })
  await tool('send_voice_note').run({ text: 'Back again.' })
  assert.deepEqual([spoken[3]!.voice, /North Indian/.test(spoken[3]!.style ?? '')], ['kore', true])
})

test('the voice and how much they want to hear unasked are kept apart in the same preferences', opts, async () => {
  const u = await person()
  const tool = toolsFor(u)
  await tool('set_voice').run({ voice: 'sulafat', accent: 'Irish' })
  await tool('set_pace').run({ pace: 'less', turn_off: ['ideas'] })
  let now = (await users.byId(u.id))!
  assert.deepEqual(voiceChoice(now), { voice: 'sulafat', accent: 'Irish' }, 'setting the pace kept the voice')
  assert.deepEqual(now.proactive, { pace: 'less', off: ['ideas'], voice: { id: 'sulafat', accent: 'Irish' } })
  await tool('set_voice').run({ voice: 'puck' })
  await tool('set_pace').run({ pace: 'normal', turn_on: ['ideas'] })
  now = (await users.byId(u.id))!
  assert.deepEqual(now.proactive, { voice: { id: 'puck', accent: 'Irish' } }, 'the default pace is stored as nothing, the voice stays')
  await tool('set_voice').run({ voice: 'default', accent: '' })
  assert.equal((await users.byId(u.id))!.proactive, null, 'back to the default voice and pace: nothing is stored')
})

test('a person\'s Impulse is of the gender of the voice they chose, else the one everyone has', () => {
  assert.equal(personaFor({ proactive: { voice: { id: 'kore' } } }), 'female')
  assert.equal(personaFor({ proactive: { voice: { id: 'puck', accent: 'Irish' } } }), 'male')
  assert.equal(personaFor({ proactive: null }), persona())
  assert.equal(personaFor({ proactive: { voice: { id: 'no-such-voice' } } }), persona(), 'a voice no longer offered is not a choice')
})

test('Impulse is a woman to someone who picked a woman\'s voice, and a man to someone who picked a man\'s: in chat, in tasks and in voice notes', opts, async () => {
  const saved = { gender: process.env.IMPULSE_VOICE_GENDER, engine: process.env.IMPULSE_VOICE_ENGINE, gemini: process.env.IMPULSE_GEMINI_VOICE }
  // The call voice is a man's (production's Charon), and it is even settled as a man's by hand: a person's own pick still wins.
  process.env.IMPULSE_VOICE_ENGINE = 'gemini'
  process.env.IMPULSE_GEMINI_VOICE = 'Charon'
  process.env.IMPULSE_VOICE_GENDER = 'male'
  const MAN = /## Yourself\nOn calls and in voice notes your voice is a man's\. Wherever a language marks the speaker's own gender, speak of yourself as a man: in Hindi "main bhej dunga"/
  const WOMAN = /## Yourself\nOn calls and in voice notes your voice is a woman's\. Wherever a language marks the speaker's own gender, speak of yourself as a woman: in Hindi "main bhej dungi"/
  try {
    const u = await person()
    // Without a choice: Impulse as it is for everyone.
    assert.equal(persona(), 'male')
    assert.match(await buildContext(u, []), MAN)
    // They pick Kore, a woman's voice. The tool's answer already says so, so the line confirming it is worded as a woman.
    assert.match(String(await toolsFor(u)('set_voice').run({ voice: 'kore' })), /speak of yourself as a woman/)
    const her = (await users.byId(u.id))!
    const ctx = await buildContext(her, [])
    assert.match(ctx, WOMAN)
    assert.doesNotMatch(ctx, /speak of yourself as a man/)
    // Her voice notes are read in Kore and worded as the rest is: nothing to switch for a note.
    assert.match(voiceLine(her), /kore \(a woman's voice/)
    assert.doesNotMatch(voiceLine(her), /speak of yourself as a/)
    // A task that writes to her does so as a woman too: its own briefing, and the progress lines it sends.
    const t = await tasks.create(u.id, 'Find a table', null, 'whatsapp', 'Find a table for two.', false)
    assert.match(await taskInput(her, t), /speak of yourself as a woman: in Hindi "main bhej dungi"/)
    await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'wamid.g1', replyTo: null, kind: 'text', body: 'find me a table', meta: {}, taskId: null })
    await tasks.note(t.id, 'Opened the booking site')
    let system = ''
    const phrase = (async (o: { system: string }) => ((system = o.system), { line: 'Booking site open.' })) as never
    const T0 = Date.now()
    assert.equal(await postProgress(t, her, { startedAt: T0 - 100_000, count: 0, lastAt: -1e9, lastNote: '' }, T0, phrase), true)
    assert.match(system, /speak of yourself as a woman: in Hindi "main bhej dungi"/)
    // Back to a man's voice, and Impulse is a man to her again from the next message on.
    await toolsFor(her)('set_voice').run({ voice: 'puck' })
    assert.match(await buildContext((await users.byId(u.id))!, []), MAN)
    await toolsFor(her)('set_voice').run({ voice: 'default' })
    assert.match(await buildContext((await users.byId(u.id))!, []), MAN)
  } finally {
    for (const [k, v] of [['IMPULSE_VOICE_GENDER', saved.gender], ['IMPULSE_VOICE_ENGINE', saved.engine], ['IMPULSE_GEMINI_VOICE', saved.gemini]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})

test('without a choice, a voice note whose voice was set by hand to the other gender is still worded to match it', opts, async () => {
  const saved = process.env.IMPULSE_VOICE_GENDER
  process.env.IMPULSE_VOICE_GENDER = 'female'
  try {
    // Notes for everyone are read in Charon, a man's voice, while Impulse is a woman: the note is worded as a man.
    assert.match(voiceLine(await person()), /charon.*the default.*speak of yourself as a man, to match that voice/i)
  } finally {
    if (saved === undefined) delete process.env.IMPULSE_VOICE_GENDER
    else process.env.IMPULSE_VOICE_GENDER = saved
  }
})

test('a sample of each voice is made once and kept, not made again on every view', async () => {
  const [a, b] = await Promise.all([voiceSample('algenib', 'British'), voiceSample('algenib', 'British')])
  assert.equal(a, b)
  assert.equal(await voiceSample('algenib', 'British'), a)
  assert.equal(spoken.length, 1, 'one call to the speech model for that voice and accent')
  assert.equal(stored.size, 1)
  assert.match(a, /algenib/)
  assert.deepEqual([spoken[0]!.voice, spoken[0]!.format], ['algenib', 'mp3'])
  plainCopy(spoken[0]!.text)
  await voiceSample('algenib')
  assert.equal(spoken.length, 2, 'another accent is another sample')
  await assert.rejects(voiceSample('morgan'), /no voice called/i, 'only listed voices are ever made')
  await assert.rejects(voiceSample('algenib', 'Martian'), /no accent called/i)
})

test('Settings lists the voices with the person\'s choice, saves a pick, and gives a sample to play', opts, async () => {
  const u = await person()
  const cookie = await signIn(u)
  assert.equal((await fetch(`${base}/api/voices`)).status, 401, 'signed in only')
  const list = (await (await fetch(`${base}/api/voices`, { headers: { cookie } })).json()) as { voices: Array<{ id: string; gender: string; sound: string }>; chosen: string; default: string; accent: string | null; accents: string[]; localAccent: string | null }
  assert.equal(list.voices.length, 30)
  assert.deepEqual([list.chosen, list.default, list.accent, list.localAccent], ['charon', 'charon', null, 'British'])
  assert.ok(list.accents.includes('Australian'))
  const r = await fetch(`${base}/api/voices`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ voice: 'leda', accent: 'Australian' }) })
  assert.equal(r.status, 200)
  assert.deepEqual(voiceChoice((await users.byId(u.id))!), { voice: 'leda', accent: 'Australian' })
  // A redirect to the stored file, so the page can play it from an audio element within the tap.
  const s = await fetch(`${base}/api/voices/leda/sample`, { headers: { cookie }, redirect: 'manual' })
  assert.equal(s.status, 302)
  assert.match(s.headers.get('location') ?? '', /\/m\/voice-samples\/.+\/leda\/australian\.mp3\?s=/)
  assert.equal((await fetch(`${base}/api/voices/morgan/sample`, { headers: { cookie } })).status, 400)
})

async function signIn(u: User): Promise<string> {
  const token = newToken()
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,now() + interval '1 day')`, [hashToken(token), u.id])
  return `imp_s=${token}`
}
