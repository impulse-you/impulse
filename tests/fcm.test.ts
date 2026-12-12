// Notifications to the Android app (issue #348). A browser gets them by web push; the app gets them from Firebase
// Cloud Messaging, through the same door (push.ts notify), so a message alerts whichever of a person's devices are
// not looking at the chat. Google is never called here: its token and messaging addresses are stood in for, so the
// sender the server really uses is the one tested.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { api, hasDb, limited, opts, person, q, start, stop, uuid, wipe } from './helpers/chat.ts'
import { config } from '../src/config.ts'
import { fcmOn, forgetFcmToken } from '../src/web/fcm.ts'
import { hasPush, notify } from '../src/web/push.ts'
import { AppChannel, appReachable } from '../src/gateway/adapters/app.ts'
import { setState } from '../src/web/chatstate.ts'

const KEY = JSON.stringify({ client_email: 'push@impulse-test.iam.gserviceaccount.com', private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: 'https://oauth2.googleapis.com/token', project_id: 'impulse-test' })

type Sent = { url: string; auth: string | null; body: Record<string, any> }
const sent: Sent[] = []
let tokensAsked = 0
/** What Google's messaging answers next, per call. */
let reply: (n: number) => Response = () => Response.json({ name: 'projects/impulse-test/messages/1' })
const real = globalThis.fetch

before(async () => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith('https://oauth2.googleapis.com/')) {
      tokensAsked++
      return Response.json({ access_token: `ya29.test-${tokensAsked}`, expires_in: 3600 })
    }
    if (url.startsWith('https://fcm.googleapis.com/')) {
      sent.push({ url, auth: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) })
      return reply(sent.length)
    }
    return real(input, init)
  }) as typeof fetch
  process.env.IMPULSE_FCM_RETRY_MS = '1'
  await start()
})
beforeEach(async () => {
  config.fcm.serviceAccountKey = KEY
  config.fcm.projectId = undefined
  config.push.publicKey = undefined
  config.push.privateKey = undefined
  sent.length = 0
  tokensAsked = 0
  forgetFcmToken()
  reply = () => Response.json({ name: 'projects/impulse-test/messages/1' })
  if (hasDb) await wipe()
})
after(async () => {
  globalThis.fetch = real
  delete process.env.IMPULSE_FCM_RETRY_MS
  config.fcm.serviceAccountKey = undefined
  await stop()
})

