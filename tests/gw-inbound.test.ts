// Inbound handling, on the test database: who a message is from, what a stranger is told and how often,
// linking a chat with a one-time code, files kept within the ceiling, voice notes in words before the agent
// sees them, and the reactions Impulse puts on a message the moment it lands. Providers are stand-ins.
import { hasDb, wipe } from './helpers/testdb.ts'
import { blocked, standIn, storage, stored } from './helpers/offline.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, messages, users, type User } from '../src/db/repo.ts'
import { GLANCE_RULE, glance, handleInbound, keepAttachments, readGlance, type InboundDeps } from '../src/gateway/inbound.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { keepOldNotes } from '../src/gateway/keep.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { parseWhatsApp } from '../src/gateway/adapters/whatsapp.ts'
import { createLink } from '../src/agent/links.ts'
import type { Attachment, ChannelKind, Inbound, Outbound } from '../src/gateway/types.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const saved = { limits: process.env.IMPULSE_LIMITS, mb: process.env.IMPULSE_ATTACHMENT_MB, strangers: process.env.IMPULSE_STRANGER_REPLIES_PER_DAY }

/** A stand-in channel of each kind, that can also hand over media like the real adapters. */
type Fetching = FakeChannel & { media?: (ref: string) => Promise<{ data: Uint8Array; mime: string }>; typed?: string[]; typing?: (id: string) => Promise<void> }
let ch: Record<string, Fetching>
const deps = (extra: Partial<InboundDeps> = {}): InboundDeps => ({ channel: (k) => ch[k], ...extra })

