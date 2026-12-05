// Long voice notes. Instinct's notes run long enough to be a 29-minute podcast; Impulse made one speech call per
// note, so a long one was cut short or failed. A long text is now read in parts, split between paragraphs or
// sentences within what the speech model takes, a few parts at a time for one person, and the parts are joined
// into one file in the format the channel takes. A note too big for the channel goes as several, in order. A part
// that fails is tried once more; if it fails again, what was made is sent with a short text saying the rest did
// not come through. Characters read count toward the person's daily allowance. No real speech model is reached:
// the stand-in returns audio built here, each packet or frame marked with where in the text it came from.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { identities, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { CAPABILITIES, type Capabilities, type ChannelKind, type Outbound } from '../src/gateway/types.ts'
import { fitsVoice } from '../src/gateway/deliver.ts'
import { WhatsAppChannel } from '../src/gateway/adapters/whatsapp.ts'
import { keyOfLink, mediaUrl } from '../src/storage/media.ts'
import { mainTools } from '../src/agent/tools.ts'
import { used } from '../src/safety/limits.ts'
import { noteTiming, partChars, sendVoiceNote, voiceIO } from '../src/voice/notes.ts'
import { oggCrc, opusSamples, readMp3, readOgg, writeOgg, type OggClip } from '../src/voice/audio.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const real = { ...voiceIO }
const ch: Partial<Record<ChannelKind, FakeChannel>> = {}
/** A stand-in channel of a kind, with its limits changed if asked. */
function channel(kind: ChannelKind, caps: Partial<Capabilities> = {}) {
  const c = new FakeChannel(kind)
  Object.defineProperty(c, 'capabilities', { value: { ...CAPABILITIES[kind], ...caps } })
  ch[kind] = c
  return c
}
/** Every file a note was stored as, by its key. */
const stored = new Map<string, Uint8Array>()
/** The words of every speech call, in the order they were made. */
let calls: string[] = []
let inFlight = 0
let most = 0
/** Words that fail every time they are spoken, and words that fail the first time only. */
let failAlways = ''
let failOnce = ''
/** Words the model cuts short, the first time only or every time. */
let shortOnce = ''
let shortAlways = ''
let TEXT = ''

const HEAD = (() => {
  const h = new Uint8Array(19)
  h.set(new TextEncoder().encode('OpusHead'))
  h[8] = 1
  h[9] = 1 // mono
  h.set([0x38, 0x01], 10) // pre-skip 312
  h.set([0xc0, 0x5d, 0, 0], 12) // 24 kHz input
  return h
})()
/**
 * Audio for some words, as long as speech at 14 characters a second (or `share` of that, for a part the model cut
 * short), each packet or frame marked with where in the text its words start. Packets and frames are small, so a
 * note of many minutes stays a few megabytes here.
 */
function audioFor(text: string, format: 'ogg' | 'mp3', share = 1): Uint8Array {
  const at = TEXT.indexOf(text)
  assert.ok(at >= 0, 'each part is a piece of the text, word for word')
  const seconds = (text.length / 14) * share
  if (format === 'mp3') {
    // MPEG 2 Layer III, 8 kbps, 24 kHz, mono: 24 bytes and 576 samples (24 ms) a frame.
    const n = Math.max(1, Math.ceil(seconds / 0.024))
    const out = new Uint8Array(n * 24)
    for (let i = 0; i < n; i++) {
      out.set([0xff, 0xf3, 0x14, 0xc4], i * 24)
      new DataView(out.buffer).setUint32(i * 24 + 4, at)
    }
    return out
  }
  // CELT, 20 ms, one frame a packet.
  const n = Math.max(1, Math.ceil(seconds / 0.02))
  const packets = Array.from({ length: n }, () => {
    const p = new Uint8Array(40)
    p[0] = 0xf8
    new DataView(p.buffer).setUint32(1, at)
    return p
  })
  return writeOgg([{ kind: 'ogg', head: HEAD, packets, trim: 0 }]).data
}

