// Chat in the Impulse app (issue #172): the app as a channel, the whole conversation, notifications, files,
// reactions, groups, link cards and calls, through the server as the screen uses it.
import { hasDb, wipe } from './helpers/testdb.ts'
import './helpers/no-numbers.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { handle } from '../src/server.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { sent } from '../src/db/changes.ts'
import { identities, users } from '../src/db/repo.ts'
import { hashToken } from '../src/web/tokens.ts'
import { config } from '../src/config.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { AppChannel } from '../src/gateway/adapters/app.ts'
import { route, sendToUser } from '../src/agent/outbox.ts'
import { knownService, setSender } from '../src/web/push.ts'
import { checkAddress, privateAddress, readTags, setResolver } from '../src/web/preview.ts'
import { ulawToPcm } from '../src/voice/gemini.ts'
import { claimCall } from '../src/voice/calls.ts'
import { decode, encode, fromUlaw, toUlaw } from '../web/src/lib/call.ts'
import { bigEmoji, blocksOf, callLabel, linkify, merge, placeAll, styled, typedLink, type ChatItem } from '../web/src/lib/chat.ts'
import { nextAfter, setOrder } from '../web/src/lib/voice-player.ts'
import { shapeOf } from '../web/src/lib/real-shape.ts'
import { canChat } from '../web/src/lib/install.ts'
import { ARM, follow } from '../web/src/lib/swipe.ts'
import { atEdge, axisOf, rubber } from '../web/src/lib/gesture.ts'
import { fit } from '../web/src/lib/image.ts'
import { mapApps, metres, tilesFor, worldPoint } from '../web/src/lib/map.ts'
import { MAX_ZOOM, clampPan, fromThumb, loose, settle, zoomAbout } from '../web/src/lib/viewer.ts'
import { BARS, level, toBars } from '../web/src/lib/waveform.ts'
import { ceilings } from '../src/safety/limits.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let server: Server
let base = ''
const pushed: Array<{ endpoint: string; body: Record<string, unknown> }> = []
let pushStatus = 201

before(async () => {
  process.env.IMPULSE_LIMITS = '0'
  config.push.publicKey = 'BOrLKyMiYRrc6mCDbP3RHI1tMkpAWQbdqA6QVc8fh1Np6ZKpoSoXFgHHLFd6uXXEP0DGwzPp9ld4c4hnhUZ5H7A'
  config.push.privateKey = 'test-private-key'
  setSender(async (sub, payload) => (pushed.push({ endpoint: sub.endpoint, body: JSON.parse(payload) }), pushStatus))
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
let wa: FakeChannel
beforeEach(async () => {
  pushed.length = 0
  pushStatus = 201
  wa = new FakeChannel('whatsapp')
  const app = new AppChannel()
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'app' ? app : undefined) })
  if (hasDb) await wipe()
})
after(async () => {
  server.close()
  if (hasDb) await closeDb()
})

async function person(phone = '+12025550811', name = 'Sam Rao') {
  const u = await users.create(phone, { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: `p${Math.random().toString(36).slice(2, 8)}@mail.impulse.you` })
  await q(`UPDATE users SET name = $2, email = $3 WHERE id = $1`, [u.id, name, `${phone.slice(-4)}@example.com`])
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  return { u, cookie: `imp_s=${token}`, token }
}
const api = async (path: string, cookie: string | undefined, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), ...(body === undefined || body instanceof Uint8Array ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: (body instanceof Uint8Array ? body : JSON.stringify(body)) as BodyInit }) })
  return { status: r.status, etag: r.headers.get('etag'), data: (await r.json().catch(() => ({}))) as Record<string, any> }
}
const uuid = () => crypto.randomUUID()
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000)
async function row(o: { userId: string | null; channel: string; direction: 'in' | 'out'; kind?: string; body?: string; providerId?: string; meta?: Record<string, unknown>; minutesAgo: number; groupId?: string | null; replyTo?: string }) {
  const [r] = await q<{ id: string }>(`INSERT INTO messages (id, user_id, group_id, channel, direction, provider_id, kind, body, meta, reply_to, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`, [uuid(), o.userId, o.groupId ?? null, o.channel, o.direction, o.providerId ?? null, o.kind ?? 'text', o.body ?? '', JSON.stringify(o.meta ?? {}), o.replyTo ?? null, at(o.minutesAgo)])
  return r!.id
}

// ---- Writing in the app ----------------------------------------------------------------------------------