before(() => {
  // The once-a-day rules are what is under test: they must be on.
  delete process.env.IMPULSE_LIMITS
})
beforeEach(async () => {
  ch = Object.fromEntries((['whatsapp', 'telegram', 'sms', 'imessage', 'email', 'app'] as ChannelKind[]).map((k) => [k, new FakeChannel(k)]))
  // Anything that reaches for the live channels gets these too, never a real provider.
  setChannels({ get: (k) => ch[k] })
  storage.refuse = 0
  stored.clear()
  delete process.env.IMPULSE_ATTACHMENT_MB
  delete process.env.IMPULSE_STRANGER_REPLIES_PER_DAY
  if (hasDb) await wipe()
})
after(async () => {
  for (const [k, v] of [['IMPULSE_LIMITS', saved.limits], ['IMPULSE_ATTACHMENT_MB', saved.mb], ['IMPULSE_STRANGER_REPLIES_PER_DAY', saved.strangers]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  setChannels(undefined)
  if (hasDb) await closeDb()
  assert.deepEqual(blocked, [], 'nothing tried to reach a real provider')
})

let n = 0
async function person(phone: string, status = 'active', channel: ChannelKind | undefined = 'whatsapp', extra: { bsuid?: string; agentAddr?: string } = {}): Promise<User> {
  const u = await users.create(phone, { country: 'US', timeZone: 'America/New_York', status, agentEmail: `in${++n}${Math.random().toString(36).slice(2, 6)}@mail.impulse.you` })
  if (channel) await identities.upsert(u.id, channel, phone, extra)
  return u
}
const text = (from: string, body: string, extra: Partial<Inbound> = {}): Inbound => ({ id: `m${++n}`, channel: 'whatsapp', from, threadId: from, at: new Date(), kind: 'text', text: body, ...extra }) as Inbound
const sentTo = (kind: string, thread: string) => ch[kind]!.transcript(thread)
const rowOf = async (providerId: string) => (await q<{ body: string; meta: Record<string, any>; kind: string; user_id: string }>(`SELECT body, meta, kind, user_id FROM messages WHERE provider_id = $1`, [providerId]))[0]
const until = async (f: () => Promise<boolean>, what: string) => {
  for (let i = 0; i < 100; i++) {
    if (await f()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.fail(`waited for ${what}`)
}

// ---- The same message twice ---------------------------------------------------------------------------------

test('a message delivered twice is handled once, whoever sent it and whatever it is', opts, async () => {
  const stranger = text('+15550007001', 'hello?')
  assert.equal((await handleInbound(stranger, deps())).action, 'stranger')
  assert.equal((await handleInbound(stranger, deps())).action, 'ignored')
  assert.equal(sentTo('whatsapp', '+15550007001').length, 1)

  const u = await person('+15550007002')
  const thumbs: Inbound = { id: 'r-twice', channel: 'whatsapp', from: '+15550007002', threadId: '+15550007002', at: new Date(), kind: 'reaction', emoji: '😂', target: 'wamid.OUT' }
  assert.equal((await handleInbound(thumbs, deps())).action, 'woke')
  assert.equal((await handleInbound(thumbs, deps())).action, 'ignored')
  assert.equal((await events.pending(u.id)).length, 1)

  const grouped: Array<string> = []
  const inGroup = text('+15550007002', 'who is in?', { id: 'g-twice', groupId: 'grp_1', channel: 'imessage', threadId: 'grp_1' })
  assert.equal((await handleInbound(inGroup, deps({ group: async (e) => void grouped.push(e.id) }))).action, 'group')
  assert.equal((await handleInbound(inGroup, deps({ group: async (e) => void grouped.push(e.id) }))).action, 'ignored')
  assert.deepEqual(grouped, ['g-twice'])

  // The same id on another channel is another message.
  await identities.upsert(u.id, 'telegram', '777001')
  assert.equal((await handleInbound(text('777001', 'hi', { id: 'r-twice', channel: 'telegram', threadId: '777001' }), deps())).action, 'woke')
})

// ---- Strangers ----------------------------------------------------------------------------------------------

test('a stranger is pointed to sign-up once a day however much they write, on each channel', opts, async () => {
  for (const body of ['hello?', 'is this Impulse?', 'helloooo']) assert.equal((await handleInbound(text('+15550007101', body), deps())).action, 'stranger')
  assert.equal(sentTo('whatsapp', '+15550007101').length, 1)
  assert.match(sentTo('whatsapp', '+15550007101')[0]!, /^Hi! I'm Impulse, a personal assistant you text\. To get started, sign up at https?:\/\/\S+\/start$/)
  // Someone else is told too, and the same number on SMS is told there.
  await handleInbound(text('+15550007102', 'hi'), deps())
  await handleInbound(text('+15550007101', 'hi', { channel: 'sms' }), deps())
  assert.equal(sentTo('whatsapp', '+15550007102').length, 1)
  assert.equal(sentTo('sms', '+15550007101').length, 1)
  // A username with no number shared is counted by their user id.
  for (const id of ['u1', 'u2']) await handleInbound(text('', 'hey', { id, bsuid: 'US.STRANGER', threadId: 'bsuid:US.STRANGER' }), deps())
  assert.equal(sentTo('whatsapp', 'bsuid:US.STRANGER').length, 1)
})

test('a stranger\'s reaction, voice note or location gets no reply; a channel that is not set up is not an error', opts, async () => {
  const from = '+15550007111'
  await handleInbound({ id: 's1', channel: 'whatsapp', from, threadId: from, at: new Date(), kind: 'reaction', emoji: '👍', target: 'x' }, deps())
  await handleInbound({ id: 's2', channel: 'whatsapp', from, threadId: from, at: new Date(), kind: 'voice_note', audio: { url: 'wa-media:1', mime: 'audio/ogg' } }, deps())
  await handleInbound({ id: 's3', channel: 'whatsapp', from, threadId: from, at: new Date(), kind: 'location', lat: 1, lon: 2 }, deps())
  assert.deepEqual(sentTo('whatsapp', from), [])
  assert.equal((await q(`SELECT 1 FROM messages`)).length, 0, 'nothing a stranger sends is stored')
  assert.equal((await handleInbound(text(from, 'hi', { channel: 'telegram' }), { channel: () => undefined })).action, 'stranger')
})

test('with a ceiling set on sign-up pointers for everyone, past it strangers get none', opts, async () => {
  process.env.IMPULSE_STRANGER_REPLIES_PER_DAY = '1'
  await handleInbound(text('+15550007121', 'hi'), deps())
  await handleInbound(text('+15550007122', 'hi'), deps())
  assert.deepEqual([sentTo('whatsapp', '+15550007121').length, sentTo('whatsapp', '+15550007122').length], [1, 0])
})

// ---- Linking a chat with a one-time code -----------------------------------------------------------------------

test('Telegram: "/start <code>" from the sign-up page links the chat once; the next message reaches the agent', opts, async () => {
  const u = await person('+15550007201', 'active', undefined)
  const { token } = await createLink(u.id, 'connect_telegram')
  const r = await handleInbound(text('9187581228', `/start ${token}`, { channel: 'telegram', threadId: '9187581228' }), deps())
  assert.deepEqual(r, { userId: u.id, action: 'linked' })
  assert.deepEqual(sentTo('telegram', '9187581228'), ["You're connected. Text me here any time."])
  assert.equal((await identities.find('telegram', '9187581228'))!.userId, u.id)
  assert.deepEqual((await events.pending(u.id)).map((e) => [e.kind, e.payload]), [['connection', { channel: 'telegram' }]])
  assert.ok((await users.byId(u.id))!.lastUserMsgAt, 'counts as having written')
  assert.equal((await q(`SELECT 1 FROM messages`)).length, 0, 'the code itself is not kept as a message')
  assert.equal((await handleInbound(text('9187581228', 'book dinner', { channel: 'telegram', threadId: '9187581228' }), deps())).action, 'woke')
  // The same code from another chat does nothing.
  assert.equal((await handleInbound(text('5550001', `/start ${token}`, { channel: 'telegram', threadId: '5550001' }), deps())).action, 'stranger')
})

test('a code for another purpose, for another channel, or past its time links nothing', opts, async () => {
  const u = await person('+15550007211', 'active', undefined)
  const forWhatsApp = (await createLink(u.id, 'connect_channel', { channel: 'whatsapp' })).token
  const signIn = (await createLink(u.id, 'login')).token
  const expired = (await createLink(u.id, 'connect_telegram', {}, { ttlMs: -1000 })).token
  for (const t of [forWhatsApp, signIn, expired, 'x'.repeat(32)]) {
    assert.equal((await handleInbound(text('9187000001', `/start ${t}`, { channel: 'telegram', threadId: '9187000001' }), deps())).action, 'stranger', t)
  }
  assert.equal(await identities.find('telegram', '9187000001'), undefined)
  // A Telegram code sent on WhatsApp is not a WhatsApp code.
  const tg = (await createLink(u.id, 'connect_telegram')).token
  assert.equal((await handleInbound(text('+15550007212', `Connect ${tg}`), deps())).action, 'stranger')
  // A code mid-sentence is not taken as one.
  const wa = (await createLink(u.id, 'connect_channel', { channel: 'whatsapp' })).token
  assert.equal((await handleInbound(text('+15550007213', `Connect ${wa} please`), deps())).action, 'stranger')
  assert.equal((await handleInbound(text('+15550007213', `connect me: ${wa}`), deps())).action, 'linked')
})

test('iMessage and a WhatsApp username link by code too, keeping the line they wrote to and their user id', opts, async () => {
  const u = await person('+15550007221', 'active', undefined)
  const im = (await createLink(u.id, 'connect_channel', { channel: 'imessage' })).token
  assert.equal((await handleInbound(text('+15550007222', `Connect ${im}`, { channel: 'imessage', threadId: 'chat_77' }), deps())).action, 'linked')
  const line = await identities.find('imessage', '+15550007222')
  assert.deepEqual([line!.userId, line!.agentAddr], [u.id, 'chat_77'])

  const wa = (await createLink(u.id, 'connect_channel', { channel: 'whatsapp' })).token
  assert.equal((await handleInbound(text('', `Connect ${wa}`, { bsuid: 'US.HIDDEN', threadId: 'bsuid:US.HIDDEN' }), deps())).action, 'linked')
  const hidden = await identities.find('whatsapp', undefined, 'US.HIDDEN')
  assert.deepEqual([hidden!.userId, hidden!.externalId], [u.id, 'bsuid:US.HIDDEN'])
  assert.equal((await handleInbound(text('', 'hi again', { bsuid: 'US.HIDDEN', threadId: 'bsuid:US.HIDDEN' }), deps())).userId, u.id)
})

// ---- Who it is ----------------------------------------------------------------------------------------------

test('a person\'s identity follows a WhatsApp number change, from Meta\'s own notice', opts, async () => {
  const u = await person('+16505551234', 'active', 'whatsapp', { bsuid: 'US.OLD' })
  const [notice] = parseWhatsApp({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'pn1' }, contacts: [{ wa_id: '16505551234', user_id: 'US.OLD' }], messages: [{ from: '16505551234', id: 'wamid.SYS', timestamp: '1749416383', type: 'system', system: { body: 'User A changed from 16505551234 to 16505559999', wa_id: '16505559999', type: 'user_changed_number', user_id: 'US.NEW', previous_user_id: 'US.OLD' } }] } }] }] })
  assert.deepEqual(await handleInbound(notice!, deps()), { action: 'ignored' })
  const now = await identities.find('whatsapp', '+16505559999')
  assert.deepEqual([now?.userId, now?.bsuid], [u.id, 'US.NEW'])
  assert.equal(await identities.find('whatsapp', '+16505551234'), undefined)
  assert.equal((await handleInbound(text('+16505559999', 'new phone, same me'), deps())).userId, u.id)
  assert.deepEqual(sentTo('whatsapp', '+16505559999'), [], 'not taken for a stranger')
})

