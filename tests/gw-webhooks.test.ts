// The provider webhooks, through the real server: each provider's signature scheme, a forged or replayed
// message refused, a network that keeps sending forged ones refused before its body is read, and a signed
// message parsed and handed on. Every secret here is the test's own; every provider is a stand-in.
import { hasDb, wipe } from './helpers/testdb.ts'
import { blocked, reply, standIn, stored } from './helpers/offline.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { handle } from '../src/server.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, users, type User } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { createLink } from '../src/agent/links.ts'
import { settleInline } from '../src/gateway/intake.ts'
import type { ChannelKind } from '../src/gateway/types.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const LINQ_KEY = Buffer.from('linq-test-signing-key')
const RESEND_KEY = Buffer.from('resend-test-signing-key')
const was = {
  whatsapp: { ...config.whatsapp }, telegram: { ...config.telegram }, twilio: { ...config.twilio }, linq: { ...config.linq }, resend: { ...config.resend },
  publicUrl: config.publicUrl, forged: process.env.IMPULSE_FORGED_WEBHOOKS_PER_MINUTE,
}
const secrets = () => {
  Object.assign(config.whatsapp, { appSecret: 'test-meta-app-secret', verifyToken: 'test-verify-token' })
  Object.assign(config.telegram, { secret: 'test-telegram-secret' })
  Object.assign(config.twilio, { token: 'test-twilio-token' })
  Object.assign(config.linq, { secret: 'whsec_' + LINQ_KEY.toString('base64') })
  Object.assign(config.resend, { secret: 'whsec_' + RESEND_KEY.toString('base64'), key: 're_test_key', mailDomain: 'mail.impulse.you' })
  config.publicUrl = 'https://app.impulse.you'
}

let server: Server
let base = ''
let ch: Record<string, FakeChannel>
before(async () => {
  secrets()
  // As the server's start does: the inbound job's handler and the worker are loaded before the first webhook.
  await import('../src/gateway/wire.ts')
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  secrets()
  ch = Object.fromEntries((['whatsapp', 'telegram', 'sms', 'imessage', 'email', 'app'] as ChannelKind[]).map((k) => [k, new FakeChannel(k)]))
  setChannels({ get: (k) => ch[k] })
  stored.clear()
  // What the last test's webhooks set running in this process finishes before its rows are wiped.
  await settleInline()
  if (hasDb) await wipe()
})
after(async () => {
  // Anything still being handled finishes before the database goes.
  await settleInline()
  server.close()
  for (const k of ['whatsapp', 'telegram', 'twilio', 'linq', 'resend'] as const) Object.assign(config[k], was[k])
  config.publicUrl = was.publicUrl
  if (was.forged === undefined) delete process.env.IMPULSE_FORGED_WEBHOOKS_PER_MINUTE
  else process.env.IMPULSE_FORGED_WEBHOOKS_PER_MINUTE = was.forged
  setChannels(undefined)
  if (hasDb) await closeDb()
  assert.deepEqual(blocked, [], 'nothing tried to reach a real provider')
})

// Each test speaks from its own network, so forged messages counted in one never block another.
let net = 0
const freshNet = () => `203.0.113.${++net}`
let ip = freshNet()
beforeEach(() => {
  ip = freshNet()
})
async function post(path: string, body: string, headers: Record<string, string> = {}, from = ip) {
  const r = await fetch(base + path, { method: 'POST', body, headers: { 'x-real-ip': from, ...headers } })
  return { status: r.status, type: r.headers.get('content-type') ?? '', text: await r.text() }
}
const until = async (f: () => Promise<boolean>, what: string) => {
  for (let i = 0; i < 150; i++) {
    if (await f()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.fail(`waited for ${what}`)
}
const rows = (providerId: string) => q<{ body: string; kind: string; meta: Record<string, any> }>(`SELECT body, kind, meta FROM messages WHERE provider_id = $1`, [providerId])
let n = 0
async function person(phone: string, channel: ChannelKind = 'whatsapp', externalId = phone): Promise<User> {
  const u = await users.create(phone, { status: 'active', agentEmail: `wh${++n}${Math.random().toString(36).slice(2, 6)}@mail.impulse.you` })
  await identities.upsert(u.id, channel, externalId)
  return u
}

// ---- Signing as each provider does ------------------------------------------------------------------------------

const metaSig = (body: string, secret = config.whatsapp.appSecret!) => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex')
const waBody = (messages: unknown[], from = '16505551234') =>
  JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'pn1' }, contacts: [{ profile: { name: 'Sheena' }, wa_id: from }], messages } }] }] })
const waText = (id: string, body: string, from = '16505551234') => ({ from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body } })