test('a message written in the app reaches Impulse once, however often it is sent, and shows in the chat', opts, async () => {
  const { u, cookie } = await person()
  const id = uuid()
  const first = await api('/api/chat/send', cookie, { id, text: 'Book a table for two' })
  assert.equal(first.status, 200)
  const again = await api('/api/chat/send', cookie, { id, text: 'Book a table for two' })
  assert.equal(again.status, 200)
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM messages WHERE user_id = $1 AND direction = 'in'`, [u.id])
  assert.equal(n, 1, 'a retry with the same id is stored once')
  const [{ e }] = await q<{ e: number }>(`SELECT count(*)::int AS e FROM events WHERE user_id = $1 AND kind = 'message'`, [u.id])
  assert.equal(e, 1)
  const chat = await api('/api/chat', cookie)
  assert.equal(chat.status, 200)
  const mine = chat.data.items.find((i: ChatItem) => i.text === 'Book a table for two')
  assert.equal(mine.from, 'me')
  assert.equal(mine.channel, 'app')
  assert.equal(mine.cid, id, 'the device can match its own copy')
  assert.equal(chat.data.busy, true, 'Impulse has it to work on')
  // Asking again with nothing new costs a 304. The tag holds two things this test does not write: the count of the
  // chat's changes, which is written just after each change and never with it (db/changes.ts), and the minute, so
  // an answer is made in full once a minute. Under a full run the second ask was once answered in full (200). So the
  // tag is taken once every change so far is counted, and both asks are made well inside one minute.
  await sent()
  const seconds = new Date().getSeconds()
  if (seconds >= 55) await new Promise((r) => setTimeout(r, (61 - seconds) * 1000))
  const settled = await api('/api/chat', cookie)
  assert.equal(settled.status, 200)
  const r = await fetch(base + '/api/chat', { headers: { cookie, 'if-none-match': settled.etag! } })
  assert.equal(r.status, 304)
  // Opening the chat made the app a channel of theirs, hidden from the list of addresses.
  assert.ok(await identities.find('app', u.id))
  const me = await api('/api/me', cookie)
  assert.ok(!me.data.channels.some((c: { channel: string }) => c.channel === 'app'))
})

test('the chat is for the signed-in person only', opts, async () => {
  assert.equal((await api('/api/chat', undefined)).status, 401)
  assert.equal((await api('/api/chat/send', undefined, { id: uuid(), text: 'hi' })).status, 401)
  const { cookie } = await person()
  assert.equal((await api('/api/chat/send', cookie, { id: 'not-a-uuid', text: 'hi' })).status, 400)
  assert.equal((await api('/api/chat/send', cookie, { id: uuid(), text: '   ' })).status, 400)
})

// ---- The whole conversation ------------------------------------------------------------------------------

test('the chat holds the whole conversation, from every app, in time order, and nothing of anyone else', opts, async () => {
  const { u, cookie } = await person()
  const other = await person('+12025550899', 'Ann Lee')
  await row({ userId: u.id, channel: 'whatsapp', direction: 'in', body: 'Hi from WhatsApp', providerId: 'wamid.1', minutesAgo: 60, meta: { ack: '👀' } })
  await row({ userId: u.id, channel: 'whatsapp', direction: 'out', body: 'Hello! See https://example.com/menu', providerId: 'wamid.2', minutesAgo: 59 })
  await row({ userId: u.id, channel: 'imessage', direction: 'in', body: 'from my iPhone', minutesAgo: 50 })
  await row({ userId: u.id, channel: 'sms', direction: 'in', body: 'by text', minutesAgo: 49 })
  await row({ userId: u.id, channel: 'email', direction: 'in', kind: 'email', body: 'From Sam <sam@example.com>: Flight\nMy flight is at 9.', minutesAgo: 40 })
  await row({ userId: u.id, channel: 'whatsapp', direction: 'in', kind: 'reaction', body: '👍', providerId: 'wamid.3', minutesAgo: 39, meta: { target: 'wamid.2' } })
  await row({ userId: u.id, channel: 'whatsapp', direction: 'in', kind: 'reaction', body: '❤️', providerId: 'wamid.4', minutesAgo: 38 })
  await row({ userId: u.id, channel: 'whatsapp', direction: 'in', kind: 'voice_note', body: '[voice note] call me later', minutesAgo: 30, meta: { audio: { url: 'r2:inbound/x/y.ogg', mime: 'audio/ogg' } } })
  await row({ userId: u.id, channel: 'whatsapp', direction: 'in', kind: 'location', body: '[location 1,2]', minutesAgo: 29, meta: { lat: 12.9, lon: 77.6 } })
  await row({ userId: u.id, channel: 'whatsapp', direction: 'in', body: 'yes that one', providerId: 'wamid.5', replyTo: 'wamid.2', minutesAgo: 28 })
  await row({ userId: u.id, channel: 'imessage', direction: 'out', kind: 'contact_card', minutesAgo: 27 })
  await row({ userId: other.u.id, channel: 'whatsapp', direction: 'in', body: "Ann's secret", minutesAgo: 20 })
  const [g] = await q<{ id: string }>(`INSERT INTO groups (id, channel, external_id) VALUES ($1, 'imessage', 'grp1') RETURNING id`, [uuid()])
  await row({ userId: u.id, groupId: g!.id, channel: 'imessage', direction: 'in', body: 'in a group', minutesAgo: 15 })
  await q(`INSERT INTO calls (id, user_id, medium, direction, peer, purpose, status, summary, started_at, ended_at) VALUES ($5, $1, 'pstn', 'in', $2, '{"verified":true}', 'ended', 'Them: hi\nImpulse: hello', $3, $4)`, [u.id, u.phone, at(10), at(7), uuid()])
  await q(`INSERT INTO calls (id, user_id, medium, direction, peer, purpose, status, started_at) VALUES ($3, $1, 'pstn', 'out', 'a shop', '{"purpose":"book"}', 'ended', $2)`, [u.id, at(9), uuid()])
  const { data } = await api('/api/chat', cookie)
  const items = data.items as ChatItem[]
  const texts = items.map((i) => i.text)
  assert.ok(!texts.includes("Ann's secret"), "another person's messages are never shown")
  assert.ok(!texts.includes('in a group'), 'group chats are chats of their own')
  assert.equal(items.filter((i) => i.kind === 'call').length, 1, 'a call to a business is not a call with the person')
  assert.deepEqual(items.map((i) => i.at), [...items.map((i) => i.at)].sort(), 'in time order')
  const by = (t: string) => items.find((i) => i.text === t)!
  assert.equal(by('Hi from WhatsApp').channel, 'whatsapp')
  assert.deepEqual(by('Hi from WhatsApp').reactions, [{ emoji: '👀', from: 'impulse' }])
  assert.deepEqual(by('Hello! See https://example.com/menu').reactions, [{ emoji: '👍', from: 'me' }], 'a reaction shows on the message it was put on')
  assert.equal(by('Hello! See https://example.com/menu').link, 'https://example.com/menu')
  assert.equal(by('from my iPhone').channel, 'messages')
  assert.equal(by('by text').channel, 'messages', 'iMessage, RCS and SMS are one label')
  assert.ok(!items.some((i) => i.kind === 'note' && /reacted/.test(i.text)), 'a reaction stored without its target is never a line (WhatsApp shows none)')
  assert.deepEqual(by('Hello! See https://example.com/menu').reactions, [{ emoji: '👍', from: 'me' }], 'nor does it replace a reaction known to be there')
  const email = items.find((i) => i.kind === 'email')!
  assert.equal(email.email!.subject, 'Flight')
  assert.equal(email.text, 'My flight is at 9.')
  const voice = items.find((i) => i.kind === 'voice')!
  assert.equal(voice.text, 'call me later')
  assert.match(voice.audio!.url, /\/m\/inbound\/x\/y\.ogg\?s=/)
  assert.deepEqual(items.find((i) => i.kind === 'location')!.location, { lat: 12.9, lon: 77.6 })
  assert.equal(by('yes that one').reply!.text, 'Hello! See https://example.com/menu')
  const call = items.find((i) => i.kind === 'call')!
  assert.equal(call.call!.medium, 'phone')
  assert.equal(call.call!.theyCalled, true)
  assert.equal(call.call!.seconds, 180)
  assert.match(call.call!.transcript, /Impulse: hello/)
  assert.ok(!items.some((i) => (i as { kind: string }).kind === 'contact_card'))
})

test('/new and /reset take nothing out of the chat', opts, async () => {
  const { u, cookie } = await person()
  await row({ userId: u.id, channel: 'whatsapp', direction: 'in', body: 'before', minutesAgo: 5 })
  await api('/api/chat/send', cookie, { id: uuid(), text: '/new' })
  await row({ userId: u.id, channel: 'whatsapp', direction: 'in', body: 'after', minutesAgo: 0 })
  const texts = ((await api('/api/chat', cookie)).data.items as ChatItem[]).map((i) => i.text)
  assert.ok(texts.includes('before') && texts.includes('after'))
})

// ---- Where a message goes, and who is alerted ----------------------------------------------------------------

async function subscribe(cookie: string, endpoint = `https://fcm.googleapis.com/fcm/send/${uuid()}`) {
  const r = await api('/api/push/subscribe', cookie, { endpoint, keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } })
  assert.equal(r.status, 200)
  return endpoint
}