test('a known number on a new channel is linked by itself; a known identity gains its user id and its current line', opts, async () => {
  const u = await person('+15550007301', 'active', undefined)
  assert.equal((await handleInbound(text('+15550007301', 'hi', { channel: 'sms' }), deps())).userId, u.id)
  assert.equal((await identities.find('sms', '+15550007301'))!.userId, u.id)
  // Telegram has no phone numbers: a chat id is never matched to an account's number.
  assert.equal((await handleInbound(text('15550007301', 'hi', { channel: 'telegram', threadId: '15550007301' }), deps())).action, 'stranger')

  await identities.upsert(u.id, 'whatsapp', '+15550007301')
  await handleInbound(text('+15550007301', 'hi', { bsuid: 'US.LATE' }), deps())
  assert.equal((await identities.find('whatsapp', '+15550007301'))!.bsuid, 'US.LATE')
  await identities.upsert(u.id, 'imessage', '+15550007301', { agentAddr: 'chat_old' })
  await handleInbound(text('+15550007301', 'hi', { channel: 'imessage', threadId: 'chat_new' }), deps())
  assert.equal((await identities.find('imessage', '+15550007301'))!.agentAddr, 'chat_new')
})

test('the sender\'s name fills an empty profile name but never replaces one', opts, async () => {
  const u = await person('+15550007311')
  await handleInbound(text('+15550007311', 'hi', { profileName: 'Sheena Nelson' }), deps())
  assert.equal((await users.byId(u.id))!.name, 'Sheena Nelson')
  assert.equal((await rowOf((await q<{ provider_id: string }>(`SELECT provider_id FROM messages`))[0]!.provider_id))!.meta.profileName, 'Sheena Nelson')
  await handleInbound(text('+15550007311', 'hi', { profileName: 'Sheena (work)' }), deps())
  assert.equal((await users.byId(u.id))!.name, 'Sheena Nelson')
})

// ---- Files ----------------------------------------------------------------------------------------------------

const bytes = (size: number) => new Uint8Array(size).fill(7)
const withMedia = (kind: string, f: (ref: string) => Promise<{ data: Uint8Array; mime: string }>) => {
  ch[kind]!.media = f
  return ch[kind]!
}