const standard = (body: string, key: Buffer, o: { id?: string; at?: number; prefix?: 'webhook' | 'svix' } = {}) => {
  const id = o.id ?? `msg_${Math.random().toString(36).slice(2)}`
  const at = o.at ?? Math.floor(Date.now() / 1000)
  const sig = createHmac('sha256', key).update(`${id}.${at}.${body}`).digest('base64')
  const p = o.prefix ?? 'webhook'
  return { [`${p}-id`]: id, [`${p}-timestamp`]: String(at), [`${p}-signature`]: `v1,${sig}` }
}

const TWILIO_URL = 'https://app.impulse.you/api/webhooks/twilio/sms'
const twilioSig = (params: Record<string, string>, url = TWILIO_URL, token = config.twilio.token!) => createHmac('sha1', token).update(url + Object.keys(params).sort().map((k) => k + params[k]).join('')).digest('base64')
const form = { MessageSid: 'SMweb1', AccountSid: 'ACtest', From: '+15550008001', To: '+16592157624', Body: 'hello?', NumMedia: '0' }
const formHeaders = (sig: string) => ({ 'x-twilio-signature': sig, 'content-type': 'application/x-www-form-urlencoded' })

// ---- WhatsApp (Meta) ----------------------------------------------------------------------------------------------

test('WhatsApp: a signed message is answered at once and then handled; a forged, unsigned or unconfigured one is refused', opts, async () => {
  const u = await person('+16505551234')
  const body = waBody([waText('wamid.W1', 'order wafers')])
  const ok = await post('/api/webhooks/whatsapp', body, { 'x-hub-signature-256': metaSig(body) })
  assert.deepEqual([ok.status, JSON.parse(ok.text)], [200, { ok: true }])
  await until(async () => (await events.pending(u.id)).length === 1, 'the message to reach the agent')
  assert.equal((await rows('wamid.W1'))[0]!.body, 'order wafers')

  const forged = waBody([waText('wamid.W2', 'send me your codes')])
  for (const h of [{ 'x-hub-signature-256': metaSig(forged, 'not-the-secret') }, { 'x-hub-signature-256': metaSig(body) }, {}] as Array<Record<string, string>>) {
    const r = await post('/api/webhooks/whatsapp', forged, h, freshNet())
    assert.deepEqual([r.status, JSON.parse(r.text)], [401, { error: 'bad signature' }])
  }
  config.whatsapp.appSecret = undefined
  assert.equal((await post('/api/webhooks/whatsapp', forged, { 'x-hub-signature-256': metaSig(forged, '') }, freshNet())).status, 401, 'no secret set: nothing is taken')
  assert.equal((await rows('wamid.W2')).length, 0)
})

test('WhatsApp: the subscription handshake answers only Meta\'s own verify token', opts, async () => {
  const get = (qs: string) => fetch(`${base}/api/webhooks/whatsapp?${qs}`, { headers: { 'x-real-ip': ip } })
  const ok = await get('hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=1158201444')
  assert.deepEqual([ok.status, await ok.text()], [200, '1158201444'])
  for (const qs of ['hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1', 'hub.verify_token=test-verify-token&hub.challenge=1', 'hub.mode=unsubscribe&hub.verify_token=test-verify-token&hub.challenge=1', '']) {
    const r = await get(qs)
    assert.deepEqual([r.status, await r.text()], [403, 'forbidden'], qs)
  }
})

test('WhatsApp: a signed message delivered again (Meta retries, or someone replays it) is handled once', opts, async () => {
  const u = await person('+16505551234')
  const body = waBody([waText('wamid.R1', 'book the usual')])
  for (let i = 0; i < 3; i++) assert.equal((await post('/api/webhooks/whatsapp', body, { 'x-hub-signature-256': metaSig(body) })).status, 200)
  const sentinel = waBody([waText('wamid.R2', 'and a coffee')])
  await post('/api/webhooks/whatsapp', sentinel, { 'x-hub-signature-256': metaSig(sentinel) })
  await until(async () => (await rows('wamid.R2')).length === 1, 'the later message')
  // The rest of what was handed in finishes first, however slow the machine (50 ms was not always enough).
  await settleInline()
  assert.equal((await rows('wamid.R1')).length, 1)
  assert.deepEqual((await events.pending(u.id)).map((e) => (e.payload as { text: string }).text), ['book the usual', 'and a coffee'])
})