test('the app is used only when the person can be alerted there; nothing else usable keeps it in the app', opts, async () => {
  const { u, cookie } = await person()
  await identities.upsert(u.id, 'whatsapp', u.phone)
  // No app at all: as before.
  assert.equal((await route((await users.byId(u.id))!))?.channel, 'whatsapp')
  await identities.upsert(u.id, 'app', u.id)
  await q(`UPDATE users SET channel_choice = 'app' WHERE id = $1`, [u.id])
  // Chosen, but closed and without notifications: the next channel.
  assert.equal((await route((await users.byId(u.id))!))?.channel, 'whatsapp')
  // Open on screen: the app.
  await api('/api/chat', cookie)
  assert.equal((await route((await users.byId(u.id))!))?.channel, 'app')
  // Put away, with notifications on: the app.
  await api('/api/chat/away', cookie, {})
  await subscribe(cookie)
  assert.equal((await route((await users.byId(u.id))!))?.channel, 'app')
  // Nothing else: the app holds it.
  await q(`DELETE FROM push_subscriptions`)
  await q(`DELETE FROM identities WHERE channel = 'whatsapp'`)
  assert.equal((await route((await users.byId(u.id))!))?.channel, 'app')
})

test('one message alerts once: a push only when it goes to the app and nobody is looking', opts, async () => {
  const { u, cookie } = await person()
  await identities.upsert(u.id, 'whatsapp', u.phone)
  await identities.upsert(u.id, 'app', u.id)
  await q(`UPDATE users SET channel_choice = 'app', last_user_msg_at = now() WHERE id = $1`, [u.id])
  const endpoint = await subscribe(cookie)
  const me = async () => (await users.byId(u.id))!
  // Closed, notifications on: one push, nothing on WhatsApp.
  const sent = await sendToUser(await me(), { kind: 'text', text: 'Your table is booked' }, { origin: 'task' })
  assert.equal(sent.channel, 'app')
  assert.equal(pushed.length, 1)
  assert.equal(pushed[0]!.endpoint, endpoint)
  assert.equal(pushed[0]!.body.body, 'Your table is booked')
  assert.equal(wa.sent.length, 0)
  // Open: it just appears, no push.
  await api('/api/chat', cookie)
  await sendToUser(await me(), { kind: 'text', text: 'See you there' }, { origin: 'task' })
  assert.equal(pushed.length, 1)
  // A message on WhatsApp never pushes, and shows in the app with its label.
  await sendToUser(await me(), { kind: 'text', text: 'On WhatsApp' }, { origin: 'reply', channel: 'whatsapp' })
  assert.equal(pushed.length, 1)
  assert.equal(wa.sent.length, 1)
  const items = (await api('/api/chat', cookie)).data.items as ChatItem[]
  assert.equal(items.find((i) => i.text === 'On WhatsApp')!.channel, 'whatsapp')
  // A reaction goes where its message is and never alerts.
  await api('/api/chat/away', cookie, {})
  const [m] = await q<{ provider_id: string }>(`SELECT provider_id FROM messages WHERE body = 'On WhatsApp'`)
  await sendToUser(await me(), { kind: 'reaction', emoji: '👍', target: m!.provider_id }, { origin: 'reply' })
  assert.equal(pushed.length, 1)
  assert.equal(wa.sent.length, 2)
})