test('files are kept in the person\'s own folder up to the size ceiling; a larger one stays where it was', opts, async () => {
  process.env.IMPULSE_ATTACHMENT_MB = '1'
  const u = await person('+15550007401')
  const sizes: Record<string, number> = { 'wa-media:small': 500_000, 'wa-media:big': 1_500_000 }
  withMedia('whatsapp', async (ref) => ({ data: bytes(sizes[ref]!), mime: 'image/jpeg' }))
  const e = text('+15550007401', 'which one?', { attachments: [{ url: 'wa-media:small', mime: 'image/jpeg' }, { url: 'wa-media:big', mime: 'image/jpeg' }] })
  assert.equal((await handleInbound(e, deps())).action, 'woke')
  const files = (await rowOf(e.id))!.meta.attachments as Attachment[]
  assert.match(files[0]!.url, new RegExp(`^r2:inbound/${u.id}/[0-9a-f-]{36}\\.jpg$`))
  assert.deepEqual(files[1], { url: 'wa-media:big', mime: 'image/jpeg' }, 'too large to keep: the reference it came with')
  assert.deepEqual([...stored.keys()], [files[0]!.url.slice(3)])
  assert.equal(stored.get(files[0]!.url.slice(3))!.data.length, 500_000)
  assert.deepEqual(((await events.pending(u.id))[0]!.payload as { attachments: Attachment[] }).attachments, files, 'the agent is told the same places')
})

test('a file fetched by its link is refused unread when it says it is too large, and after reading when it does not say', opts, async () => {
  process.env.IMPULSE_ATTACHMENT_MB = '1'
  const u = await person('+15550007411')
  let read = 0
  const stop = standIn('cdn.linqapp.com', (req) => {
    if (req.url.endsWith('/declared')) return new Response(new ReadableStream({ pull: (c) => { read++; c.enqueue(bytes(1000)); c.close() } }, { highWaterMark: 0 }), { headers: { 'content-type': 'image/png', 'content-length': String(2 * 1024 * 1024) } })
    if (req.url.endsWith('/undeclared')) return new Response(new ReadableStream({ start: (c) => { c.enqueue(bytes(1_200_000)); c.close() } }), { headers: { 'content-type': 'image/png' } })
    return new Response(bytes(1000), { headers: { 'content-type': 'image/png; charset=binary' } })
  })
  try {
    const list = [{ url: 'https://cdn.linqapp.com/declared', mime: 'image/png' }, { url: 'https://cdn.linqapp.com/undeclared', mime: 'image/png' }, { url: 'https://cdn.linqapp.com/fine', mime: 'image/png' }]
    const kept = await keepAttachments(u.id, list, deps(), 'imessage')
    assert.equal(read, 0, 'its body was never read')
    assert.deepEqual(kept.slice(0, 2), list.slice(0, 2))
    assert.match(kept[2]!.url, /^r2:inbound\/.+\.png$/)
    assert.equal(kept[2]!.mime, 'image/png', 'the type without its parameters')
  } finally {
    stop()
  }
})

test('at most ten files of one message are kept; names give the extension when the type does not; an app upload is not copied', opts, async () => {
  const u = await person('+15550007421')
  withMedia('whatsapp', async (ref) => ({ data: bytes(10), mime: ref === 'wa-media:heic' ? 'image/heic' : ref === 'wa-media:raw' ? '' : 'image/jpeg' }))
  const many = Array.from({ length: 12 }, (_, i) => ({ url: `wa-media:${i}`, mime: 'image/jpeg' }))
  assert.equal((await keepAttachments(u.id, many, deps(), 'whatsapp')).length, 10)
  const [heic, raw] = await keepAttachments(u.id, [{ url: 'wa-media:heic', mime: 'image/heic', name: 'IMG_0001.HEIC' }, { url: 'wa-media:raw', mime: 'application/x-thing' }], deps(), 'whatsapp')
  // Kept under a lower-case extension of letters and digits only (storage/keys.ts extOf); the name stays as sent.
  assert.match(heic!.url, /\.heic$/)
  assert.equal(heic!.name, 'IMG_0001.HEIC')
  assert.match(raw!.url, /\.bin$/)
  assert.equal(raw!.mime, 'application/x-thing', 'the type it came with when the provider gives none')
  const before = stored.size
  const own = { url: `r2:inbound/${u.id}/a.png`, mime: 'image/png' }
  assert.deepEqual(await keepAttachments(u.id, [own], { channel: () => undefined }, 'app'), [own])
  assert.equal(stored.size, before)
})

test('when storage refuses, the message still arrives with the file where it was', opts, async () => {
  const u = await person('+15550007431')
  withMedia('whatsapp', async () => ({ data: bytes(10), mime: 'image/jpeg' }))
  storage.refuse = 403
  const e = text('+15550007431', '', { attachments: [{ url: 'wa-media:9', mime: 'image/jpeg' }] })
  assert.equal((await handleInbound(e, deps())).action, 'woke')
  assert.deepEqual((await rowOf(e.id))!.meta.attachments, [{ url: 'wa-media:9', mime: 'image/jpeg' }])
  assert.equal((await events.pending(u.id)).length, 1)
})