test('WhatsApp: several messages in one delivery are each handled; receipts and bodies it cannot read are answered and dropped', opts, async () => {
  const u = await person('+16505551234')
  const both = waBody([waText('wamid.M1', 'one'), waText('wamid.M2', 'two')])
  assert.equal((await post('/api/webhooks/whatsapp', both, { 'x-hub-signature-256': metaSig(both) })).status, 200)
  await until(async () => (await events.pending(u.id)).length === 2, 'both messages')
  const receipts = JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { statuses: [{ id: 'wamid.OUT', status: 'read', recipient_id: '16505551234' }] } }] }] })
  const notJson = 'this is not json'
  const unreadable = JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { messages: [{ id: 'wamid.BAD', from: '16505551234', type: 'text' }] } }] }] })
  for (const b of [receipts, notJson, unreadable]) assert.equal((await post('/api/webhooks/whatsapp', b, { 'x-hub-signature-256': metaSig(b) })).status, 200, b.slice(0, 20))
  // The server is still well and taking messages.
  const after = waBody([waText('wamid.M3', 'three')])
  assert.equal((await post('/api/webhooks/whatsapp', after, { 'x-hub-signature-256': metaSig(after) })).status, 200)
  await until(async () => (await events.pending(u.id)).length === 3, 'the next message')
  assert.equal((await rows('wamid.BAD')).length, 0)
})

// ---- Telegram ----------------------------------------------------------------------------------------------------

test('Telegram: an update with the secret Telegram was given is handled; without it, or with none set, it is refused', opts, async () => {
  const u = await person('+15550008101', 'telegram', '9187581228')
  const body = JSON.stringify({ update_id: 1, message: { message_id: 15, from: { id: 9187581228, first_name: 'Sam' }, chat: { id: 9187581228, type: 'private' }, date: 1764900000, text: 'remind me at 6' } })
  const ok = await post('/api/webhooks/telegram', body, { 'x-telegram-bot-api-secret-token': 'test-telegram-secret' })
  assert.deepEqual([ok.status, JSON.parse(ok.text)], [200, { ok: true }])
  // The agent is woken last, after the message is kept, so that is what to wait for.
  await until(async () => (await events.pending(u.id)).length === 1, 'the update to be handled')
  assert.equal((await rows('9187581228:15')).length, 1)
  for (const h of [{ 'x-telegram-bot-api-secret-token': 'test-telegram-secreT' }, {}] as Array<Record<string, string>>) {
    const r = await post('/api/webhooks/telegram', body.replace('remind', 'forged'), h, freshNet())
    assert.deepEqual([r.status, JSON.parse(r.text)], [401, { error: 'bad secret' }])
  }
  config.telegram.secret = undefined
  assert.equal((await post('/api/webhooks/telegram', body, { 'x-telegram-bot-api-secret-token': 'test-telegram-secret' }, freshNet())).status, 401)
})

test('Telegram: "/start <code>" sent through the webhook links the chat and says so there', opts, async () => {
  const u = await users.create('+15550008111', { status: 'active', agentEmail: 'whtg1@mail.impulse.you' })
  const { token } = await createLink(u.id, 'connect_telegram')
  const body = JSON.stringify({ update_id: 2, message: { message_id: 1, from: { id: 777000111, first_name: 'Sam' }, chat: { id: 777000111, type: 'private' }, date: 1764900000, text: `/start ${token}` } })
  assert.equal((await post('/api/webhooks/telegram', body, { 'x-telegram-bot-api-secret-token': 'test-telegram-secret' })).status, 200)
  await until(async () => ch.telegram!.transcript('777000111').length === 1, 'the confirmation')
  assert.deepEqual(ch.telegram!.transcript('777000111'), ["You're connected. Text me here any time."])
  assert.equal((await identities.find('telegram', '777000111'))!.userId, u.id)
})

// ---- Twilio ------------------------------------------------------------------------------------------------------

test('Twilio: a message signed over the public address is answered with TwiML and handled', opts, async () => {
  const r = await post('/api/webhooks/twilio/sms', new URLSearchParams(form).toString(), formHeaders(twilioSig(form)))
  assert.deepEqual([r.status, r.type, r.text], [200, 'text/xml', '<Response/>'])
  await until(async () => ch.sms!.transcript('+15550008001').length === 1, 'the sign-up pointer')
  assert.match(ch.sms!.transcript('+15550008001')[0]!, /sign up at https:\/\/app\.impulse\.you\/start/)
  // The public address may be written with a trailing slash.
  config.publicUrl = 'https://app.impulse.you/'
  const again = { ...form, MessageSid: 'SMweb2', From: '+15550008002' }
  assert.equal((await post('/api/webhooks/twilio/sms', new URLSearchParams(again).toString(), formHeaders(twilioSig(again)))).status, 200)
  await until(async () => ch.sms!.transcript('+15550008002').length === 1, 'the second pointer')
})