before(() => {
  process.env.IMPULSE_TYPING_DELAY = '0'
  setChannels({ get: (k) => ch[k as ChannelKind] })
})
beforeEach(async () => {
  process.env.IMPULSE_LIMITS = '0'
  for (const k of Object.keys(ch)) delete ch[k as ChannelKind]
  stored.clear()
  calls = []
  inFlight = most = 0
  failAlways = failOnce = shortOnce = shortAlways = ''
  noteTiming.retryMs = 0
  voiceIO.speak = async (text, { format }) => {
    calls.push(text)
    inFlight++
    most = Math.max(most, inFlight)
    try {
      await new Promise((r) => setTimeout(r, 3))
      if (failAlways && text.includes(failAlways)) throw new Error('speech 500: the model is busy')
      if (failOnce && text.includes(failOnce) && calls.filter((c) => c === text).length === 1) throw new Error('speech 500: once')
      const first = calls.filter((c) => c === text).length === 1
      return audioFor(text, format, (shortAlways && text.includes(shortAlways)) || (shortOnce && text.includes(shortOnce) && first) ? 0.2 : 1)
    } finally {
      inFlight--
    }
  }
  voiceIO.put = async (key, data) => void stored.set(key, typeof data === 'string' ? new TextEncoder().encode(data) : data)
  if (hasDb) await wipe()
})
afterEach(() => Object.assign(voiceIO, real))
after(async () => {
  setChannels(undefined)
  delete process.env.IMPULSE_VOICE_NOTE_CHARS_PER_PERSON_PER_DAY
  if (hasDb) await closeDb()
})

/** About 20,000 characters: numbered sentences, a paragraph every ten. */
function longText(chars = 20_000): string {
  let s = ''
  for (let i = 0; s.length < chars; i++) s += `Sentence ${i} tells a little more of the story of the day.${i % 10 === 9 ? '\n\n' : ' '}`
  return s.trim()
}
const words = (s: string) => s.split(/\s+/).filter(Boolean)