test('a file whose download is refused is not kept as if it were the file', opts, async () => {
  const u = await person('+15550007441')
  const stop = standIn('cdn.linqapp.com', () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403, headers: { 'content-type': 'application/xml' } }))
  try {
    const [kept] = await keepAttachments(u.id, [{ url: 'https://cdn.linqapp.com/expired.jpg', mime: 'image/jpeg' }], deps(), 'imessage')
    assert.equal(kept!.url, 'https://cdn.linqapp.com/expired.jpg', 'left as it came, not replaced by the error page')
  } finally {
    stop()
  }
})

// ---- Voice notes ------------------------------------------------------------------------------------------------

test('a voice note is put into words before the agent sees it, from the sound fetched once', opts, async () => {
  const u = await person('+15550007501')
  const heard: Array<[number, string]> = []
  withMedia('whatsapp', async () => ({ data: bytes(4000), mime: 'audio/ogg; codecs=opus' }))
  const note: Inbound = { id: 'vn-1', channel: 'whatsapp', from: '+15550007501', threadId: '+15550007501', at: new Date(), kind: 'voice_note', audio: { url: 'wa-media:vn1', mime: 'audio/ogg; codecs=opus' }, replyTo: 'wamid.Q' }
  assert.equal((await handleInbound(note, deps({ transcribe: async (data, mime) => (heard.push([data.length, mime]), 'order the usual from Blue Tokai') }))).action, 'woke')
  assert.deepEqual(heard, [[4000, 'audio/ogg; codecs=opus']])
  const [ev] = await events.pending(u.id)
  const p = ev!.payload as Record<string, any>
  assert.deepEqual([p.kind, p.text, p.transcript, p.replyTo], ['voice_note', '[voice note]', 'order the usual from Blue Tokai', 'wamid.Q'])
  assert.match(p.audio.url, new RegExp(`^r2:inbound/${u.id}/.+\\.ogg$`))
  assert.equal((await rowOf('vn-1'))!.body, '[voice note] order the usual from Blue Tokai')
})

test('a voice note from a channel without its own download is fetched by link and put into words', opts, async () => {
  const u = await person('+15550007511', 'active', 'imessage', { agentAddr: 'chat_vn' })
  const stop = standIn('cdn.linqapp.com', () => new Response(bytes(3000), { headers: { 'content-type': 'audio/x-caf' } }))
  try {
    const note: Inbound = { id: 'vn-lq', channel: 'imessage', from: '+15550007511', threadId: 'chat_vn', at: new Date(), kind: 'voice_note', audio: { url: 'https://cdn.linqapp.com/v.caf', mime: 'audio/x-caf' } }
    await handleInbound(note, deps({ transcribe: async (data, mime) => `heard ${data.length} bytes of ${mime}` }))
    assert.equal(((await events.pending(u.id))[0]!.payload as { transcript: string }).transcript, 'heard 3000 bytes of audio/x-caf')
  } finally {
    stop()
  }
})

test('a voice note whose download is refused is not put into words or kept', opts, async () => {
  const u = await person('+15550007521', 'active', 'imessage', { agentAddr: 'chat_vn2' })
  const stop = standIn('cdn.linqapp.com', () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403, headers: { 'content-type': 'application/xml' } }))
  const heard: string[] = []
  try {
    await handleInbound({ id: 'vn-403', channel: 'imessage', from: '+15550007521', threadId: 'chat_vn2', at: new Date(), kind: 'voice_note', audio: { url: 'https://cdn.linqapp.com/gone.caf', mime: 'audio/x-caf' } }, deps({ transcribe: async (_d, mime) => (heard.push(mime), 'gibberish') }))
    assert.deepEqual(heard, [], 'the speech model is not handed an error page')
    assert.equal(((await rowOf('vn-403'))!.meta.audio as Attachment).url, 'https://cdn.linqapp.com/gone.caf')
    assert.equal((await events.pending(u.id)).length, 1)
  } finally {
    stop()
  }
})

// ---- The reaction on arrival -------------------------------------------------------------------------------------

test('🎧 on a voice note and 👀 on a file go out at once for an active account, and are noted on the message', opts, async () => {
  const u = await person('+15550007601')
  withMedia('whatsapp', async () => ({ data: bytes(10), mime: 'audio/ogg' }))
  await handleInbound({ id: 'ack-vn', channel: 'whatsapp', from: '+15550007601', threadId: '+15550007601', at: new Date(), kind: 'voice_note', audio: { url: 'wa-media:1', mime: 'audio/ogg' } }, deps({ transcribe: async () => 'hi' }))
  await handleInbound(text('+15550007601', 'this one', { id: 'ack-file', attachments: [{ url: 'wa-media:2', mime: 'image/jpeg' }] }), deps())
  await handleInbound(text('+15550007601', 'plain words', { id: 'ack-none' }), deps())
  const reactions = ch.whatsapp!.sent.filter((s) => s.message.kind === 'reaction').map((s) => [s.threadId, s.message])
  assert.deepEqual(reactions, [['+15550007601', { kind: 'reaction', emoji: '🎧', target: 'ack-vn' }], ['+15550007601', { kind: 'reaction', emoji: '👀', target: 'ack-file' }]])
  assert.deepEqual([(await rowOf('ack-vn'))!.meta.ack, (await rowOf('ack-file'))!.meta.ack, (await rowOf('ack-none'))!.meta.ack], ['🎧', '👀', undefined])
  assert.deepEqual((await events.pending(u.id)).map((e) => (e.payload as { ack?: string }).ack), ['🎧', '👀', undefined])
})

