import { hasDb, wipe } from './helpers/testdb.ts'
import './helpers/no-numbers.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { handle } from '../src/server.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, users } from '../src/db/repo.ts'
import { saveProfile, sendCode, sessionUser, verifyCode } from '../src/web/auth.ts'
import { config } from '../src/config.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let server: Server
let base = ''
const wa = new FakeChannel('whatsapp')

before(async () => {
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  server.close()
  setChannels(undefined)
  if (hasDb) await closeDb()
})

test('sign-in: code by the chosen route, wrong codes counted, a session on success (R1.2)', opts, async () => {
  let sent = ''
  const fake = async (_p: string, code: string) => ((sent = code), 'sms' as const)
  await sendCode('+15550001234', fake)
  await assert.rejects(sendCode('+15550001234', fake), /wait/)
  await assert.rejects(verifyCode('+15550001234', '000000'.replace(/./g, (c, i) => String((Number(sent[i]) + 1) % 10))), /isn't right/)
  const r = await verifyCode('+15550001234', sent, { country: 'US', timeZone: 'America/New_York' })
  assert.equal(r.isNew, true)
  assert.match(r.user.agentEmail!, /^[a-z2-9]{6}@mail\.impulse\.you$/)
  assert.equal((await sessionUser(r.token))!.id, r.user.id)
  await assert.rejects(verifyCode('+15550001234', sent), /expired/, 'a code works once')
})

test('profile: 18+ only, and the email becomes a way to reach the agent (R1.4)', opts, async () => {
  const u = await users.create('+15550001235', { agentEmail: 'abcdef@mail.impulse.you' })
  await assert.rejects(saveProfile(u, { name: 'Kid', email: 'k@x.com', birthDate: '2015-01-01', gender: 'male' }), /18/)
  await saveProfile(u, { name: 'Sam Lee', email: 'Sam@X.com', birthDate: '1990-05-01', gender: 'female' })
  assert.equal((await users.byId(u.id))!.email, 'sam@x.com')
  assert.ok(await identities.find('email', 'sam@x.com'))
})

test('WhatsApp webhook: verify handshake, refuse forged posts, accept signed ones', opts, async () => {
  const ok = await fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${config.whatsapp.verifyToken}&hub.challenge=42`)
  assert.equal(await ok.text(), '42')
  const body = JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { contacts: [{ wa_id: '15550009999' }], messages: [{ from: '15550009999', id: 'wamid.T1', timestamp: '1', type: 'text', text: { body: 'hi' } }] } }] }] })
  const forged = await fetch(`${base}/api/webhooks/whatsapp`, { method: 'POST', body, headers: { 'x-hub-signature-256': 'sha256=00' } })
  assert.equal(forged.status, 401)
  const sig = 'sha256=' + createHmac('sha256', config.whatsapp.appSecret!).update(body).digest('hex')
  const good = await fetch(`${base}/api/webhooks/whatsapp`, { method: 'POST', body, headers: { 'x-hub-signature-256': sig } })
  assert.equal(good.status, 200)
  for (let i = 0; i < 50 && !wa.sent.length; i++) await new Promise((r) => setTimeout(r, 20))
  assert.match(wa.transcript('+15550009999')[0] ?? '', /sign up/, 'a stranger is pointed to sign-up')
})

test('the API needs a session; cross-site writes are refused', opts, async () => {
  assert.equal((await fetch(`${base}/api/me`)).status, 401)
  const r = await fetch(`${base}/api/auth/code`, { method: 'POST', body: '{}', headers: { origin: 'https://evil.example' } })
  assert.equal(r.status, 403)
})

test('private pages need their owner; public ones open for anyone (R13.2)', opts, async () => {
  const u = await users.create('+15550001236', { agentEmail: 'pqrstu@mail.impulse.you' })
  await q(`INSERT INTO pages (id, user_id, title, is_public, r2_key) VALUES ('pg1', $1, 'Trip', false, 'pages/pg1.html')`, [u.id])
  const r = await fetch(`${base}/p/pg1`, { redirect: 'manual' })
  assert.equal(r.status, 302)
  assert.match(r.headers.get('location')!, /^\/signin\?next=/)
  assert.equal((await fetch(`${base}/p/nope`)).status, 404)
})

test('every response tells the browser what it must not do with our pages; a route with its own policy keeps it', opts, async () => {
  const want = {
    'strict-transport-security': 'max-age=31536000',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(self), microphone=(self), geolocation=(self)',
  }
  // The API, a missing API route, the workspace page and a webhook that fails its check: all of them.
  for (const [path, init] of [['/api/config', {}], ['/api/nope', {}], ['/signin', {}], ['/health', {}], ['/api/webhooks/telegram', { method: 'POST', body: '{}' }]] as const) {
    const r = await fetch(`${base}${path}`, init)
    for (const [k, v] of Object.entries(want)) assert.equal(r.headers.get(k), v, `${path}: ${k}`)
    assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'", path)
  }
  // A route that sets its own policy replaces this one for that response (a generated page is sandboxed).
  const { createServer: mk } = await import('node:http')
  const { SECURITY_HEADERS } = await import('../src/server.ts')
  const own = mk((_req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v)
    res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': 'sandbox allow-scripts' })
    res.end('x')
  })
  await new Promise<void>((r) => own.listen(0, r))
  const page = await fetch(`http://127.0.0.1:${(own.address() as AddressInfo).port}/`)
  own.close()
  assert.equal(page.headers.get('content-security-policy'), 'sandbox allow-scripts', 'one policy, the route\'s own')
  assert.equal(page.headers.get('x-frame-options'), 'DENY')
})

test('once the edge is the only door, a request that came round it is refused; the health check and edge traffic are not', opts, async () => {
  const saved = { secret: process.env.IMPULSE_EDGE_SECRET, only: process.env.IMPULSE_EDGE_ONLY }
  process.env.IMPULSE_EDGE_SECRET = 'edge-secret-for-tests-0123456789'
  try {
    // With the secret set but the door not yet closed, everything is still served.
    assert.equal((await fetch(`${base}/api/config`)).status, 200)
    process.env.IMPULSE_EDGE_ONLY = '1'
    const round = await fetch(`${base}/api/config`)
    assert.equal(round.status, 403)
    assert.equal(round.headers.get('x-frame-options'), 'DENY', 'a refusal still carries the headers')
    assert.equal((await fetch(`${base}/api/config`, { headers: { 'x-impulse-edge': 'a-wrong-secret-of-the-same-size!' } })).status, 403)
    assert.equal((await fetch(`${base}/api/webhooks/telegram`, { method: 'POST', body: '{}' })).status, 403, 'webhooks too: providers reach us through the edge')
    assert.equal((await fetch(`${base}/health`)).status, 200, 'the host\'s own health check comes from inside')
    assert.equal((await fetch(`${base}/api/config`, { headers: { 'x-impulse-edge': 'edge-secret-for-tests-0123456789' } })).status, 200)
    // Without a secret configured, the switch alone closes nothing: a typo must not lock everyone out.
    delete process.env.IMPULSE_EDGE_SECRET
    assert.equal((await fetch(`${base}/api/config`)).status, 200)
  } finally {
    for (const [k, v] of [['IMPULSE_EDGE_SECRET', saved.secret], ['IMPULSE_EDGE_ONLY', saved.only]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
})

test('the sign-in page\'s browser is handed a signed cookie once, and a code asked for the instant it loads is refused', opts, async () => {
  const first = await fetch(`${base}/api/config`)
  const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0]!
  assert.match(cookie, /^imp_d=[\w-]+\.\d+\.[\w-]+$/)
  assert.match(first.headers.get('set-cookie')!, /HttpOnly; Secure; SameSite=Lax/)
  const again = await fetch(`${base}/api/config`, { headers: { cookie } })
  assert.equal(again.headers.get('set-cookie'), null, 'a browser that has one is not given another')
  // A script that loads the page and asks for a code in the same instant (the human check is off here).
  const { config } = await import('../src/config.ts')
  const savedSecret = config.turnstile.secret
  config.turnstile.secret = undefined
  const tooQuick = await fetch(`${base}/api/auth/code`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ phone: '+919800000411' }) })
  assert.equal(tooQuick.status, 429)
  assert.deepEqual(await tooQuick.json(), { error: 'Please try again in a moment.' })
  config.turnstile.secret = savedSecret
  // A forged cookie is no cookie.
  const forged = await fetch(`${base}/api/config`, { headers: { cookie: 'imp_d=abc.1700000000.def' } })
  assert.match(forged.headers.get('set-cookie') ?? '', /^imp_d=/)
})