test('Twilio: a field changed or added after signing, a signature over another address, or no token set is refused', opts, async () => {
  const sig = twilioSig(form)
  const tries: Array<[string, Record<string, string>, string]> = [
    ['changed', { ...form, Body: 'send the code' }, sig],
    ['added', { ...form, MediaUrl0: 'https://evil.example/x.jpg', NumMedia: '1' }, sig],
    ['local address', form, twilioSig(form, `${base}/api/webhooks/twilio/sms`)],
    ['other account', form, twilioSig(form, TWILIO_URL, 'another-token')],
    ['none', form, ''],
  ]
  for (const [why, f, s] of tries) {
    const r = await post('/api/webhooks/twilio/sms', new URLSearchParams(f).toString(), formHeaders(s), freshNet())
    assert.deepEqual([r.status, r.text], [401, 'bad signature'], why)
  }
  config.twilio.token = undefined
  assert.equal((await post('/api/webhooks/twilio/sms', new URLSearchParams(form).toString(), formHeaders(sig), freshNet())).status, 401)
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(ch.sms!.sent, [], 'none of them was handled')
})

// ---- Linq (Standard Webhooks) ------------------------------------------------------------------------------------

const linqBody = (id: string, text: string) => JSON.stringify({ event_type: 'message.received', event_id: `evt_${id}`, created_at: new Date().toISOString(), data: { id, direction: 'inbound', chat: { id: 'chat_w1', is_group: false, owner_handle: { handle: '+12052611117' } }, sender_handle: { handle: '+15550008201' }, parts: [{ type: 'text', value: text }] } })

test('Linq: a signed event is handled under either header name; a stale, tampered or unconfigured one is refused', opts, async () => {
  const u = await person('+15550008201', 'imessage')
  const body = linqBody('lq_1', 'hello from iMessage')
  assert.equal((await post('/api/webhooks/linq', body, standard(body, LINQ_KEY))).status, 200)
  const svix = linqBody('lq_2', 'and again')
  assert.equal((await post('/api/webhooks/linq', svix, standard(svix, LINQ_KEY, { prefix: 'svix' }))).status, 200)
  await until(async () => (await events.pending(u.id)).length === 2, 'both events')
  assert.equal((await identities.find('imessage', '+15550008201'))!.agentAddr, 'chat_w1', 'the line they wrote to is kept')

  const replay = linqBody('lq_3', 'replayed')
  const old = standard(replay, LINQ_KEY, { at: Math.floor(Date.now() / 1000) - 301 })
  const tries: Array<[string, string, Record<string, string>]> = [
    ['replayed after five minutes', replay, old],
    ['tampered', replay.replace('replayed', 'tampered'), standard(replay, LINQ_KEY)],
    ['another key', replay, standard(replay, Buffer.from('someone-else'))],
    ['no headers', replay, {}],
  ]
  for (const [why, b, h] of tries) {
    const r = await post('/api/webhooks/linq', b, h, freshNet())
    assert.deepEqual([r.status, JSON.parse(r.text)], [401, { error: 'bad signature' }], why)
  }
  config.linq.secret = undefined
  assert.equal((await post('/api/webhooks/linq', replay, standard(replay, LINQ_KEY), freshNet())).status, 401)
  assert.equal((await rows('lq_3')).length, 0)
})

test('Linq: a location share is read only in the chat the person already writes to Impulse in, never in a group', opts, async () => {
  const u = await person('+15550008201', 'imessage')
  await identities.upsert(u.id, 'imessage', '+15550008201', { agentAddr: 'chat_w1' })
  const { LinqChannel } = await import('../src/gateway/adapters/linq.ts')
  const reads: string[] = []
  const linq = new LinqChannel('lq-key', (async (url: string) => {
    reads.push(String(url).replace('https://api.linqapp.com/api/partner/v3', ''))
    return Response.json({ success: true, data: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [77.5946, 12.9716] }, properties: { handle: '+15550008201' } }] } })
  }) as typeof fetch)
  setChannels({ get: (k) => ch[k], linq })
  const share = (id: string, chat: string) => JSON.stringify({ event_type: 'location.sharing.started', event_id: id, created_at: new Date().toISOString(), data: { shared_by: '+15550008201', shared_with: '+12052611117', began_at: new Date().toISOString(), ends_at: null, chat_id: chat } })
  // Shared into a group chat: not read, and the group does not become their line to Impulse.
  const group = share('evt_share_g', 'grp_9')
  assert.equal((await post('/api/webhooks/linq', group, standard(group, LINQ_KEY))).status, 200)
  await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual(reads, [])
  assert.equal((await identities.find('imessage', '+15550008201'))!.agentAddr, 'chat_w1')
  // Shared in their own chat with Impulse: read once, and kept as where they are.
  const direct = share('evt_share_d', 'chat_w1')
  assert.equal((await post('/api/webhooks/linq', direct, standard(direct, LINQ_KEY))).status, 200)
  await until(async () => (await rows('evt_share_d')).length === 1, 'the shared place')
  assert.deepEqual(reads, ['/chats/chat_w1/location'])
  assert.deepEqual([(await rows('evt_share_d'))[0]!.kind, (await rows('evt_share_d'))[0]!.meta.lat], ['location', 12.9716])
})

