// Notifications to the iPhone app (issue #392), through Apple's push service (APNs) straight from the server, as
// Firebase serves the Android app. Apple is never called here: a stand-in HTTP/2 server takes Apple's place, so the
// sender the server really uses is the one tested, with its signed token, its headers and what Apple answers.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Http2Server, type IncomingHttpHeaders } from 'node:http2'
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { api, hasDb, opts, person, q, start, stop, wipe } from './helpers/chat.ts'
import { config } from '../src/config.ts'
import { apnsOn, forgetApnsToken, sendToIphone } from '../src/web/apns.ts'
import { hasPush, notify } from '../src/web/push.ts'

const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const KEY = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string

interface Asked { host: 'production' | 'sandbox'; path: string; headers: IncomingHttpHeaders; body: Record<string, any> }
const asked: Asked[] = []
/** What Apple answers next: a status and its reason, per call, for each of its two addresses. */
let reply: (a: Asked, n: number) => { status: number; reason?: string } = () => ({ status: 200 })

let production: Http2Server
let sandbox: Http2Server
const serve = (host: Asked['host']) =>
  createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const a = { host, path: req.url, headers: req.headers, body: JSON.parse(raw || '{}') }
      asked.push(a)
      const r = reply(a, asked.length)
      res.writeHead(r.status, { 'content-type': 'application/json', 'apns-id': 'test-id' })
      res.end(r.reason ? JSON.stringify({ reason: r.reason }) : '')
    })
  })