const fcmToken = () => `${uuid().replace(/-/g, '')}:APA91b${'x'.repeat(120)}_-`
const bearer = (token: string) => ({ authorization: `Bearer ${token}` })
const register = (token: string, device = fcmToken()) => api('/api/push/device', undefined, { token: device }, bearer(token)).then((r) => (assert.equal(r.status, 200, r.text), device))
const devices = () => q<{ user_id: string; token: string; platform: string; session_id: string }>(`SELECT user_id, token, platform, session_id FROM push_devices ORDER BY created_at, token`)
const gone = () => Response.json({ error: { code: 404, status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }, { status: 404 })

// ---- Registering a phone ------------------------------------------------------------------------------------

test('a phone is registered by a signed-in person only, with a token of the right shape', opts, async () => {
  assert.equal((await api('/api/push/device', undefined, { token: fcmToken() })).status, 401)
  assert.equal((await api('/api/push/device/remove', undefined, { token: fcmToken() })).status, 401)
  const { u, token } = await person()
  for (const bad of ['', 'short', 'has spaces in it '.repeat(4), 'x'.repeat(5000), 12345, null, `https://evil.example/${'x'.repeat(40)}`]) {
    assert.equal((await api('/api/push/device', undefined, { token: bad }, bearer(token))).status, 400, String(bad).slice(0, 30))
  }
  const device = await register(token)
  const rows = await devices()
  assert.deepEqual(rows.map((r) => [r.user_id, r.token, r.platform]), [[u.id, device, 'android']])
  // The answer says whether notifications can be sent at all, so the app does not say "on" when they are not.
  assert.equal((await api('/api/push/device', undefined, { token: device }, bearer(token))).data.on, true)
  config.fcm.serviceAccountKey = undefined
  assert.equal((await api('/api/push/device', undefined, { token: device }, bearer(token))).data.on, false)
  assert.equal((await devices()).length, 1, 'registering the same phone again adds nothing')
})

test('a phone signed in as someone else since takes its row over, and removing touches only one’s own', opts, async () => {
  const a = await person()
  const b = await person()
  const device = await register(a.token)
  await register(b.token, device)
  assert.deepEqual((await devices()).map((r) => r.user_id), [b.u.id], 'one row for one phone, now the second person’s')
  // The first person cannot remove what is no longer theirs.
  assert.equal((await api('/api/push/device/remove', undefined, { token: device }, bearer(a.token))).status, 200)
  assert.equal((await devices()).length, 1)
  assert.equal((await api('/api/push/device/remove', undefined, { token: device }, bearer(b.token))).status, 200)
  assert.equal((await devices()).length, 0)
})

test('one person has only so many phones registered, the newest kept', opts, async () => {
  const { token } = await person()
  process.env.IMPULSE_PUSH_DEVICES_PER_PERSON = '2'
  try {
    const first = await register(token)
    await q(`UPDATE push_devices SET created_at = now() - interval '2 minutes' WHERE token = $1`, [first])
    const second = await register(token)
    await q(`UPDATE push_devices SET created_at = now() - interval '1 minute' WHERE token = $1`, [second])
    const third = await register(token)
    assert.deepEqual((await devices()).map((r) => r.token).sort(), [second, third].sort())
  } finally {
    delete process.env.IMPULSE_PUSH_DEVICES_PER_PERSON
  }
})

test('signing out of the app ends its notifications, and an account that goes takes its phones with it', opts, async () => {
  const a = await person()
  await register(a.token)
  assert.equal((await api('/api/auth/signout', undefined, {}, bearer(a.token))).status, 200)
  assert.equal((await devices()).length, 0, 'the row goes with the session that made it')
  const b = await person()
  await register(b.token)
  await q(`DELETE FROM users WHERE id = $1`, [b.u.id])
  assert.equal((await devices()).length, 0)
})

// ---- Sending ------------------------------------------------------------------------------------------------

test('a notification goes to each phone through Firebase, as Google asks for it, and one token serves many', opts, async () => {
  const { u, token } = await person()
  const one = await register(token)
  const two = await register(token)
  assert.equal(await notify(u.id, { title: 'Impulse', body: 'Your table is booked for 8.', tag: u.id, url: '/chat' }), 2)
  assert.equal(tokensAsked, 1, 'the access token is asked for once and kept')
  assert.deepEqual(sent.map((s) => s.body.message.token).sort(), [one, two].sort())
  const s = sent[0]!
  assert.equal(s.url, 'https://fcm.googleapis.com/v1/projects/impulse-test/messages:send')
  assert.equal(s.auth, 'Bearer ya29.test-1')
  const m = s.body.message
  assert.deepEqual(m.notification, { title: 'Impulse', body: 'Your table is booked for 8.' })
  assert.equal(m.android.priority, 'HIGH')
  assert.equal(m.android.ttl, '86400s')
  // The same chat's next message replaces this one on the phone, and all of them sit in one channel there.
  assert.deepEqual(m.android.notification, { tag: u.id, channel_id: 'messages' })
  // Where a tap opens. Values are strings: Firebase takes no others.
  assert.deepEqual(m.data, { url: '/chat' })
  // A project named in the settings is the one used, whatever project the key belongs to.
  config.fcm.projectId = 'impulse-prod'
  await notify(u.id, { title: 'Impulse', body: 'Hi' })
  assert.ok(sent.at(-1)!.url.includes('/projects/impulse-prod/'))
  assert.deepEqual(sent.at(-1)!.body.message.data, { url: '/chat' }, 'a notification with no place to open opens the chat')
})

test('a phone Google says is gone is removed and not counted', opts, async () => {
  const { u, token } = await person()
  await register(token)
  reply = gone
  assert.equal(await notify(u.id, { title: 'Impulse', body: 'Hi' }), 0)
  assert.equal((await devices()).length, 0)
  assert.equal(await hasPush(u.id), false, 'so the next message goes another way')
})

test('a failure is tried again a few times and no more; the phone is kept either way', opts, async () => {
  const { u, token } = await person()
  await register(token)
  // Busy once, then fine: the person still gets it.
  reply = (n) => (n === 1 ? new Response('busy', { status: 503 }) : Response.json({ name: 'ok' }))
  assert.equal(await notify(u.id, { title: 'Impulse', body: 'Hi' }), 1)
  assert.equal(sent.length, 2)
  // Told to slow down, with how long to wait: waited for, then sent.
  sent.length = 0
  reply = (n) => (n === 1 ? new Response('slow down', { status: 429, headers: { 'retry-after': '0' } }) : Response.json({ name: 'ok' }))
  assert.equal(await notify(u.id, { title: 'Impulse', body: 'Hi' }), 1)
  assert.equal(sent.length, 2)
  // Down for good: three tries, not sent, and the phone is still registered for the next message.
  sent.length = 0
  reply = () => new Response('down', { status: 500 })
  assert.equal(await notify(u.id, { title: 'Impulse', body: 'Hi' }), 0)
  assert.equal(sent.length, 3)
  assert.equal((await devices()).length, 1)
  // A message Google refuses as wrong is not tried again, and is not the phone's fault.
  sent.length = 0
  reply = () => Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT' } }, { status: 400 })
  assert.equal(await notify(u.id, { title: 'Impulse', body: 'Hi' }), 0)
  assert.equal(sent.length, 1)
  assert.equal((await devices()).length, 1)
})

test('with Firebase not set up nothing is sent and nobody counts as reachable by it', opts, async () => {
  const { u, token } = await person()
  await register(token)
  assert.equal(fcmOn(), true)
  assert.equal(await hasPush(u.id), true)
  assert.equal(await appReachable(u.id), true, 'a phone with notifications on is a way to reach them, with web push off')
  config.fcm.serviceAccountKey = undefined
  assert.equal(fcmOn(), false)
  assert.equal(await hasPush(u.id), false)
  assert.equal(await notify(u.id, { title: 'Impulse', body: 'Hi' }), 0)
  assert.equal(sent.length, 0)
})

test("a message in the app reaches the person's phone when the chat is closed and not muted", opts, async () => {
  const { u, token } = await person()
  await register(token)
  const app = new AppChannel()
  await app.send(u.id, { kind: 'text', text: 'Your cab is 4 minutes away.' })
  assert.equal(sent.length, 1)
  assert.equal(sent[0]!.body.message.notification.body, 'Your cab is 4 minutes away.')
  assert.equal(sent[0]!.body.message.android.notification.tag, u.id)
  // Looking at the chat: it simply appears there.
  await q(`UPDATE users SET app_seen_at = now() WHERE id = $1`, [u.id])
  await app.send(u.id, { kind: 'text', text: 'Here now.' })
  assert.equal(sent.length, 1)
  // Muted: quiet.
  await q(`UPDATE users SET app_seen_at = NULL WHERE id = $1`, [u.id])
  await setState(u.id, 'impulse', { muted: true })
  await app.send(u.id, { kind: 'text', text: 'Still here.' })
  assert.equal(sent.length, 1)
})

test('registering is counted by the minute like any other call', opts, async () => {
  const { token } = await person()
  process.env.IMPULSE_API_PER_MINUTE = '3'
  try {
    const got: number[] = []
    await limited(async () => {
      for (let i = 0; i < 5; i++) got.push((await api('/api/push/device', undefined, { token: fcmToken() }, bearer(token))).status)
    })
    assert.ok(got.includes(429), got.join(','))
  } finally {
    delete process.env.IMPULSE_API_PER_MINUTE
  }
})