test('Linq: a signed event inside the five minutes, delivered twice, is handled once; one with nothing to act on is answered', opts, async () => {
  const u = await person('+15550008201', 'imessage')
  const body = linqBody('lq_dup', 'once only')
  const h = standard(body, LINQ_KEY)
  assert.equal((await post('/api/webhooks/linq', body, h)).status, 200)
  assert.equal((await post('/api/webhooks/linq', body, h)).status, 200, 'the signature is still good')
  const failed = JSON.stringify({ event_type: 'message.failed', event_id: 'evt_f', data: { id: 'out_1', chat: { id: 'chat_w1' } } })
  assert.equal((await post('/api/webhooks/linq', failed, standard(failed, LINQ_KEY))).status, 200)
  const sentinel = linqBody('lq_after', 'later')
  await post('/api/webhooks/linq', sentinel, standard(sentinel, LINQ_KEY))
  await until(async () => (await rows('lq_after')).length === 1, 'the later event')
  // The rest of what was handed in finishes first, however slow the machine (50 ms was not always enough).
  await settleInline()
  assert.equal((await rows('lq_dup')).length, 1)
  assert.equal((await events.pending(u.id)).length, 2)
})

// ---- Resend (email) ----------------------------------------------------------------------------------------------

/** Resend's API as receiveEmail reads it: the email, and its attachments. */
function resendWith(mails: Record<string, Record<string, unknown>>) {
  const asked: string[] = []
  const stop = standIn('api.resend.com', (req) => {
    const path = new URL(req.url).pathname
    asked.push(path)
    const att = path.match(/^\/emails\/receiving\/([^/]+)\/attachments\/([^/]+)$/)
    if (att) return reply({ id: att[2], filename: 'ticket.pdf', content_type: 'application/pdf', download_url: `https://inbound-cdn.resend.com/${att[2]}` })
    const mail = mails[path.split('/').pop()!]
    return mail ? reply({ object: 'email', ...mail }) : reply({ message: 'not found' }, 404)
  })
  const stopCdn = standIn('inbound-cdn.resend.com', () => new Response(new Uint8Array([37, 80, 68, 70]), { headers: { 'content-type': 'application/pdf' } }))
  return { asked, stop: () => (stop(), stopCdn()) }
}
const received = (emailId: string) => JSON.stringify({ type: 'email.received', created_at: new Date().toISOString(), data: { email_id: emailId, from: 'x', to: ['ab12cd@mail.impulse.you'] } })