test('a device the push service says is gone stops counting; signing out ends notifications; strangers are refused', opts, async () => {
  const { u, cookie, token } = await person()
  await identities.upsert(u.id, 'app', u.id)
  await subscribe(cookie)
  pushStatus = 410
  await sendToUser((await users.byId(u.id))!, { kind: 'text', text: 'hello' }, { origin: 'task', channel: 'app' })
  assert.equal((await q(`SELECT 1 FROM push_subscriptions`)).length, 0, 'a gone subscription is removed')
  pushStatus = 201
  await subscribe(cookie)
  await q(`DELETE FROM sessions WHERE id = $1`, [hashToken(token)])
  assert.equal((await q(`SELECT 1 FROM push_subscriptions`)).length, 0, 'signing out removes it')
  const again = await person('+12025550822')
  const bad = await api('/api/push/subscribe', again.cookie, { endpoint: 'https://evil.example/push', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA', auth: 'tBHItJI5svbpez7K' } })
  assert.equal(bad.status, 400)
  assert.ok(knownService('https://web.push.apple.com/QGuQ'))
  assert.ok(!knownService('https://push.apple.com.evil.example/x'))
  assert.ok(!knownService('http://fcm.googleapis.com/x'))
})

// ---- Files, reactions and replies from the app -----------------------------------------------------------------

test('a file can be sent only once the person is known, only from their own folder, and only up to the ceiling', opts, async () => {
  const r = await fetch(base + '/api/chat/upload', { method: 'POST', headers: { 'content-type': 'image/png' }, body: new Uint8Array(10) })
  assert.equal(r.status, 401)
  const { cookie } = await person()
  const other = await person('+12025550833')
  const theirs = await api('/api/chat/send', cookie, { id: uuid(), text: 'look', files: [{ key: `inbound/${other.u.id}/${uuid()}.png`, mime: 'image/png' }] })
  assert.equal(theirs.status, 400, "a key in someone else's folder is refused")
  // A video keeps its length and its first frame, a picture beside it in the person's own folder only.
  const video = { key: `inbound/${'U'}/${uuid()}.mp4`, mime: 'video/mp4', w: 1080, h: 1920, seconds: 12.4 }
  const mine = await person('+12025550834')
  const own = (k: string) => k.replace('/U/', `/${mine.u.id}/`)
  const sent = await api('/api/chat/send', mine.cookie, { id: uuid(), text: 'clip', files: [{ ...video, key: own(video.key), poster: own(`inbound/U/${uuid()}.jpg`) }] })
  assert.equal(sent.status, 200)
  const clip = ((await api('/api/chat', mine.cookie)).data.items as ChatItem[]).find((i) => i.text === 'clip')!.files![0]!
  assert.equal(clip.seconds, 12)
  assert.match(String(clip.poster), /\/m\/inbound\//)
  await api('/api/chat/send', mine.cookie, { id: uuid(), text: 'clip2', files: [{ ...video, key: own(video.key), poster: `inbound/${other.u.id}/${uuid()}.jpg` }] })
  const clip2 = ((await api('/api/chat', mine.cookie)).data.items as ChatItem[]).find((i) => i.text === 'clip2')!.files![0]!
  assert.equal(clip2.poster, undefined, "a picture from someone else's folder is not taken")
  const big = await fetch(base + '/api/chat/upload', { method: 'POST', headers: { cookie, 'content-type': 'video/mp4', 'content-length': String(66 * 1024 * 1024) }, body: new Uint8Array(66 * 1024 * 1024) }).catch(() => undefined)
  assert.ok(!big || big.status === 413, 'over the ceiling is refused')
})

test('a reaction from the app is kept on its message, a thumbs up on a question answers it, and a reply quotes', opts, async () => {
  const { u, cookie } = await person()
  await identities.upsert(u.id, 'whatsapp', u.phone)
  const q1 = await row({ userId: u.id, channel: 'whatsapp', direction: 'out', body: 'Shall I book it?', providerId: 'wamid.q', minutesAgo: 3 })
  await q(`INSERT INTO questions (id, user_id, thread_key, message_id, text) VALUES ($1, $2, $3, 'wamid.q', 'Shall I book it?')`, [uuid(), u.id, u.phone])
  const r = await api('/api/chat/react', cookie, { id: q1, emoji: '👍' })
  assert.equal(r.status, 200)
  const [ans] = await q<{ answer: boolean }>(`SELECT answer FROM questions WHERE message_id = 'wamid.q'`)
  assert.equal(ans!.answer, true, 'a 👍 in the app on a question sent on WhatsApp is a yes')
  let items = (await api('/api/chat', cookie)).data.items as ChatItem[]
  assert.deepEqual(items.find((i) => i.id === q1)!.reactions, [{ emoji: '👍', from: 'me' }])
  await api('/api/chat/react', cookie, { id: q1, emoji: '' })
  items = (await api('/api/chat', cookie)).data.items as ChatItem[]
  assert.equal(items.find((i) => i.id === q1)!.reactions, undefined, 'an empty reaction takes it away')
  const other = await person('+12025550844')
  assert.equal((await api('/api/chat/react', other.cookie, { id: q1, emoji: '👍' })).status, 400, "nobody reacts to another person's message")
  await api('/api/chat/send', cookie, { id: uuid(), text: 'and for four?', replyTo: q1 })
  items = (await api('/api/chat', cookie)).data.items as ChatItem[]
  assert.equal(items.find((i) => i.text === 'and for four?')!.reply!.text, 'Shall I book it?')
})

test('a voice note recorded in the app is transcribed, keeps its sound where it was uploaded, and shows as a player', { skip: hasDb && config.r2.accessKeyId ? false : 'needs the test database and R2' }, async () => {
  const { u, cookie } = await person()
  const { putObject } = await import('../src/storage/r2.ts')
  const { handleInbound } = await import('../src/gateway/inbound.ts')
  const key = `inbound/${u.id}/${uuid()}.webm`
  await putObject(key, new Uint8Array(Buffer.from('made-up recording')), 'audio/webm')
  await identities.upsert(u.id, 'app', u.id)
  const app = new AppChannel()
  await handleInbound({ id: `${u.id}:${uuid()}`, channel: 'app', from: u.id, threadId: u.id, at: new Date(), kind: 'voice_note', audio: { url: `r2:${key}`, mime: 'audio/webm' } }, { channel: () => app, transcribe: async (data) => (Buffer.from(data).toString() === 'made-up recording' ? 'remind me at six' : 'wrong sound') })
  const items = (await api('/api/chat', cookie)).data.items as ChatItem[]
  const note = items.find((i) => i.kind === 'voice')!
  assert.equal(note.text, 'remind me at six')
  assert.ok(note.audio!.url.includes(encodeURIComponent(u.id)) || note.audio!.url.includes(u.id), 'played from where it was uploaded, not copied again')
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM events WHERE user_id = $1 AND kind = 'message'`, [u.id])
  assert.equal(n, 1, 'Impulse has it to answer')
})

test('a shared location is stored and shown', opts, async () => {
  const { cookie } = await person()
  await api('/api/chat/send', cookie, { id: uuid(), location: { lat: 51.5, lon: -0.12 } })
  const items = (await api('/api/chat', cookie)).data.items as ChatItem[]
  assert.deepEqual(items.find((i) => i.kind === 'location')!.location, { lat: 51.5, lon: -0.12 })
})

// ---- How a person keeps their chats and messages (issue #197) ------------------------------------------------

test('a reaction stored without its message sits on the message it answered, never as a line', opts, async () => {
  const { u, cookie } = await person()
  await row({ userId: u.id, channel: 'whatsapp', direction: 'in', body: 'please hurry', minutesAgo: 5 })
  await row({ userId: u.id, channel: 'whatsapp', direction: 'out', kind: 'reaction', body: '✅', minutesAgo: 4 })
  await row({ userId: u.id, channel: 'whatsapp', direction: 'out', body: 'On it.', minutesAgo: 3 })
  const items = (await api('/api/chat', cookie)).data.items as ChatItem[]
  assert.ok(!items.some((i) => i.kind === 'note' && /reacted/.test(i.text)), 'no "Impulse reacted" line')
  assert.deepEqual(items.find((i) => i.text === 'please hurry')!.reactions, [{ emoji: '✅', from: 'impulse' }])
  assert.equal(items.find((i) => i.text === 'On it.')!.reactions, undefined)
})

test('unread counts only what alerts in the app, a muted chat stays quiet, and reading clears it', opts, async () => {
  const { u, cookie } = await person()
  await identities.upsert(u.id, 'whatsapp', u.phone)
  await identities.upsert(u.id, 'app', u.id)
  await q(`UPDATE users SET channel_choice = 'app', last_user_msg_at = now() WHERE id = $1`, [u.id])
  const list = async () => (await api('/api/chats', cookie)).data.chats[0]
  // What was said before they ever opened Chat is not news.
  await row({ userId: u.id, channel: 'app', direction: 'out', body: 'old news', minutesAgo: 30 })
  assert.equal((await list()).unread, 0)
  assert.equal((await api('/api/chat/read', cookie, {})).status, 200)
  await subscribe(cookie)
  const me = async () => (await users.byId(u.id))!
  await sendToUser(await me(), { kind: 'text', text: 'Your table is booked' }, { origin: 'task' })
  await sendToUser(await me(), { kind: 'text', text: 'Sent on WhatsApp' }, { origin: 'reply', channel: 'whatsapp' })
  const c = await list()
  assert.equal(c.unread, 1, 'the WhatsApp message alerted there and does not count')
  assert.equal(c.last.text, 'Sent on WhatsApp')
  assert.equal(pushed.at(-1)!.body.badge, 1, 'the icon carries the number unread')
  assert.equal((await api('/api/chat/unread', cookie)).data.unread, 1, 'the Chats tab outside Chat asks for the total alone')
  // Muted: no notification, but still counted on its row.
  await api('/api/chat/state', cookie, { mute: true })
  const before = pushed.length
  await sendToUser(await me(), { kind: 'text', text: 'Quietly' }, { origin: 'task', channel: 'app' })
  assert.equal(pushed.length, before, 'a muted chat does not notify')
  assert.equal((await list()).unread, 2)
  assert.equal((await list()).muted, true)
  assert.equal((await api('/api/chat/unread', cookie)).data.unread, 0, 'a muted chat is left out of the total')
  await api('/api/chat/read', cookie, {})
  assert.equal((await list()).unread, 0)
  await api('/api/chat/state', cookie, { unread: true })
  assert.equal((await list()).unread, 1, 'marked unread shows as one')
  await api('/api/chat/state', cookie, { pin: true, archive: true })
  const kept = await list()
  assert.deepEqual([kept.pinned, kept.archived], [true, true])
  assert.equal((await api('/api/chat/state', cookie, {})).status, 400)
})

test('a star and a delete are one person’s own, and a forward arrives as their message in the other chat', opts, async () => {
  const a = await person('+12025550861', 'Asha Rao')
  const b = await person('+12025550862', 'Ben Cole')
  const g = await api('/api/chat/groups', a.cookie, { name: 'Trip' })
  await api('/api/chat/join', b.cookie, { code: String(g.data.invite).split('/').pop() })
  await api('/api/chat/send', a.cookie, { id: uuid(), text: 'Hotel is booked', thread: g.data.id })
  const see = async (cookie: string) => ((await api(`/api/chat?thread=${g.data.id}`, cookie)).data.items as Array<ChatItem & { starred?: boolean }>).find((i) => i.text === 'Hotel is booked')
  const id = (await see(a.cookie))!.id
  assert.equal((await api('/api/chat/star', b.cookie, { id })).status, 200)
  assert.equal((await see(b.cookie))!.starred, true)
  assert.equal((await see(a.cookie))!.starred, undefined, "one member's star is not another's")
  const starred = await api('/api/chat/starred', b.cookie)
  assert.deepEqual(starred.data.items.map((i: { text: string; chat: string }) => [i.text, i.chat]), [['Hotel is booked', 'Trip']])
  assert.equal((await api('/api/chat/delete', b.cookie, { ids: [id] })).status, 200)
  assert.equal(await see(b.cookie), undefined, 'deleted from his own view')
  assert.ok(await see(a.cookie), 'and still there for her')
  assert.equal((await api('/api/chat/starred', b.cookie)).data.items.length, 0)
  // A stranger to the group can do none of it.
  const c = await person('+12025550863', 'Cy Doe')
  assert.equal((await api('/api/chat/star', c.cookie, { id })).status, 404)
  assert.equal((await api('/api/chat/delete', c.cookie, { ids: [id] })).status, 404)
  assert.equal((await api('/api/chat/forward', c.cookie, { id, to: ['impulse'] })).status, 404)
  // Forward: from the group into her own chat with Impulse.
  const f = await api('/api/chat/forward', a.cookie, { id, to: ['impulse'] })
  assert.equal(f.data.sent, 1)
  const mine = ((await api('/api/chat', a.cookie)).data.items as Array<ChatItem & { forwarded?: boolean }>).find((i) => i.text === 'Hotel is booked')!
  assert.equal(mine.from, 'me')
  assert.equal(mine.forwarded, true)
  // And never into a group she is not in.
  const other = await api('/api/chat/groups', c.cookie, { name: 'Private' })
  assert.equal((await api('/api/chat/forward', a.cookie, { id, to: [other.data.id] })).status, 404)
})

test('a picked place travels with its name, and maps are served only as the chat draws them', opts, async () => {
  const { cookie } = await person()
  await api('/api/chat/send', cookie, { id: uuid(), location: { lat: 12.9716, lon: 77.6412, label: 'Smile Studio', address: '100 Feet Road, Indiranagar' } })
  const item = ((await api('/api/chat', cookie)).data.items as ChatItem[]).find((i) => i.kind === 'location')!
  assert.deepEqual(item.location, { lat: 12.9716, lon: 77.6412, label: 'Smile Studio', address: '100 Feet Road, Indiranagar' })
  const [m] = await q<{ body: string }>(`SELECT body FROM messages WHERE kind = 'location'`)
  assert.match(m!.body, /Smile Studio, 100 Feet Road/, 'Impulse reads the place by name too')
  assert.equal((await api('/api/chats', cookie)).data.chats[0].last.kind, 'location')
  assert.equal((await fetch(base + '/api/chat/tile/15/1/1')).status, 401, 'maps are for signed-in people')
  for (const bad of ['/api/chat/tile/2/0/0', '/api/chat/tile/19/1/1', '/api/chat/tile/15/99999999/1', '/api/chat/tile/15/-1/1', '/api/chat/place?lat=120&lon=0', '/api/chat/place?lat=x&lon=1']) assert.ok([400, 404].includes((await fetch(base + bad, { headers: { cookie } })).status), bad)
})

// ---- Group chats in the app ---------------------------------------------------------------------------------

test('a group is made, joined by its link, written in, and alerts the members who are not looking', opts, async () => {
  const a = await person('+12025550851', 'Asha Rao')
  const b = await person('+12025550852', 'Ben Cole')
  const c = await person('+12025550853', 'Cy Doe')
  const g = await api('/api/chat/groups', a.cookie, { name: 'Goa trip' })
  assert.equal(g.status, 200)
  assert.equal((await api(`/api/chat?thread=${g.data.id}`, b.cookie)).status, 404, 'not a member yet: not found')
  const code = String(g.data.invite).split('/').pop()
  const joined = await api('/api/chat/join', b.cookie, { code })
  assert.equal(joined.data.id, g.data.id)
  await subscribe(b.cookie)
  await api('/api/chat/away', b.cookie, {})
  const sent = await api('/api/chat/send', a.cookie, { id: uuid(), text: 'Flights in March?', thread: g.data.id })
  assert.equal(sent.data.action, 'group')
  assert.equal(pushed.length, 1, 'the member not looking is alerted once')
  assert.equal(pushed[0]!.body.title, 'Goa trip')
  assert.equal(pushed[0]!.body.body, 'Asha Rao: Flights in March?')
  const seen = await api(`/api/chat?thread=${g.data.id}`, b.cookie)
  const msg = (seen.data.items as ChatItem[]).find((i) => i.text === 'Flights in March?')!
  assert.equal(msg.from, a.u.id)
  assert.deepEqual(seen.data.info.members.map((m: { name: string }) => m.name).sort(), ['Asha Rao', 'Ben Cole'])
  assert.ok((seen.data.items as ChatItem[]).some((i) => i.kind === 'note' && /Ben joined/.test(i.text)))
  assert.equal((await api('/api/chat/send', c.cookie, { id: uuid(), text: 'let me in', thread: g.data.id })).status, 404, 'a non-member cannot post')
  const [job] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE kind = 'group_turn'`)
  assert.equal(job!.n, 1, "the group's Impulse is woken")
  const list = await api('/api/chats', b.cookie)
  assert.deepEqual(list.data.chats.map((x: { name: string }) => x.name), ['Impulse', 'Goa trip'])
  // Leaving: gone from the leaver's list and closed to them; the others see it; someone outside cannot leave it.
  assert.equal((await api('/api/chat/leave', c.cookie, { thread: g.data.id })).status, 404, 'a non-member has nothing to leave')
  assert.equal((await api('/api/chat/leave', b.cookie, { thread: g.data.id })).status, 200)
  assert.deepEqual((await api('/api/chats', b.cookie)).data.chats.map((x: { name: string }) => x.name), ['Impulse'])
  assert.equal((await api(`/api/chat?thread=${g.data.id}`, b.cookie)).status, 404, 'closed to the one who left')
  const after = await api(`/api/chat?thread=${g.data.id}`, a.cookie)
  assert.ok((after.data.items as ChatItem[]).some((i) => i.kind === 'note' && /Ben left/.test(i.text)), 'the others see that they left')
  assert.deepEqual(after.data.info.members.map((m: { name: string }) => m.name), ['Asha Rao'])
})

// ---- Link cards ---------------------------------------------------------------------------------------------

test('a link card never reaches a private address, for a message or for a link being typed', opts, async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0']) assert.ok(privateAddress(ip), ip)
  for (const ip of ['8.8.8.8', '2606:4700::1111']) assert.ok(!privateAddress(ip), ip)
  setResolver(async (h) => (h === 'inside.example' ? ['10.0.0.5'] : ['93.184.216.34']))
  await assert.rejects(checkAddress('http://inside.example/'), /private/)
  await assert.rejects(checkAddress('http://127.0.0.1/'), /private/)
  await assert.rejects(checkAddress('file:///etc/passwd'))
  await assert.rejects(checkAddress('http://public.example:22/'))
  await checkAddress('https://public.example/page')
  const tags = readTags('<html><head><title>Fallback</title><meta property="og:title" content="Dinner &amp; drinks"><meta property="og:image" content="/pic.jpg"><meta property="og:site_name" content="Bistro"></head></html>', 'https://bistro.example/menu')
  assert.deepEqual(tags, { icon: 'https://bistro.example/favicon.ico', title: 'Dinner & drinks', site: 'Bistro', image: 'https://bistro.example/pic.jpg' })
  const a = await person()
  const b = await person('+12025550866')
  const id = await row({ userId: a.u.id, channel: 'app', direction: 'out', body: 'see https://inside.example/x', minutesAgo: 1 })
  assert.equal((await api('/api/chat/preview', b.cookie, { id })).status, 404, "another person's message is not theirs to ask about")
  const r = await api('/api/chat/preview', a.cookie, { id })
  assert.equal(r.data.preview, null, 'a private address gets no card')
  const [m] = await q<{ meta: { preview: string } }>(`SELECT meta FROM messages WHERE id = $1`, [id])
  assert.equal(m!.meta.preview, 'none', 'and is not tried again')
  // A link being typed: signed-in people only, never a private address, a bad address refused.
  assert.equal((await fetch(base + '/api/chat/card', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://public.example/x' }) })).status, 401)
  assert.equal((await api('/api/chat/card', a.cookie, { url: 'no link here' })).status, 400)
  assert.equal((await api('/api/chat/card', a.cookie, { url: `https://inside.example/${uuid()}` })).data.preview, null, 'a private address gets no card while typing either')
  // ✕ over the card: the message is stored with none, and the card under it is never made.
  const cid = uuid()
  await api('/api/chat/send', a.cookie, { id: cid, text: 'look https://public.example/page', noCard: true })
  const [sent] = await q<{ meta: { preview?: string } }>(`SELECT meta FROM messages WHERE provider_id = $1`, [`${a.u.id}:${cid}`])
  assert.equal(sent!.meta.preview, 'none')
})

// ---- Calling Impulse from the app --------------------------------------------------------------------------

test('a call from the app needs the person signed in, one at a time, and gets a phone call’s plan', opts, async () => {
  assert.equal((await api('/api/call', undefined, {})).status, 401)
  const { u, cookie } = await person()
  const r = await api('/api/call', cookie, {})
  assert.equal(r.status, 200)
  assert.equal((await api('/api/call', cookie, {})).status, 409, 'one call in the app at a time')
  const plan = await claimCall(r.data.id)
  assert.ok(plan, 'the socket that names the call gets its plan')
  assert.equal(plan!.greet, true, 'Impulse answers like a person picking up')
  assert.match(plan!.instructions, /in the Impulse app/)
  assert.equal(await claimCall(r.data.id), undefined, 'the id works once')
  const [c] = await q<{ medium: string; peer: string }>(`SELECT medium, peer FROM calls WHERE id = $1`, [r.data.id])
  assert.deepEqual(c, { medium: 'app', peer: u.id })
  await q(`UPDATE calls SET status = 'ended', summary = 'Them: hi', ended_at = started_at + interval '90 seconds' WHERE id = $1`, [r.data.id])
  const items = (await api('/api/chat', cookie)).data.items as ChatItem[]
  const call = items.find((i) => i.kind === 'call')!
  assert.equal(call.call!.medium, 'app')
  assert.equal(callLabel(call.call!).title, 'Voice call')
  assert.equal(callLabel(call.call!).detail, '2 min')
  // A call the person made that no one answered: that kind of call, "No answer", as WhatsApp writes it.
  assert.deepEqual(callLabel({ ...call.call!, answered: false, theyCalled: true }), { title: 'Voice call', detail: 'No answer', missed: false })
})

// ---- The page's own pieces -------------------------------------------------------------------------------

test("the call's sound matches the server's conversion both ways", () => {
  const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i))
  const pcm = Buffer.from(ulawToPcm(all.toString('base64')), 'base64')
  for (let i = 0; i < 256; i++) assert.equal(fromUlaw(i), pcm.readInt16LE(i * 2), `byte ${i}`)
  for (const s of [-32768, -12000, -300, -1, 0, 1, 300, 12000, 32767]) {
    const back = fromUlaw(toUlaw(s))
    assert.ok(Math.abs(back - s) <= Math.max(8, Math.abs(s) * 0.07), `${s} -> ${back}`)
  }
  const wave = Float32Array.from({ length: 160 }, (_, i) => Math.sin(i / 5) * 0.5)
  const round = decode(encode(wave))
  for (let i = 0; i < wave.length; i++) assert.ok(Math.abs(round[i]! - wave[i]!) < 0.03)
})

test('the screen draws the conversation as a messenger does', () => {
  const item = (o: Partial<ChatItem>): ChatItem => ({ id: uuid(), at: new Date().toISOString(), from: 'me', channel: 'app', kind: 'text', text: 'x', ...o })
  // A fixed midday, so the half hour below never crosses midnight into a new day (a new day starts a new run).
  const t0 = new Date(2026, 5, 1, 12, 0).getTime()
  const iso = (m: number) => new Date(t0 + m * 60_000).toISOString()
  const days = placeAll([
    item({ at: iso(0), channel: 'whatsapp' }),
    item({ at: iso(1), channel: 'whatsapp' }),
    item({ at: iso(2), channel: 'app' }),
    item({ at: iso(3), from: 'impulse', channel: 'app' }),
    item({ at: iso(4), from: 'impulse', channel: 'app' }),
    // WhatsApp's rule: the same sender later on is still the same run, however long after.
    item({ at: iso(30), from: 'impulse', channel: 'app' }),
  ])
  const rows = days.flatMap((d) => d.rows)
  assert.deepEqual(rows.map((r) => r.label), ['WhatsApp', undefined, undefined, undefined, undefined, undefined], 'labelled only where the app changes, never for the app')
  assert.deepEqual(rows.map((r) => r.first), [true, false, false, true, false, false], 'the name and picture on the first of each run')
  assert.deepEqual(rows.map((r) => r.last), [false, false, true, false, false, true], 'on an iPhone the picture is on the last of each run')
  // A swipe to reply: the bubble follows the finger to the arming point, a third as fast after, and never far.
  assert.equal(follow(-20), 0)
  assert.equal(follow(30), 30)
  assert.equal(follow(ARM), ARM)
  assert.equal(follow(ARM + 30), ARM + 10)
  assert.ok(follow(2000) <= 96)
  assert.deepEqual(linkify('see https://a.example/x, then www.b.example.'), [{ text: 'see ' }, { link: 'https://a.example/x' }, { text: ', then ' }, { link: 'www.b.example' }, { text: '.' }])
  // Bare addresses with a well-known ending are links, as WhatsApp makes them; others, and e-mail addresses, are not.
  const links = (t: string) => linkify(t).filter((x) => 'link' in x).map((x) => (x as { link: string }).link)
  assert.deepEqual(links('autonomiclabs.io, top fixes:'), ['autonomiclabs.io'])
  assert.deepEqual(links('a copy of impulse.you. Say'), [])
  assert.deepEqual(links('mail sam@example.com now'), [])
  assert.deepEqual(links('balance 6.15 USD'), [])
  // Lists are picked out for their hanging indent; other lines stay together as written.
  assert.deepEqual(blocksOf('Top fixes:\n1. One\n2. Two\n\n- a bullet\nplain'), [{ text: 'Top fixes:' }, { marker: '1.', text: 'One' }, { marker: '2.', text: 'Two' }, { text: '' }, { marker: '•', text: 'a bullet' }, { text: 'plain' }])
  assert.deepEqual(styled('a *bold* and _soft_ word'), [{ text: 'a ' }, { text: 'bold', b: true }, { text: ' and ' }, { text: 'soft', i: true }, { text: ' word' }])
  assert.ok(bigEmoji('👍'))
  assert.ok(bigEmoji('😂😂😂'))
  assert.ok(!bigEmoji('ok 👍'))
  assert.ok(!bigEmoji('123'))
  const a = item({ id: 'a', at: iso(0) })
  assert.deepEqual(merge([a], [{ ...a, text: 'newer' }]).map((x) => x.text), ['newer'])
  // Chat is offered in the installed app, and in a computer's browser; never in a phone's browser.
  assert.ok(canChat({ done: true, platform: 'ios' }))
  assert.ok(canChat({ done: false, platform: 'other' }))
  assert.ok(!canChat({ done: false, platform: 'ios' }))
  assert.ok(!canChat({ done: false, platform: 'android' }))
})

test('places around a point and a search near it come from the geocoder once, are kept, and fail quietly', opts, async () => {
  const { createServer: serve } = await import('node:http')
  const asked: string[] = []
  let down = false
  const photon = serve((req, res) => {
    asked.push(req.url ?? '')
    if (down) return void (res.writeHead(503), res.end())
    res.writeHead(200, { 'content-type': 'application/json' })
    const f = (name: string | undefined, lat: number, lon: number, p: Record<string, string> = {}) => ({ geometry: { coordinates: [lon, lat] }, properties: { ...(name ? { name } : {}), ...p } })
    // Places set around whatever point was asked about, so "nearest first" holds wherever the test asks.
    const qp = new URL(req.url ?? '/', 'http://x').searchParams
    const la = Number(qp.get('lat')), lo = Number(qp.get('lon'))
    res.end(JSON.stringify({ features: req.url?.startsWith('/reverse') ? [
      f('100 Feet Road', la, lo, { osm_key: 'highway', osm_value: 'primary' }),
      f('Far Cafe', la + 0.002, lo, { osm_key: 'amenity', osm_value: 'cafe', street: '12th Main', locality: 'Indiranagar' }),
      f('Near Pharmacy', la + 0.0001, lo, { osm_key: 'amenity', osm_value: 'pharmacy', housenumber: '7', street: '100 Feet Road', locality: 'Indiranagar', city: 'Bengaluru' }),
      f(undefined, la, lo + 0.0001, { osm_key: 'building' }),
      f('near pharmacy', la + 0.0002, lo),
    ] : [f('Indiranagar Metro Station', 12.9784, 77.6408, { osm_key: 'railway', osm_value: 'station', city: 'Bengaluru' })] }))
  })
  await new Promise<void>((r) => photon.listen(0, r))
  process.env.PHOTON_URL = `http://127.0.0.1:${(photon.address() as AddressInfo).port}`
  try {
    const { cookie, u } = await person()
    // A made-up point, so the kept answer is this test's own.
    // Far enough apart from run to run that an answer kept by an earlier run is never this one's.
    const lat = Number((-60 + Math.random() * 120).toFixed(3)), lon = Number((-170 + Math.random() * 340).toFixed(3))
    assert.equal((await fetch(`${base}/api/chat/places?lat=${lat}&lon=${lon}`)).status, 401, 'signed-in people only')
    for (const bad of ['lat=95&lon=1', 'lat=x&lon=1', 'lon=1']) assert.equal((await api(`/api/chat/places?${bad}`, cookie)).status, 400, bad)
    const near = await api(`/api/chat/places?lat=${lat}&lon=${lon}`, cookie)
    assert.deepEqual(near.data.places.map((p: { label: string }) => p.label), ['Near Pharmacy', 'Far Cafe'], 'named places only, no road alone, no repeats, nearest first')
    assert.equal(near.data.places[0].address, '7 100 Feet Road, Indiranagar, Bengaluru')
    assert.equal(near.data.places[0].kind, 'pharmacy')
    assert.ok(near.data.places[1].metres > near.data.places[0].metres)
    assert.equal(asked.length, 1)
    assert.match(asked[0]!, /^\/reverse\?lat=/)
    await api(`/api/chat/places?lat=${lat}&lon=${lon}`, cookie)
    assert.equal(asked.length, 1, 'kept: asked once')
    assert.deepEqual((await api(`/api/chat/places?lat=${lat}&lon=${lon}&q=me`, cookie)).data.places, [], 'a search needs three letters')
    const found = await api(`/api/chat/places?lat=${lat}&lon=${lon}&q=metro%20${Date.now()}`, cookie)
    assert.equal(found.data.places[0].label, 'Indiranagar Metro Station')
    assert.match(asked.at(-1)!, /^\/api\/\?q=metro/)
    // The service down: an empty list, not an error.
    down = true
    const quiet = await api(`/api/chat/places?lat=${lat + 0.01}&lon=${lon}`, cookie)
    assert.equal(quiet.status, 200)
    assert.deepEqual(quiet.data.places, [])
    // Past the day's allowance for one person: nothing more is asked for them.
    down = false
    process.env.IMPULSE_LIMITS = '1'
    await q(`INSERT INTO limits (key, count, reset_at) VALUES ($1, $2, now() + interval '1 day') ON CONFLICT (key) DO UPDATE SET count = $2`, [`places:${u.id}`, ceilings.placesPerPersonPerDay()])
    const before = asked.length
    assert.deepEqual((await api(`/api/chat/places?lat=${lat + 0.02}&lon=${lon}`, cookie)).data.places, [])
    assert.equal(asked.length, before)
  } finally {
    process.env.IMPULSE_LIMITS = '0'
    delete process.env.PHOTON_URL
    photon.close()
  }
})

test("a typed link, the voice notes that play on, and a note's real shape", () => {
  // The card is asked for only once the link is complete: a space after it, or typing has paused.
  assert.equal(typedLink('see https://bistro.example/menu', false), undefined)
  assert.equal(typedLink('see https://bistro.example/menu ', false), 'https://bistro.example/menu')
  assert.equal(typedLink('see https://bistro.example/menu.', true), 'https://bistro.example/menu')
  assert.equal(typedLink('see https://localhost ', false), undefined, 'not a web address')
  assert.equal(typedLink('no link', true), undefined)
  // After a note ends, the next one plays only when it comes straight after it.
  const n = (id: string) => ({ id, thread: 't', src: `/m/${id}.ogg`, from: 'Impulse' })
  setOrder('t', [n('a'), n('b'), undefined, n('c')])
  assert.equal(nextAfter(n('a'))?.id, 'b')
  assert.equal(nextAfter(n('b'))?.src, '', 'a message between them ends the run')
  assert.equal(nextAfter(n('c')), undefined)
  // A note's shape from its sound: one bar per slice, the loudest full, none invisible.
  const sound = new Float32Array(8000).map((_, i) => (i > 6000 ? 0.9 : 0.1))
  const bars = shapeOf(sound, 40)
  assert.equal(bars.length, 40)
  assert.equal(Math.max(...bars), 100)
  assert.ok(bars[0]! < 20 && Math.min(...bars) >= 8)
  assert.deepEqual(shapeOf(new Float32Array(0)), [])
})

test('the arithmetic behind the map, the viewer, voice bars, pictures and touches', () => {
  // Map: the world is one 256 px square at zoom 0, with 0,0 at its middle; the tiles for a box cover all of it.
  assert.deepEqual(worldPoint(0, 0, 0), { x: 128, y: 128 })
  const tiles = tilesFor(12.9716, 77.6412, 256, 144, 15)
  assert.ok(tiles.length >= 1 && tiles.length <= 4)
  assert.ok(tiles.every((t) => t.z === 15 && t.left <= 0 + 256 && t.top <= 144 && t.left > -256 && t.top > -256))
  assert.ok(Math.min(...tiles.map((t) => t.left)) <= 0 && Math.max(...tiles.map((t) => t.left)) + 256 >= 256, 'no gap at either side')
  // A hundredth of a degree north is about 1.1 km; the same point is no distance.
  assert.ok(Math.abs(metres({ lat: 12.97, lon: 77.64 }, { lat: 12.98, lon: 77.64 }) - 1112) < 5)
  assert.equal(metres({ lat: 1, lon: 2 }, { lat: 1, lon: 2 }), 0)
  // "Open in": plain https links only, Apple Maps only on an iPhone.
  const place = { lat: 12.9716, lon: 77.6412, label: 'Cafe & Co' }
  assert.deepEqual(mapApps(place, true).map((a) => a.name), ['Apple Maps', 'Google Maps', 'Waze'])
  assert.deepEqual(mapApps(place, false).map((a) => a.name), ['Google Maps', 'Waze'])
  assert.ok(mapApps(place, true).every((a) => a.url.startsWith('https://') && a.url.includes('12.9716,77.6412')))
  assert.ok(mapApps(place, true)[0]!.url.includes('q=Cafe%20%26%20Co'), 'the name is escaped')
  // Viewer: zoom stays within 1 and 4 once the fingers lift, with give while they are down.
  assert.equal(settle(0.4), 1)
  assert.equal(settle(9), MAX_ZOOM)
  assert.equal(loose(0.1), 0.5)
  assert.equal(loose(100), MAX_ZOOM * 3)
  // A picture no bigger than the screen cannot be moved; zoomed, only as far as its edges.
  assert.deepEqual(clampPan({ x: 50, y: -50, z: 1 }, 300, 400, 390, 800), { x: 0, y: 0, z: 1 })
  assert.deepEqual(clampPan({ x: 999, y: -999, z: 2 }, 390, 800, 390, 800), { x: 195, y: -400, z: 2 })
  // Zooming about a point leaves that point where it is: a point 100 px right of centre, at double zoom.
  const v = zoomAbout({ x: 0, y: 0, z: 1 }, 2, 295, 400, 195, 400)
  assert.deepEqual(v, { x: -100, y: 0, z: 2 })
  assert.deepEqual(zoomAbout({ x: 10, y: 20, z: 2 }, 2, 0, 0, 195, 400), { x: 10, y: 20, z: 2 }, 'no change of zoom, no move')
  // Flying out of a thumbnail: starts at the thumbnail's centre, at the scale that fills it.
  assert.deepEqual(fromThumb({ left: 0, top: 0, width: 100, height: 100 }, { left: 0, top: 200, width: 400, height: 200 }), { x: -150, y: -250, s: 0.5 })
  // Voice: any number of samples becomes a fixed row of bars, the loudest full, none invisible; silence reads as none.
  const bars = toBars(Array.from({ length: 333 }, (_, i) => (i === 200 ? 1 : 0.1)))
  assert.equal(bars.length, BARS)
  assert.equal(Math.max(...bars), 100)
  assert.ok(Math.min(...bars) >= 8)
  assert.deepEqual(toBars([]), [])
  assert.equal(level(new Uint8Array([128, 128, 128])), 0)
  assert.equal(level(new Uint8Array([128, 255, 0])), 1)
  // Pictures: the long edge comes down to the limit and the shape is kept; a small one is left alone.
  assert.deepEqual(fit(4000, 3000, 1600), { w: 1600, h: 1200 })
  assert.deepEqual(fit(3000, 4000, 1600), { w: 1200, h: 1600 })
  assert.deepEqual(fit(800, 600, 1600), { w: 800, h: 600 })
  // Touches: nothing is decided inside the slop; then the clearer direction wins, and it stays decided.
  assert.equal(axisOf(4, 3), undefined)
  assert.equal(axisOf(30, 5), 'x')
  assert.equal(axisOf(5, 30), 'y')
  assert.equal(axisOf(22, 20), 'x')
  assert.equal(axisOf(12, 11), undefined, 'not clear yet')
  // A touch that starts at the very edge of the screen is the phone's own (its swipe back), never ours.
  assert.ok(atEdge(10, 393))
  assert.ok(atEdge(385, 393))
  assert.ok(!atEdge(200, 393))
  // Pulling past an end gives a third as much.
  assert.equal(rubber(50, 0, 100), 50)
  assert.equal(rubber(130, 0, 100), 110)
  assert.equal(rubber(-30, 0, 100), -10)
})