async function person(kind: ChannelKind, phone = '+447700900300'): Promise<User> {
  const u = await users.create(phone, { country: 'GB', timeZone: 'Europe/London', status: 'active', agentEmail: `${phone.slice(-6)}@mail.impulse.you` })
  await identities.upsert(u.id, kind, kind === 'telegram' ? '5550300' : phone)
  await users.touch(u.id, 'user')
  return (await users.byId(u.id))!
}
const notesSent = (kind: ChannelKind) => ch[kind]!.sent.map((s) => s.message).filter((m): m is Extract<Outbound, { kind: 'voice_note' }> => m.kind === 'voice_note')
const fileOf = (url: string) => stored.get(decodeURIComponent(new URL(url).pathname.replace(/^\/m\//, '')))!
/** Where in the text each packet or frame of a file came from. */
const marks = (file: Uint8Array, format: 'ogg' | 'mp3') =>
  format === 'ogg' ? readOgg(file).packets.map((p) => new DataView(p.buffer, p.byteOffset).getUint32(1)) : readMp3(file).frames.map((f) => new DataView(f.buffer, f.byteOffset).getUint32(4))
const inOrder = (xs: number[]) => xs.every((x, i) => i === 0 || x >= xs[i - 1]!)

test('a 20,000-character text is read in ordered parts at sentence breaks and joined into one note', opts, async () => {
  TEXT = longText()
  channel('imessage')
  const u = await person('imessage')
  const r = await sendVoiceNote(u, TEXT, { origin: 'reply' })
  assert.equal(r.sent, true)
  // Parts within the provider's limit, each ending at a sentence, nothing lost or reordered.
  assert.ok(calls.length > 5, `${calls.length} parts`)
  for (const c of calls) {
    assert.ok(c.length <= partChars(CAPABILITIES.imessage), `${c.length} characters`)
    assert.match(c, /\.$/, 'a part ends at the end of a sentence')
  }
  assert.deepEqual(words([...calls].sort((a, b) => TEXT.indexOf(a) - TEXT.indexOf(b)).join(' ')), words(TEXT))
  // One note: an MP3, since Linq's voice memo takes MP3 and not OGG, with every part in order.
  const notes = notesSent('imessage')
  assert.equal(notes.length, 1)
  assert.equal(notes[0]!.audio.mime, 'audio/mpeg')
  const file = fileOf(notes[0]!.audio.url)
  const at = marks(file, 'mp3')
  assert.ok(inOrder(at))
  assert.equal(new Set(at).size, calls.length, 'every part is in it')
  assert.equal(notes[0]!.audio.seconds, Math.round((at.length * 576) / 24_000), 'its length is known')
  assert.ok(notes[0]!.audio.seconds! > 20 * 60, 'over twenty minutes')
  assert.deepEqual(words(notes[0]!.transcript), words(TEXT))
  assert.equal(r.notes, 1)
})

test('a note too big for the channel goes as several, each within its limit, in order', opts, async () => {
  TEXT = longText()
  // A channel that shows a voice note only up to 1 MB (Telegram's limit for one it fetches from a link).
  const max = 1024 * 1024
  channel('telegram', { maxVoiceBytes: max })
  const u = await person('telegram')
  const r = await sendVoiceNote(u, TEXT, { origin: 'reply' })
  assert.equal(r.sent, true)
  const notes = notesSent('telegram')
  assert.ok(notes.length > 1, `${notes.length} notes`)
  let all: number[] = []
  for (const n of notes) {
    assert.equal(n.audio.mime, 'audio/ogg')
    const file = fileOf(n.audio.url)
    assert.ok(file.length <= max, `${file.length} bytes`)
    checkOgg(file)
    all = all.concat(marks(file, 'ogg'))
  }
  assert.ok(inOrder(all), 'the notes follow one another')
  assert.equal(new Set(all).size, calls.length)
  assert.deepEqual(words(notes.map((n) => n.transcript).join(' ')), words(TEXT), 'each note carries its own words')
  // A part too long for the limit on its own is cut, rather than sent over it.
  for (const k of Object.keys(ch)) delete ch[k as ChannelKind]
  channel('telegram', { maxVoiceBytes: 30_000 })
  TEXT = longText(3_000)
  await sendVoiceNote(u, TEXT, { origin: 'reply' })
  const small = notesSent('telegram')
  assert.ok(small.length > 2)
  for (const n of small) assert.ok(fileOf(n.audio.url).length <= 30_000)
  assert.ok(inOrder(small.flatMap((n) => marks(fileOf(n.audio.url), 'ogg'))))
})

test('a failed part is tried once more; if it fails again, what was made goes out with a short text saying the rest failed', opts, async () => {
  TEXT = longText(8_000)
  channel('whatsapp')
  const u = await person('whatsapp')
  failAlways = 'Sentence 60 '
  const r = await sendVoiceNote(u, TEXT, { origin: 'reply' })
  const bad = calls.filter((c) => c.includes(failAlways))
  assert.equal(bad.length, 2, 'tried twice')
  const sent = ch.whatsapp!.sent.map((s) => s.message)
  const notes = sent.filter((m) => m.kind === 'voice_note')
  assert.equal(notes.length, 1)
  const at = marks(fileOf((notes[0] as Extract<Outbound, { kind: 'voice_note' }>).audio.url), 'ogg')
  assert.ok(Math.max(...at) < TEXT.indexOf(bad[0]!), 'only what comes before the failed part, so the note does not skip')
  const last = sent.at(-1)!
  assert.equal(last.kind, 'text')
  const said = (last as { text: string }).text
  assert.match(said, /rest of (that|this) voice note/i)
  assert.doesNotMatch(said, /[:;—]/)
  assert.ok(said.length < 120, 'short')
  assert.equal(r.failed, true)
  // Failing once is not failing: the second try is used and nothing is said.
  ch.whatsapp!.sent.length = 0
  calls = []
  failAlways = ''
  failOnce = 'Sentence 60 '
  await sendVoiceNote(u, TEXT, { origin: 'reply' })
  assert.deepEqual(ch.whatsapp!.sent.map((s) => s.message.kind), ['voice_note'])
  // Nothing made at all: nothing is sent, and the agent is told so it can write instead.
  ch.whatsapp!.sent.length = 0
  failOnce = ''
  failAlways = 'Sentence'
  const none = String(await mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' }).find((t) => t.name === 'send_voice_note')!.run({ text: 'Sentence one. Sentence two.' }))
  assert.match(none, /not sent/i)
  assert.equal(ch.whatsapp!.sent.length, 0)
})

test('a part the model cut short, with too little sound for its words, counts as failed', opts, async () => {
  TEXT = longText(8_000)
  channel('whatsapp')
  const u = await person('whatsapp')
  shortOnce = 'Sentence 60 '
  await sendVoiceNote(u, TEXT, { origin: 'reply' })
  assert.equal(calls.filter((c) => c.includes(shortOnce)).length, 2, 'read again')
  assert.deepEqual(ch.whatsapp!.sent.map((s) => s.message.kind), ['voice_note'], 'and the whole note went')
  const all = marks(fileOf((notesSent('whatsapp')[0]!).audio.url), 'ogg')
  assert.equal(new Set(all).size, new Set(calls).size)
  ch.whatsapp!.sent.length = 0
  calls = []
  shortOnce = ''
  shortAlways = 'Sentence 60 '
  const r = await sendVoiceNote(u, TEXT, { origin: 'reply' })
  assert.equal(r.failed, true, 'cut short twice is a failed part')
  assert.equal(ch.whatsapp!.sent.at(-1)!.message.kind, 'text')
})

test('a note that stops part way is reported as sent in part, so it is not sent again whole', opts, async () => {
  TEXT = longText()
  const tg = channel('telegram', { maxVoiceBytes: 1024 * 1024 })
  const send = tg.send.bind(tg)
  tg.send = async (thread, m) => {
    if (m.kind === 'voice_note' && tg.sent.some((s) => s.message.kind === 'voice_note')) throw new Error('Telegram 400: chat not found')
    return send(thread, m)
  }
  const u = await person('telegram')
  const said = String(await mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'telegram' }).find((t) => t.name === 'send_voice_note')!.run({ text: TEXT }))
  assert.match(said, /^Sent 1 of \d+ voice notes/)
  assert.match(said, /Do not send the note again/)
  assert.equal(notesSent('telegram').length, 1)
})

test('a voice note WhatsApp refuses goes on to iMessage in a form iMessage takes: its words, since its sound is OGG', opts, async () => {
  TEXT = longText(1_200)
  const wa = channel('whatsapp')
  wa.send = async (_thread, m) => {
    if (m.kind === 'voice_note') throw new Error('WhatsApp 123/messages 400: (#131042) Business eligibility payment issue')
    return { messageId: 'wamid.x' }
  }
  channel('imessage')
  const u = await person('whatsapp')
  await identities.upsert(u.id, 'imessage', '+447700900300')
  const r = await sendVoiceNote(u, TEXT, { origin: 'reply', channel: 'whatsapp' })
  assert.equal(calls.length > 0, true, 'the note was made for WhatsApp, as OGG')
  assert.equal(r.sent, true)
  assert.deepEqual([r.channel, r.refused?.channel], ['imessage', 'whatsapp'])
  const got = ch.imessage!.sent.map((s) => s.message).filter((m) => m.kind !== 'contact_card')
  assert.ok(got.every((m) => m.kind === 'text'), 'no OGG file reaches iMessage, which plays MP3 only')
  assert.deepEqual(words(got.map((m) => (m.kind === 'text' ? m.text : '')).join(' ')), words(TEXT), 'every word of it arrives')
})

test('a voice note fits a channel only in the format it plays and within its size', () => {
  const ogg = { url: 'https://app.impulse.you/m/voice/a.ogg?s=1', mime: 'audio/ogg', size: 2_000_000 }
  const mp3 = { ...ogg, mime: 'audio/mpeg' }
  assert.equal(fitsVoice(ogg, CAPABILITIES.whatsapp), true)
  assert.equal(fitsVoice(ogg, CAPABILITIES.telegram), true)
  assert.equal(fitsVoice(ogg, CAPABILITIES.imessage), false, 'Linq takes MP3, not OGG')
  assert.equal(fitsVoice(ogg, CAPABILITIES.app), false, 'the app plays MP3')
  assert.equal(fitsVoice(mp3, CAPABILITIES.imessage), true)
  assert.equal(fitsVoice(mp3, CAPABILITIES.whatsapp), false, 'WhatsApp plays only OGG/Opus as a voice message')
  assert.equal(fitsVoice({ ...mp3, size: 11 * 2 ** 20 }, CAPABILITIES.imessage), false, 'too big for a voice memo')
  assert.equal(fitsVoice(ogg, CAPABILITIES.sms), true, 'SMS takes its words already (fit)')
  assert.equal(fitsVoice({ ...ogg, mime: 'audio/webm' }, CAPABILITIES.imessage), true, 'a sound Impulse did not make is left as it is')
})

test('the parts of one person\'s notes are read a few at a time, even two notes at once', opts, async () => {
  TEXT = longText()
  channel('imessage')
  const u = await person('imessage')
  await Promise.all([sendVoiceNote(u, TEXT, { origin: 'reply' }), sendVoiceNote(u, TEXT, { origin: 'reply' })])
  assert.ok(most > 1, 'more than one at a time')
  assert.ok(most <= 3, `at most three at once, saw ${most}`)
})

test('the characters read count toward a daily allowance, and a note past it is refused before any is read', opts, async () => {
  delete process.env.IMPULSE_LIMITS
  process.env.IMPULSE_VOICE_NOTE_CHARS_PER_PERSON_PER_DAY = '30000'
  TEXT = longText()
  channel('imessage')
  const u = await person('imessage')
  assert.equal((await sendVoiceNote(u, TEXT, { origin: 'reply' })).sent, true)
  const counted = await used(`voice:chars:${u.id}`)
  assert.equal(counted, calls.reduce((n, c) => n + c.length, 0), 'what was read is counted')
  assert.ok(counted > 19_000)
  calls = []
  const tool = mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'send_voice_note')!
  const no = String(await tool.run({ text: TEXT }))
  assert.match(no, /not sent/i)
  assert.match(no, new RegExp((30_000 - counted).toLocaleString('en-US')), 'it says how much is left')
  assert.equal(calls.length, 0, 'nothing was read')
  assert.equal(await used(`voice:chars:${u.id}`), counted, 'and nothing was counted')
  TEXT = longText(5_000)
  assert.equal((await sendVoiceNote(u, TEXT, { origin: 'reply' })).sent, true, 'a shorter one still fits')
})

test('a channel that cannot play a voice note gets the words, and nothing is read aloud', opts, async () => {
  TEXT = 'Your table is booked for eight.'
  channel('sms')
  const u = await person('sms', '+15550300300')
  await sendVoiceNote(u, TEXT, { origin: 'reply' })
  assert.equal(calls.length, 0)
  assert.deepEqual(ch.sms!.sent.map((s) => s.message), [{ kind: 'text', text: TEXT }])
})

test('each channel gets the format it plays: WhatsApp a voice message of OGG/Opus, Telegram OGG, iMessage and the app MP3', async () => {
  assert.deepEqual([CAPABILITIES.whatsapp.voiceFormat, CAPABILITIES.telegram.voiceFormat, CAPABILITIES.imessage.voiceFormat, CAPABILITIES.app.voiceFormat], ['ogg', 'ogg', 'mp3', 'mp3'])
  // Each provider's documented limit: WhatsApp's for audio, Telegram's for an uploaded voice note, Linq's for a voice memo by link.
  assert.deepEqual([CAPABILITIES.whatsapp.maxVoiceBytes, CAPABILITIES.telegram.maxVoiceBytes, CAPABILITIES.imessage.maxVoiceBytes, CAPABILITIES.app.maxVoiceBytes], [16 * 2 ** 20, 50 * 2 ** 20, 10 * 2 ** 20, undefined])
  // WhatsApp shows an OGG/Opus file as a voice message only when it is sent as one.
  const bodies: Array<Record<string, unknown>> = []
  const wa = new WhatsAppChannel({ token: 't', phoneNumberId: 'pn1', fetch: (async (_url: string, init: RequestInit) => (bodies.push(JSON.parse(String(init.body))), new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] })))) as typeof fetch })
  await wa.send('+447700900300', { kind: 'voice_note', audio: { url: 'https://app.impulse.you/m/voice/a.ogg?s=1', mime: 'audio/ogg' }, transcript: 'hi' })
  assert.deepEqual(bodies[0]!.audio, { link: 'https://app.impulse.you/m/voice/a.ogg?s=1', voice: true })
})