test('an account that is not active gets no reaction, but its message is kept and passed on', opts, async () => {
  const u = await person('+15550007611', 'waitlist')
  withMedia('whatsapp', async () => ({ data: bytes(10), mime: 'audio/ogg' }))
  await handleInbound({ id: 'wl-vn', channel: 'whatsapp', from: '+15550007611', threadId: '+15550007611', at: new Date(), kind: 'voice_note', audio: { url: 'wa-media:1', mime: 'audio/ogg' } }, deps({ transcribe: async () => 'when do I get in?' }))
  await handleInbound(text('+15550007611', 'see', { id: 'wl-file', attachments: [{ url: 'wa-media:2', mime: 'image/jpeg' }] }), deps())
  assert.deepEqual(ch.whatsapp!.sent, [])
  assert.equal((await rowOf('wl-vn'))!.meta.ack, undefined)
  assert.equal((await events.pending(u.id)).length, 2)
})

test('a reaction the channel refuses is not noted, and the message still goes through', opts, async () => {
  const u = await person('+15550007621')
  const wa = withMedia('whatsapp', async () => ({ data: bytes(10), mime: 'image/jpeg' }))
  wa.send = async (_t: string, m: Outbound) => {
    if (m.kind === 'reaction') throw new Error('WhatsApp pn1/messages 400: (#131009) Parameter value is not valid')
    return { messageId: 'x' }
  }
  assert.equal((await handleInbound(text('+15550007621', 'look', { id: 'ack-fail', attachments: [{ url: 'wa-media:3', mime: 'image/jpeg' }] }), deps())).action, 'woke')
  assert.equal((await rowOf('ack-fail'))!.meta.ack, undefined)
  assert.equal(((await events.pending(u.id))[0]!.payload as { ack?: string }).ack, undefined)
})

test('the first glance puts its reaction on a text, falls back to the plain one where refused, and records "none" too', opts, async () => {
  const u = await person('+15550007631')
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'out', providerId: 'out-1', replyTo: null, kind: 'text', body: 'Want me to book it?', meta: {}, taskId: null })
  const looked: Array<[string, string | undefined]> = []
  const answers: Record<string, { reaction: string; plain: string }> = { 'order oat milk': { reaction: '🥛', plain: '👀' }, 'what time is it': { reaction: '', plain: '' }, 'yes go ahead': { reaction: '👍', plain: '👍' } }
  const glance: InboundDeps['glance'] = async (_u, said, before) => (looked.push([said, before]), answers[said]!)
  ch.whatsapp!.send = async (_t: string, m: Outbound) => {
    if (m.kind === 'reaction' && m.emoji === '🥛') throw new Error('emoji not allowed')
    ch.whatsapp!.sent.push({ threadId: _t, messageId: 'x', message: m })
    return { messageId: 'x' }
  }
  for (const [id, said] of [['gl-1', 'order oat milk'], ['gl-2', 'what time is it'], ['gl-3', 'yes go ahead']] as const) await handleInbound(text('+15550007631', said, { id }), deps({ glance }))
  await until(async () => (await rowOf('gl-3'))!.meta.ack === '👍' && (await rowOf('gl-1'))!.meta.ack === '👀' && (await rowOf('gl-2'))!.meta.glance === '', 'the glances to land')
  assert.deepEqual(looked[0], ['order oat milk', 'Want me to book it?'], 'it is shown what was last said')
  assert.deepEqual([(await rowOf('gl-1'))!.meta.glance, (await rowOf('gl-1'))!.meta.ack], ['🥛', '👀'])
  assert.equal((await rowOf('gl-2'))!.meta.ack, undefined)
  assert.deepEqual(ch.whatsapp!.sent.map((s) => s.message.kind === 'reaction' && [s.message.emoji, s.message.target]), [['👀', 'gl-1'], ['👍', 'gl-3']])
  // Not for someone waiting to get in, not for a file, not for an empty text.
  await person('+15550007632', 'waitlist')
  await handleInbound(text('+15550007632', 'hello'), deps({ glance }))
  ch.whatsapp!.media = async () => ({ data: bytes(10), mime: 'image/jpeg' })
  await handleInbound(text('+15550007631', 'this', { id: 'gl-file', attachments: [{ url: 'wa-media:gl', mime: 'image/jpeg' }] }), deps({ glance }))
  assert.equal(looked.length, 3)
})