const address = (s: Http2Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`

before(async () => {
  production = serve('production')
  sandbox = serve('sandbox')
  await Promise.all([new Promise<void>((r) => production.listen(0, r)), new Promise<void>((r) => sandbox.listen(0, r))])
  process.env.IMPULSE_APNS_RETRY_MS = '1'
  await start()
})
beforeEach(async () => {
  Object.assign(config.apns, { key: KEY, keyId: 'ABC123DEFG', teamId: 'TEAM123456', topic: 'you.impulse.app', host: address(production), sandboxHost: address(sandbox) })
  config.fcm.serviceAccountKey = undefined
  asked.length = 0
  forgetApnsToken()
  reply = () => ({ status: 200 })
  if (hasDb) await wipe()
})
after(async () => {
  delete process.env.IMPULSE_APNS_RETRY_MS
  Object.assign(config.apns, { key: undefined, keyId: undefined, teamId: undefined, host: undefined, sandboxHost: undefined })
  production.close()
  sandbox.close()
  await stop()
})

/** An iPhone's device token, as the app gets it: 64 hex characters. */
const iphoneToken = () => Array.from({ length: 64 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')
const note = { title: 'Impulse', body: 'Your table is booked.', tag: 'impulse', url: '/chat' }

/** The signed token Apple is shown, checked as Apple checks it: ES256 by the key, with the team and key named. */
function checked(authorization: string | string[] | undefined) {
  const [, jwt] = String(authorization).split(' ')
  const [h, p, s] = jwt!.split('.')
  const header = JSON.parse(Buffer.from(h!, 'base64url').toString())
  const claims = JSON.parse(Buffer.from(p!, 'base64url').toString())
  const good = verify('sha256', Buffer.from(`${h}.${p}`), { key: createPublicKey(KEY), dsaEncoding: 'ieee-p1363' }, Buffer.from(s!, 'base64url'))
  return { header, claims, good, jwt: jwt! }
}

// ---- The sender ----------------------------------------------------------------------------------------------

test('a notification goes to Apple as it asks for one: a signed token, the app named, an alert that replaces the last', async () => {
  const device = iphoneToken()
  assert.equal(await sendToIphone(device, { ...note, badge: 3 }), 'sent')
  const [a] = asked
  assert.equal(a!.host, 'production')
  assert.equal(a!.path, `/3/device/${device}`)
  assert.equal(a!.headers['apns-topic'], 'you.impulse.app')
  assert.equal(a!.headers['apns-push-type'], 'alert')
  assert.equal(a!.headers['apns-priority'], '10')
  assert.equal(a!.headers['apns-collapse-id'], 'impulse', 'the same chat replaces its last notification, as on Android')
  assert.ok(Number(a!.headers['apns-expiration']) > Date.now() / 1000, 'kept for a phone that is off for a while')
  assert.deepEqual(a!.body, { aps: { alert: { title: 'Impulse', body: 'Your table is booked.' }, sound: 'default', badge: 3, 'thread-id': 'impulse' }, url: '/chat' })
  const t = checked(a!.headers.authorization)
  assert.equal(t.good, true, 'signed by the key')
  assert.deepEqual(t.header, { alg: 'ES256', kid: 'ABC123DEFG' })
  assert.equal(t.claims.iss, 'TEAM123456')
  assert.ok(Math.abs(t.claims.iat - Date.now() / 1000) < 60)
})

test('one signed token serves many notifications, as Apple asks, and a new one is made when Apple refuses it', async () => {
  await sendToIphone(iphoneToken(), note)
  await sendToIphone(iphoneToken(), note)
  assert.equal(checked(asked[0]!.headers.authorization).jwt, checked(asked[1]!.headers.authorization).jwt)
  reply = (_a, n) => (n === 3 ? { status: 403, reason: 'ExpiredProviderToken' } : { status: 200 })
  assert.equal(await sendToIphone(iphoneToken(), note), 'failed')
  forgetApnsToken()
  await sendToIphone(iphoneToken(), note)
  assert.equal(asked.length, 4)
})

test('a phone Apple says is no longer there is gone, and only then', async () => {
  reply = () => ({ status: 410, reason: 'Unregistered' })
  assert.equal(await sendToIphone(iphoneToken(), note), 'gone')
  // A message Apple refuses as badly made is ours to fix, and never costs anyone their notifications.
  reply = () => ({ status: 400, reason: 'PayloadTooLarge' })
  assert.equal(await sendToIphone(iphoneToken(), note), 'failed')
})

test("a development build's token is tried at Apple's sandbox once production says it is not one of its own", async () => {
  reply = (a) => (a.host === 'production' ? { status: 400, reason: 'BadDeviceToken' } : { status: 200 })
  assert.equal(await sendToIphone(iphoneToken(), note), 'sent')
  assert.deepEqual(asked.map((a) => a.host), ['production', 'sandbox'])
  asked.length = 0
  reply = () => ({ status: 400, reason: 'BadDeviceToken' })
  assert.equal(await sendToIphone(iphoneToken(), note), 'gone', 'a token neither knows is gone')
  assert.deepEqual(asked.map((a) => a.host), ['production', 'sandbox'])
})

test('a failure that may pass is tried a few times and no more', async () => {
  reply = () => ({ status: 503, reason: 'ServiceUnavailable' })
  assert.equal(await sendToIphone(iphoneToken(), note), 'failed')
  assert.equal(asked.length, 3)
  asked.length = 0
  reply = (_a, n) => (n === 1 ? { status: 429, reason: 'TooManyRequests' } : { status: 200 })
  assert.equal(await sendToIphone(iphoneToken(), note), 'sent')
  assert.equal(asked.length, 2)
})

test('with Apple not set up nothing is sent', async () => {
  config.apns.key = undefined
  assert.equal(apnsOn(), false)
  assert.equal(await sendToIphone(iphoneToken(), note), 'failed')
  assert.equal(asked.length, 0)
})

// ---- Registering and sending -----------------------------------------------------------------------------------

const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

test('an iPhone registers with its platform, and its notifications go to Apple; an older app with none is Android', opts, async () => {
  const { u, token } = await person()
  const device = iphoneToken()
  const r = await api('/api/push/device', undefined, { token: device, platform: 'ios' }, bearer(token))
  assert.equal(r.status, 200, r.text)
  assert.equal(r.data.on, true, 'Apple is set up, so this phone gets notifications')
  assert.deepEqual(await q(`SELECT platform FROM push_devices WHERE token = $1`, [device]), [{ platform: 'ios' }])
  assert.equal(await hasPush(u.id), true)
  assert.equal(await notify(u.id, note), 1)
  assert.equal(asked.length, 1)
  assert.equal(asked[0]!.path, `/3/device/${device}`)
  // An Android phone with Firebase off is told so, and is not counted: the same person's iPhone still is.
  const older = await api('/api/push/device', undefined, { token: `${'a'.repeat(40)}:APA91b${'x'.repeat(40)}` }, bearer(token))
  assert.equal(older.status, 200)
  assert.equal(older.data.on, false, 'Firebase is not set up here')
  assert.deepEqual((await q<{ platform: string }>(`SELECT platform FROM push_devices WHERE user_id = $1 ORDER BY platform`, [u.id])).map((x) => x.platform), ['android', 'ios'])
  assert.equal(await notify(u.id, note), 1, 'only the iPhone is sent to')
  assert.equal((await api('/api/push/device', undefined, { token: iphoneToken(), platform: 'windows' }, bearer(token))).status, 400)
})

test('a phone Apple says is gone is removed, and with Apple not set up an iPhone counts for nothing', opts, async () => {
  const { u, token } = await person()
  await api('/api/push/device', undefined, { token: iphoneToken(), platform: 'ios' }, bearer(token))
  reply = () => ({ status: 410, reason: 'Unregistered' })
  assert.equal(await notify(u.id, note), 0)
  assert.equal((await q(`SELECT 1 FROM push_devices WHERE user_id = $1`, [u.id])).length, 0)
  await api('/api/push/device', undefined, { token: iphoneToken(), platform: 'ios' }, bearer(token))
  config.apns.key = undefined
  assert.equal(await hasPush(u.id), false)
  assert.equal((await api('/api/push/device', undefined, { token: iphoneToken(), platform: 'ios' }, bearer(token))).data.on, false)
})

// ---- Links that open the app ------------------------------------------------------------------------------------

test("Apple is told the iPhone app and this site are one, for the chat's and the invites' links, once the team is known", async () => {
  const empty = await api('/.well-known/apple-app-site-association', undefined)
  assert.equal(empty.status, 200)
  assert.equal(empty.headers.get('content-type')?.startsWith('application/json'), true)
  const saved = config.ios.teamId
  config.ios.teamId = undefined
  try {
    assert.deepEqual((await api('/.well-known/apple-app-site-association', undefined)).data, { applinks: { details: [] } }, 'no team, no app named')
    config.ios.teamId = 'TEAM123456'
    const d = (await api('/.well-known/apple-app-site-association', undefined)).data
    assert.deepEqual(d.applinks.details, [{ appIDs: ['TEAM123456.you.impulse.app'], components: [{ '/': '/chat*' }, { '/': '/c/*' }, { '/': '/invite/*' }] }])
  } finally {
    config.ios.teamId = saved
  }
})