test('a file sent by upload is read from storage when the link is one of ours, signed, and from nowhere else', () => {
  const link = mediaUrl('voice/u1/a.ogg')
  assert.equal(keyOfLink(link), 'voice/u1/a.ogg')
  assert.equal(keyOfLink(link.replace(/s=[^&]+/, 's=forged')), undefined, 'a wrong signature')
  assert.equal(keyOfLink(link.replace(/^https?:\/\/[^/]+/, 'https://elsewhere.example')), undefined, 'another address')
  assert.equal(keyOfLink('not a link'), undefined)
})

test('Ogg pages are written as the format says: checksum, numbering, first and last marks, positions', () => {
  // The real header page of a note the speech model made: its checksum is Ogg's, not zlib's.
  const page = Buffer.from('4f67675300020000000000000000f9d99a5a00000000479bbb9e01134f7075734865616401013801c05d0000000000', 'hex')
  const zeroed = Uint8Array.from(page)
  zeroed.fill(0, 22, 26)
  assert.equal(oggCrc(zeroed), page.readUInt32LE(22))
  // How long a packet is, from its first byte: SILK, hybrid and CELT sizes, one, two or many frames.
  assert.deepEqual([0x00, 0x08, 0x18, 0x60, 0x68, 0x80, 0xf8, 0xf9, 0xfa].map((t) => opusSamples(Uint8Array.of(t, 3))), [480, 960, 2880, 480, 960, 120, 960, 1920, 1920])
  assert.equal(opusSamples(Uint8Array.of(0xfb, 0x05)), 4800, 'code 3: the frame count is in the second byte')
  const clip = (n: number, trim = 0): OggClip => ({ kind: 'ogg', head: HEAD, packets: Array.from({ length: n }, () => Uint8Array.of(0xf8, 1, 2, 3)), trim })
  const { data, seconds } = writeOgg([clip(120, 100), clip(80, 200)])
  checkOgg(data)
  assert.equal(seconds, (200 * 960 - 200) / 48_000, 'only the last part\'s end trim is kept')
  const back = readOgg(data)
  assert.equal(back.packets.length, 200)
  assert.equal(back.trim, 200)
})