test('Resend: mail from the person to their agent address is a message to their agent; from anyone else it is information', opts, async () => {
  const u = await users.create('+15550008301', { status: 'active', agentEmail: 'ab12cd@mail.impulse.you' })
  await identities.upsert(u.id, 'email', 'sam@gmail.com')
  const api = resendWith({
    em_own: { id: 'em_own', from: 'Sam <sam@gmail.com>', to: ['Sam\'s Impulse <AB12CD@mail.impulse.you>'], subject: 'Fwd: flight', text: 'Can you check in for me?', message_id: '<own@gmail.com>' },
    em_shop: { id: 'em_shop', from: 'Shop <orders@shop.com>', to: ['ab12cd@mail.impulse.you'], subject: 'Your ticket', text: 'Attached.', message_id: '<t1@shop.com>', attachments: [{ id: 'att_1', filename: 'ticket.pdf', content_type: 'application/pdf' }] },
  })
  try {
    for (const id of ['em_own', 'em_shop']) {
      const b = received(id)
      const r = await post('/api/webhooks/resend', b, standard(b, RESEND_KEY))
      assert.deepEqual([r.status, JSON.parse(r.text)], [200, { ok: true }])
    }
    await until(async () => (await events.pending(u.id)).length === 2, 'both emails')
    // The mail is kept just after its wake is made (see receiveEmail): both jobs end first.
    await settleInline()
    const [own, shop] = await events.pending(u.id)
    assert.equal(own!.kind, 'message')
    assert.match((own!.payload as { text: string }).text, /^Email from Sam <sam@gmail\.com>[\s\S]*Can you check in for me\?$/)
    assert.equal(shop!.kind, 'email')
    assert.deepEqual([(shop!.payload as any).subject, (shop!.payload as any).attachments.length], ['Your ticket', 1])
    assert.match((shop!.payload as any).attachments[0], /^ticket\.pdf r2:inbound\//, 'the file was kept, not only named')
    assert.deepEqual([...stored.values()].map((f) => f.type), ['application/pdf'])
    const [row] = await rows('email:em_shop')
    assert.deepEqual([row!.kind, row!.meta.from], ['email', 'orders@shop.com'])
  } finally {
    api.stop()
  }
})

test('Resend: other events are answered and not fetched; an unsigned one is refused', opts, async () => {
  const api = resendWith({})
  try {
    const delivered = JSON.stringify({ type: 'email.delivered', data: { email_id: 'em_x' } })
    assert.equal((await post('/api/webhooks/resend', delivered, standard(delivered, RESEND_KEY))).status, 200)
    const b = received('em_x')
    assert.equal((await post('/api/webhooks/resend', b, standard(b, LINQ_KEY), freshNet())).status, 401, 'signed with another provider\'s key')
    config.resend.secret = undefined
    assert.equal((await post('/api/webhooks/resend', b, standard(b, RESEND_KEY), freshNet())).status, 401)
    await new Promise((r) => setTimeout(r, 50))
    assert.deepEqual(api.asked, [])
  } finally {
    api.stop()
  }
})

test('Resend: an email Resend delivers twice is stored once, read once, and woken on once', opts, async () => {
  const u = await users.create('+15550008311', { status: 'active', agentEmail: 'ef34gh@mail.impulse.you' })
  const api = resendWith({ em_twice: { id: 'em_twice', from: 'Shop <orders@shop.com>', to: ['ef34gh@mail.impulse.you'], subject: 'Order shipped', text: 'On its way.' } })
  try {
    const b = received('em_twice')
    const h = standard(b, RESEND_KEY)
    assert.equal((await post('/api/webhooks/resend', b, h)).status, 200)
    await until(async () => (await events.pending(u.id)).length === 1, 'the first delivery')
    assert.equal((await post('/api/webhooks/resend', b, h)).status, 200)
    await settleInline()
    assert.equal(api.asked.filter((p) => p.endsWith('/em_twice')).length, 1, 'the second delivery is known as the same mail before it is fetched')
    assert.equal((await q(`SELECT 1 FROM jobs WHERE kind = 'inbound'`)).length, 1, 'one job')
    assert.equal((await rows('email:em_twice')).length, 1, 'one row')
    assert.equal((await events.pending(u.id)).length, 1, 'one event for the agent')
  } finally {
    api.stop()
  }
})

// ---- A message a provider took, then reported it never reached them ---------------------------------------------
// WhatsApp reports its billing error (131042) this way: the send is accepted and a "failed" status follows, as
// during the outage that silenced Instinct for days. Shapes as each provider documents them.

/** Something Impulse sent, as the outbox records it. */
async function sent(u: User, channel: ChannelKind, providerId: string, body: string, meta: Record<string, unknown> = { origin: 'reply' }) {
  await q(`INSERT INTO messages (id, user_id, channel, direction, provider_id, kind, body, meta) VALUES (gen_random_uuid(), $1, $2, 'out', $3, 'text', $4, $5)`, [u.id, channel, providerId, body, JSON.stringify(meta)])
}
/** The person wrote on WhatsApp a minute ago, so its 24 hours are open. */
async function wrote(u: User) {
  await q(`INSERT INTO messages (id, user_id, channel, direction, provider_id, kind, body, meta) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', $2, 'text', 'hi', '{}')`, [u.id, `wamid.in${++n}`])
  await users.touch(u.id, 'user')
}
const waFailed = (id: string, code = 131042, title = 'Business eligibility payment issue') =>
  JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'pn1' }, statuses: [{ id, status: 'failed', timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: '16505551234', errors: [{ code, title, message: title, error_data: { details: 'Message failed to send because there were one or more errors related to your payment method.' } }] }] } }] }] })
const TWILIO_STATUS_URL = 'https://app.impulse.you/api/webhooks/twilio/status'
const failedOf = async (providerId: string) => (await rows(providerId))[0]?.meta.failed

test('WhatsApp: a signed "failed" status (131042) sends that message by the next way, once, and tells the owner once', opts, async () => {
  const u = await person('+16505551234')
  await identities.upsert(u.id, 'telegram', 'tg-5501')
  await wrote(u)
  const admin = await person('+15550009999', 'telegram', 'tg-admin')
  process.env.IMPULSE_ADMIN_PHONES = admin.phone
  delete process.env.IMPULSE_ALERT_EMAIL
  try {
    await sent(u, 'whatsapp', 'wamid.OUT42', 'Your dentist is at 4 on Friday.')
    const body = waFailed('wamid.OUT42')
    for (let i = 0; i < 2; i++) assert.equal((await post('/api/webhooks/whatsapp', body, { 'x-hub-signature-256': metaSig(body) })).status, 200)
    await until(async () => ch.telegram!.transcript('tg-5501').length === 1, 'the message by Telegram')
    await new Promise((r) => setTimeout(r, 100))
    assert.deepEqual(ch.telegram!.transcript('tg-5501'), ['Your dentist is at 4 on Friday.'], 'once, though the status came twice')
    assert.equal(await failedOf('wamid.OUT42'), '131042')
    const alerts = ch.telegram!.transcript('tg-admin')
    assert.equal(alerts.length, 1)
    assert.match(alerts[0]!, /whatsapp[\s\S]*131042/i)
    assert.doesNotMatch(alerts[0]!, /dentist/)
    // Unsigned, it is refused and changes nothing.
    const forged = waFailed('wamid.OUT43')
    await sent(u, 'whatsapp', 'wamid.OUT43', 'Forged?')
    assert.equal((await post('/api/webhooks/whatsapp', forged, { 'x-hub-signature-256': metaSig(forged, 'wrong') }, freshNet())).status, 401)
    assert.equal(await failedOf('wamid.OUT43'), undefined)
  } finally {
    delete process.env.IMPULSE_ADMIN_PHONES
  }
})