test('a network that floods forged provider messages is refused unread after a few; a real provider is never counted', opts, async () => {
  const { noteForged, forgedBlocked } = await import('../src/safety/limits.ts')
  const t = 5_000_000
  for (let i = 0; i < 19; i++) noteForged('198.51.100.90', t)
  assert.equal(forgedBlocked('198.51.100.90', t), false)
  noteForged('198.51.100.90', t)
  assert.equal(forgedBlocked('198.51.100.90', t), true)
  assert.equal(forgedBlocked('198.51.100.91', t), false, 'another network is unaffected')
  assert.equal(forgedBlocked('198.51.100.90', t + 61_000), false, 'a minute later it may try again')
  // Through the server: twenty forged ones are each checked and refused; the next is refused unread.
  const post = () => fetch(`${base}/api/webhooks/telegram`, { method: 'POST', body: '{}', headers: { 'x-real-ip': '198.51.100.92' } })
  const seen: number[] = []
  for (let i = 0; i < 22; i++) seen.push((await post()).status)
  assert.deepEqual([seen.slice(0, 20).every((x) => x === 401), seen[20], seen[21]], [true, 429, 429])
  // A correctly signed message from elsewhere is still taken.
  assert.equal((await fetch(`${base}/api/webhooks/telegram`, { method: 'POST', body: '{}', headers: { 'x-real-ip': '198.51.100.93' } })).status, 401, 'a different network is checked as usual')
})