test('the first glance asks the fast model with its rule, the end of what was last said and the start of their message', opts, async () => {
  const u = await person('+15550007641')
  const m = new ScriptedModel([], [{ reaction: '🛒', plain: '👀' }, { reaction: 'sure!', plain: '👍' }]).install()
  const was = process.env.IMPULSE_GLANCE
  process.env.IMPULSE_GLANCE = '1'
  try {
    const before = 'x'.repeat(500) + ' Anything for today?'
    const said = 'order oat milk ' + 'y'.repeat(700)
    assert.deepEqual(await glance(u, said, before), { reaction: '🛒', plain: '👀' })
    assert.deepEqual(await glance(u, 'ok', undefined), { reaction: '👍', plain: '👍' }, 'words for a reaction fall back to the plain one')
    const [first, second] = m.decisions.map((d) => JSON.stringify(d))
    assert.ok(first!.includes(JSON.stringify(GLANCE_RULE).slice(1, 200)), 'the rule is the system prompt')
    assert.ok(first!.includes(`The assistant last said: ${'x'.repeat(380)} Anything for today?`))
    assert.ok(!first!.includes('x'.repeat(381)), 'only the last 400 characters of what was said')
    assert.ok(first!.includes('y'.repeat(585)) && !first!.includes('y'.repeat(586)), 'only the first 600 characters of their message')
    assert.ok(second!.includes('The assistant last said: (nothing yet)'))
    m.done()
    process.env.IMPULSE_GLANCE = '0'
    assert.deepEqual(await glance(u, 'order milk', undefined), { reaction: '', plain: '' }, 'switched off: no model call')
  } finally {
    if (was === undefined) delete process.env.IMPULSE_GLANCE
    else process.env.IMPULSE_GLANCE = was
    uninstall()
  }
})

test('readGlance keeps one emoji, with a plain one behind it, and nothing else', () => {
  assert.deepEqual(readGlance({ reaction: '🛒', plain: '👀' }), { reaction: '🛒', plain: '👀' })
  assert.deepEqual(readGlance({ reaction: '🥥', plain: 'nonsense' }), { reaction: '🥥', plain: '👀' }, 'an unknown plain one becomes 👀')
  assert.deepEqual(readGlance({ reaction: '👍🏽', plain: '👍' }), { reaction: '👍🏽', plain: '👍' }, 'with a skin tone')
  assert.deepEqual(readGlance({ reaction: '🇮🇳', plain: '' }), { reaction: '🇮🇳', plain: '👀' }, 'a flag')
  assert.deepEqual(readGlance({ reaction: '👩‍💻', plain: '✅' }), { reaction: '👩‍💻', plain: '✅' }, 'joined pictographs')
  assert.deepEqual(readGlance({ reaction: '❤️', plain: '❤️' }), { reaction: '❤️', plain: '❤️' })
  assert.deepEqual(readGlance({ reaction: ' 🎉 ', plain: '🎉' }), { reaction: '🎉', plain: '🎉' })
  assert.deepEqual(readGlance({ reaction: 'ok', plain: '👍' }), { reaction: '👍', plain: '👍' }, 'words are not a reaction: the plain one is used')
  assert.deepEqual(readGlance({ reaction: '👍👍', plain: '' }), { reaction: '', plain: '' })
  assert.deepEqual(readGlance({ reaction: '', plain: '👀' }), { reaction: '', plain: '' }, 'no reaction means none at all')
  assert.deepEqual(readGlance({}), { reaction: '', plain: '' })
  assert.deepEqual(readGlance({ reaction: 42, plain: null }), { reaction: '', plain: '' })
})

// ---- Everything else that arrives ---------------------------------------------------------------------------------

test('a call goes to the voice bridge with the person if known, and a stranger calling is not texted', opts, async () => {
  const u = await person('+15550007701')
  const calls: Array<[string, string | undefined]> = []
  const call: InboundDeps['call'] = async (e, who) => void calls.push([e.callId, who?.id])
  const offer = (from: string, id: string): Inbound => ({ id: `call:${id}`, channel: 'whatsapp', from, threadId: from, at: new Date(), kind: 'call', callId: id, sdp: 'v=0' })
  assert.deepEqual(await handleInbound(offer('+15550007701', 'wacid.1'), deps({ call })), { userId: u.id, action: 'call' })
  assert.deepEqual(await handleInbound(offer('+15550007799', 'wacid.2'), deps({ call })), { action: 'call' })
  assert.deepEqual(calls, [['wacid.1', u.id], ['wacid.2', undefined]])
  assert.deepEqual(sentTo('whatsapp', '+15550007799'), [], 'a stranger calling is not texted the sign-up link')
})

test('a location is stored as a point and told to the agent; /new starts over; an empty text is nothing', opts, async () => {
  const u = await person('+15550007711')
  await handleInbound({ id: 'loc-1', channel: 'whatsapp', from: '+15550007711', threadId: '+15550007711', at: new Date(), kind: 'location', lat: 12.9716, lon: 77.5946, label: 'Home', address: 'MG Road' }, deps())
  const loc = await rowOf('loc-1')
  assert.deepEqual([loc!.kind, loc!.body, loc!.meta.lat, loc!.meta.lon, loc!.meta.label], ['location', '[location 12.9716,77.5946] Home, MG Road', 12.9716, 77.5946, 'Home'])
  const [ev] = await events.take(u.id)
  assert.deepEqual([(ev!.payload as any).lat, (ev!.payload as any).address], [12.9716, 'MG Road'])
  assert.deepEqual(await handleInbound(text('+15550007711', '/new'), deps()), { userId: u.id, action: 'reset' })
  assert.deepEqual((await events.take(u.id)).map((e) => e.kind), ['reset'])
  assert.deepEqual(await handleInbound(text('+15550007711', '   '), deps()), { userId: u.id, action: 'ignored' })
  assert.deepEqual(await events.pending(u.id), [])
})