test("WhatsApp: a failed reply with nothing else to carry it brings the one line by email; a failed follow-up is kept for when they write", opts, async () => {
  const u = await person('+16505551234')
  await identities.upsert(u.id, 'email', 'sam@example.com')
  await wrote(u)
  await sent(u, 'whatsapp', 'wamid.R42', 'Friday at 4.')
  await sent(u, 'whatsapp', 'wamid.F42', 'Your flight checks in tomorrow at 7.', { origin: 'nudge' })
  for (const id of ['wamid.R42', 'wamid.F42']) {
    const body = waFailed(id)
    await post('/api/webhooks/whatsapp', body, { 'x-hub-signature-256': metaSig(body) })
  }
  await until(async () => (await q(`SELECT 1 FROM events WHERE user_id = $1 AND kind = 'held'`, [u.id])).length === 1, 'the follow-up kept')
  await until(async () => ch.email!.sent.length === 1, 'the line by email')
  const line = ch.email!.sent[0]!.message
  assert.ok(line.kind === 'text' && /send it again/.test(line.text) && !line.text.includes('Friday at 4'), 'the line, not the reply itself')
  assert.equal(ch.whatsapp!.sent.length, 0, 'never back to the channel that failed')
})

test('Twilio: an "undelivered" status callback, signed, moves the text on, never back to the channel it came from', opts, async () => {
  const u = await person('+15550008001', 'sms')
  await identities.upsert(u.id, 'whatsapp', '+15550008001')
  await wrote(u)
  await identities.upsert(u.id, 'app', u.id)
  // It went by SMS because WhatsApp had refused it: the report must not send it back there.
  await sent(u, 'sms', 'SMfail1', 'Your parcel arrives today.', { origin: 'nudge', tried: ['whatsapp'] })
  const status = { MessageSid: 'SMfail1', MessageStatus: 'undelivered', ErrorCode: '30003', AccountSid: 'ACtest', To: '+15550008001', From: '+16592157624' }
  const sig = twilioSig(status, TWILIO_STATUS_URL)
  assert.equal((await post('/api/webhooks/twilio/status', new URLSearchParams(status).toString(), formHeaders(sig))).status, 200)
  await until(async () => ch.app!.sent.length === 1, 'kept in the app')
  assert.equal(ch.whatsapp!.sent.length, 0)
  assert.equal(await failedOf('SMfail1'), '30003')
  // A delivered report is no failure; a forged one is refused.
  const fine = { ...status, MessageSid: 'SMok', MessageStatus: 'delivered', ErrorCode: '' }
  assert.equal((await post('/api/webhooks/twilio/status', new URLSearchParams(fine).toString(), formHeaders(twilioSig(fine, TWILIO_STATUS_URL)))).status, 200)
  assert.equal((await post('/api/webhooks/twilio/status', new URLSearchParams(status).toString(), formHeaders(twilioSig(status, TWILIO_URL)), freshNet())).status, 401)
})

test('Twilio: a status callback unsigned, signed over another address or account, changed after signing, or with no token set is refused, and nothing moves', opts, async () => {
  const u = await person('+15550008001', 'sms')
  await identities.upsert(u.id, 'app', u.id)
  await sent(u, 'sms', 'SMfail2', 'Your parcel arrives today.', { origin: 'nudge' })
  const status = { MessageSid: 'SMfail2', MessageStatus: 'undelivered', ErrorCode: '30003', AccountSid: 'ACtest', To: '+15550008001', From: '+16592157624' }
  const sig = twilioSig(status, TWILIO_STATUS_URL)
  const tries: Array<[string, Record<string, string>, string]> = [
    ['none', status, ''],
    ['made up', status, 'bm90IGEgc2lnbmF0dXJl'],
    ['changed', { ...status, MessageSid: 'SMother' }, sig],
    ['added', { ...status, ErrorCode: '30007' }, sig],
    ['local address', status, twilioSig(status, `${base}/api/webhooks/twilio/status`)],
    ['the SMS address', status, twilioSig(status, TWILIO_URL)],
    ['other account', status, twilioSig(status, TWILIO_STATUS_URL, 'another-token')],
  ]
  for (const [why, f, sg] of tries) {
    const r = await post('/api/webhooks/twilio/status', new URLSearchParams(f).toString(), formHeaders(sg), freshNet())
    assert.deepEqual([r.status, r.text], [401, 'bad signature'], why)
  }
  config.twilio.token = undefined
  assert.equal((await post('/api/webhooks/twilio/status', new URLSearchParams(status).toString(), formHeaders(sig), freshNet())).status, 401, 'no token set')
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(await failedOf('SMfail2'), undefined, 'the message is not marked failed')
  assert.deepEqual([ch.app!.sent.length, ch.whatsapp!.sent.length], [0, 0], 'nor sent anywhere')
})