/** Checks an Ogg file page by page: every checksum, page numbers from 0, the first page marked first and only the last marked last, positions that never go back, one serial number. */
function checkOgg(file: Uint8Array) {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength)
  let at = 0
  let seq = 0
  let granule = 0
  let serial: number | undefined
  const flags: number[] = []
  while (at < file.length) {
    assert.equal(new TextDecoder().decode(file.subarray(at, at + 4)), 'OggS')
    const segs = file[at + 26]!
    const size = 27 + segs + file.subarray(at + 27, at + 27 + segs).reduce((n, l) => n + l, 0)
    const pg = Uint8Array.from(file.subarray(at, at + size))
    const crc = v.getUint32(at + 22, true)
    pg.fill(0, 22, 26)
    assert.equal(oggCrc(pg), crc, `page ${seq} checksum`)
    assert.equal(v.getUint32(at + 18, true), seq++, 'page numbers run on')
    serial ??= v.getUint32(at + 14, true)
    assert.equal(v.getUint32(at + 14, true), serial, 'one stream')
    const g = Number(v.getBigInt64(at + 6, true))
    assert.ok(g >= granule, 'positions never go back')
    granule = g
    flags.push(file[at + 5]!)
    at += size
  }
  assert.equal(flags[0], 2, 'the first page begins the stream')
  assert.equal(flags.at(-1), 4, 'the last page ends it')
  assert.ok(flags.slice(1, -1).every((f) => f === 0))
}