test('an iPhone arrive or leave automation over iMessage reaches the place watches on its own, and wakes no one unless one fires (R9.7)', opts, async () => {
  const u = await person('+15550007731', 'active', 'imessage', { agentAddr: 'chat_loc' })
  const { placeTools } = await import('../src/place/places.ts')
  const tools = Object.fromEntries(placeTools(u).map((x) => [x.name, x]))
  await tools.watch_place!.run({ name: 'Office', lat: 18.5362, lon: 73.8939, radius_m: 150, on: 'arrive', instructions: 'remind me to call Raj' })
  await tools.watch_place!.run({ name: 'Home', lat: 18.6, lon: 73.75, radius_m: 150, on: 'leave', instructions: 'remind me to lock the door' })
  const typed: string[] = []
  ch.imessage!.typing = async (id: string) => void typed.push(id)
  const { parseLinq } = await import('../src/gateway/adapters/linq.ts')
  const sent = (id: string, words: string) => parseLinq({ event_type: 'message.received', event_id: `ev_${id}`, data: { id, direction: 'inbound', chat: { id: 'chat_loc', is_group: false }, sender_handle: { handle: '+15550007731' }, parts: [{ type: 'text', value: words }] } })[0]!
  // One message is enough: the phone says it has arrived, so nothing earlier is needed to tell it moved. The
  // iPhone's own circle is often wider than the watch's, so a reading 300 metres out is still that place.
  assert.equal((await handleInbound(sent('lq-arr', 'Arrived 18.5389,73.8939'), deps())).action, 'noted')
  const fired = await events.take(u.id)
  assert.deepEqual(fired.map((e) => [e.kind, (e.payload as { instructions?: string }).instructions]), [['timer', 'remind me to call Raj']])
  // Leaving the office, where only arriving is watched, wakes no one.
  await handleInbound(sent('lq-left-office', 'Left 18.5363,73.8940'), deps())
  assert.deepEqual(await events.take(u.id), [])
  // Leaving home fires though the last reading was far from home: the phone itself said it left. The next
  // arrival at the office fires again, as each day's would.
  await handleInbound(sent('lq-left-home', 'Left 18.6005,73.7505'), deps())
  await handleInbound(sent('lq-arr2', 'Arrived 18.5363,73.8940'), deps())
  assert.deepEqual((await events.take(u.id)).map((e) => (e.payload as { instructions?: string }).instructions), ['remind me to lock the door', 'remind me to call Raj'])
  assert.deepEqual(typed, [], 'nobody is typing a reply to a message the phone sent')
  // Each is kept, so "where did I park?" has its answer.
  assert.equal((await rowOf('lq-arr'))!.meta.label, 'Arrived')
  assert.match(String(await tools.location_history!.run({ limit: 2 })), /Left https:\/\/maps\.google\.com\/\?q=18\.6005,73\.7505/)
  // A place the person sends themselves still wakes their Impulse, as before.
  assert.equal((await handleInbound(sent('lq-pin', 'https://maps.apple.com/?ll=12.9716,77.5946'), deps())).action, 'woke')
})

test('the typing indicator goes on WhatsApp\'s message and on other channels\' chat', opts, async () => {
  await person('+15550007721')
  await person('+15550007722', 'active', 'imessage', { agentAddr: 'chat_t' })
  const typed: Array<[string, string]> = []
  for (const k of ['whatsapp', 'imessage']) ch[k]!.typing = async (id: string) => void typed.push([k, id])
  await handleInbound(text('+15550007721', 'hi', { id: 'wamid.TYPE' }), deps())
  await handleInbound(text('+15550007722', 'hi', { id: 'lq-type', channel: 'imessage', threadId: 'chat_t' }), deps())
  assert.deepEqual(typed, [['whatsapp', 'wamid.TYPE'], ['imessage', 'chat_t']])
})

// ---- Voice notes kept before the provider forgets them ------------------------------------------------------------

test('keeping old voice notes: one with no owner, no way to fetch, or nowhere to store is counted as gone and left as it was', opts, async () => {
  const u = await person('+15550007801')
  const add = (id: string, channel: string, url: string, userId: string | null = u.id) => messages.add({ userId, groupId: null, channel, direction: 'in', providerId: id, replyTo: null, kind: 'voice_note', body: '[voice note]', meta: { audio: { url, mime: 'audio/ogg' } }, taskId: null })
  await add('k-orphan', 'whatsapp', 'wa-media:orphan', null)
  await add('k-sms', 'sms', 'https://api.twilio.com/x')
  await add('k-wa', 'whatsapp', 'wa-media:ok')
  const wa = withMedia('whatsapp', async () => ({ data: bytes(20), mime: '' }))
  storage.refuse = 403
  assert.deepEqual(await keepOldNotes((k) => (k === 'whatsapp' ? wa : k === 'sms' ? ch.sms : undefined)), { found: 3, kept: 0, gone: 3 })
  assert.equal(((await rowOf('k-wa'))!.meta.audio as Attachment).url, 'wa-media:ok')
  storage.refuse = 0
  assert.deepEqual(await keepOldNotes((k) => (k === 'whatsapp' ? wa : undefined)), { found: 3, kept: 1, gone: 2 })
  const kept = (await rowOf('k-wa'))!.meta.audio as Attachment
  assert.deepEqual([kept.url.startsWith(`r2:inbound/${u.id}/`), kept.mime], [true, 'audio/ogg'], 'the type it was noted with when the provider gives none')
})