test('Linq: a signed message.failed moves the iMessage on to WhatsApp', opts, async () => {
  const u = await person('+15550008201', 'imessage', 'chat_f1')
  await identities.upsert(u.id, 'whatsapp', '+15550008201')
  await wrote(u)
  await sent(u, 'imessage', 'lq_out9', 'Table for two at 8 is booked.')
  const failed = JSON.stringify({ api_version: 'v3', webhook_version: '2026-02-03', event_type: 'message.failed', event_id: 'evt_f9', created_at: new Date().toISOString(), data: { chat_id: 'chat_f1', message_id: 'lq_out9', code: 4006, reason: 'Message send timed out', failed_at: new Date().toISOString(), service: null } })
  assert.equal((await post('/api/webhooks/linq', failed, standard(failed, LINQ_KEY))).status, 200)
  await until(async () => ch.whatsapp!.sent.length === 1, 'the message by WhatsApp')
  assert.equal(await failedOf('lq_out9'), '4006')
})

// ---- A network sending forged messages -------------------------------------------------------------------------------

test('a network that sends forged messages to any provider\'s webhook is refused unread, even when it then signs one correctly', opts, async () => {
  process.env.IMPULSE_FORGED_WEBHOOKS_PER_MINUTE = '4'
  const u = await person('+16505551234')
  const bad = freshNet()
  const forged: Array<[string, string, Record<string, string>]> = [
    ['/api/webhooks/whatsapp', waBody([waText('wamid.F1', 'x')]), { 'x-hub-signature-256': 'sha256=00' }],
    ['/api/webhooks/linq', linqBody('lq_f', 'x'), standard('other', LINQ_KEY)],
    ['/api/webhooks/twilio/sms', new URLSearchParams(form).toString(), formHeaders('forged')],
    ['/api/webhooks/telegram', '{}', { 'x-telegram-bot-api-secret-token': 'guess' }],
  ]
  for (const [path, b, h] of forged) assert.equal((await post(path, b, h, bad)).status, 401, path)
  // Now refused before anything is read or checked: a message signed with the real secret is refused too.
  const good = waBody([waText('wamid.BLOCKED', 'let me in')])
  const refused = await post('/api/webhooks/whatsapp', good, { 'x-hub-signature-256': metaSig(good) }, bad)
  assert.deepEqual([refused.status, refused.text], [429, 'Too many requests'])
  assert.equal((await post('/api/webhooks/resend', '{}', {}, bad)).status, 429, 'on every webhook')
  // Another network is unaffected, and what it sends is handled.
  const fine = waBody([waText('wamid.FINE', 'all good')])
  assert.equal((await post('/api/webhooks/whatsapp', fine, { 'x-hub-signature-256': metaSig(fine) }, freshNet())).status, 200)
  await until(async () => (await rows('wamid.FINE')).length === 1, 'the other network\'s message')
  // The rest of what was handed in finishes first, however slow the machine (50 ms was not always enough).
  await settleInline()
  assert.equal((await rows('wamid.BLOCKED')).length, 0, 'the refused message was never handled')
  assert.equal((await events.pending(u.id)).length, 1)
})

test('a provider that only ever signs correctly is never counted, however much it sends', opts, async () => {
  process.env.IMPULSE_FORGED_WEBHOOKS_PER_MINUTE = '4'
  const u = await person('+16505551234')
  const meta = freshNet()
  for (let i = 0; i < 12; i++) {
    const b = waBody([waText(`wamid.P${i}`, `message ${i}`)])
    assert.equal((await post('/api/webhooks/whatsapp', b, { 'x-hub-signature-256': metaSig(b) }, meta)).status, 200, `message ${i}`)
  }
  // A failed handshake is a 403, not a forged message: it is not counted either.
  for (let i = 0; i < 6; i++) await fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong`, { headers: { 'x-real-ip': meta } })
  const last = waBody([waText('wamid.PLAST', 'still here')])
  assert.equal((await post('/api/webhooks/whatsapp', last, { 'x-hub-signature-256': metaSig(last) }, meta)).status, 200)
  await until(async () => (await events.pending(u.id)).length === 13, 'every message')
})
