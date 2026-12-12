// Notifications to the iPhone app (issue #392), through Apple's push service (APNs), straight from the server. One of
// the ways push.ts reaches a device: a browser by web push, an Android phone through Firebase (fcm.ts), an iPhone by
// this. Apple costs nothing to send through, so there is nothing to pay while nobody uses it.
//
// Apple takes a request over HTTP/2, signed with a short token the server makes itself (ES256, by the key Apple gave
// the team), so no library is needed. The token is kept and used again, as Apple asks, and made afresh within the
// hour. What a notification says has already been through the rule that keeps private matters off a lock screen
// (agent/discreet.ts).
//
// A development build of the app is given a token for Apple's sandbox, which production does not know. Production
// is tried first, and on its "bad device token" the sandbox once, so both kinds of build are reached with no setting
// of their own. A failure that may pass (Apple busy, or asking us to slow down, or no answer) is tried again a couple
// of times with a short, uneven wait, and then given up: the message is in the chat either way.
import { connect, type ClientHttp2Session } from 'node:http2'
import { createPrivateKey, sign, type KeyObject } from 'node:crypto'
import { config } from '../config.ts'
import { alertOwner } from '../safety/alerts.ts'
import { pushSent } from '../metrics.ts'
import type { PhoneNote, Sent } from './fcm.ts'

const PRODUCTION = 'https://api.push.apple.com'
const SANDBOX = 'https://api.sandbox.push.apple.com'
/** How long Apple keeps trying a phone that is off or out of reach, as Firebase and web push do. */
const TTL_S = 24 * 3600
/** Tries for one notification at one of Apple's addresses, the first included. */
const TRIES = 3
/** How long one request may take before it counts as no answer. */
const TIMEOUT_MS = 10_000
/** A signed token is used for this long. Apple refuses one older than an hour, and asks that it not change more often than every twenty minutes. */
const TOKEN_MS = 50 * 60_000
const retryMs = () => Number(process.env.IMPULSE_APNS_RETRY_MS) || 500

/** Whether iPhones can be sent to: Apple's key, its id and the team are all set. */
export const apnsOn = () => !!(config.apns.key && config.apns.keyId && config.apns.teamId)

let signed: { jwt: string; at: number; key: string } | undefined
/** Forgets the signed token (Apple refused it, or a test changed the key). */
export const forgetApnsToken = () => void (signed = undefined)

/** The key as given: the .p8 file's text, or that text in base64 (an environment variable cannot hold its lines). */
function keyOf(raw: string): KeyObject {
  const pem = raw.includes('BEGIN') ? raw : Buffer.from(raw, 'base64').toString('utf8')
  return createPrivateKey(pem.replace(/\\n/g, '\n'))
}

/** The token Apple is shown, made within the hour and kept. */
function bearer(now = Date.now()): string {
  const raw = config.apns.key!
  if (signed && signed.key === raw && now - signed.at < TOKEN_MS) return signed.jwt
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const head = `${part({ alg: 'ES256', kid: config.apns.keyId })}.${part({ iss: config.apns.teamId, iat: Math.floor(now / 1000) })}`
  const sig = sign('sha256', Buffer.from(head), { key: keyOf(raw), dsaEncoding: 'ieee-p1363' }).toString('base64url')
  signed = { jwt: `${head}.${sig}`, at: now, key: raw }
  return signed.jwt
}

/** One HTTP/2 connection to each of Apple's addresses, kept open between notifications as Apple asks. */
const sessions = new Map<string, ClientHttp2Session>()
function session(origin: string): ClientHttp2Session {
  const open = sessions.get(origin)
  if (open && !open.closed && !open.destroyed) return open
  const s = connect(origin)
  // An idle connection never keeps a copy of the server, or a test, from ending.
  s.unref()
  const drop = () => sessions.get(origin) === s && sessions.delete(origin)
  s.on('close', drop)
  s.on('error', (e) => (drop(), console.warn('[push] apns', String(e).slice(0, 160))))
  s.on('goaway', drop)
  sessions.set(origin, s)
  return s
}

/** Posts one notification and answers Apple's status and reason (0 for no answer). */
function post(origin: string, path: string, headers: Record<string, string>, body: string): Promise<{ status: number; reason?: string }> {
  return new Promise((resolve) => {
    let done = false
    const finish = (r: { status: number; reason?: string }) => void (!done && ((done = true), resolve(r)))
    try {
      const req = session(origin).request({ ':method': 'POST', ':path': path, ...headers })
      let status = 0
      let raw = ''
      req.setTimeout(TIMEOUT_MS, () => (req.close(), finish({ status: 0 })))
      req.on('response', (h) => (status = Number(h[':status']) || 0))
      req.setEncoding('utf8')
      req.on('data', (c: string) => (raw += c))
      req.on('end', () => {
        let reason: string | undefined
        try {
          reason = raw ? (JSON.parse(raw) as { reason?: string }).reason : undefined
        } catch {
          /* no body worth reading */
        }
        finish({ status, ...(reason ? { reason } : {}) })
      })
      req.on('error', () => finish({ status: 0 }))
      req.end(body)
    } catch {
      finish({ status: 0 })
    }
  })
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** One of Apple's addresses, with its own tries. Answers what the phone's row should become, or 'other' to try the sandbox. */
async function sendAt(origin: string, token: string, headers: Record<string, string>, body: string): Promise<Sent | 'other'> {
  for (let attempt = 1; ; attempt++) {
    const r = await post(origin, `/3/device/${token}`, { ...headers, authorization: `bearer ${bearer()}` }, body)
    if (r.status === 200) {
      pushSent.inc({ service: 'apns', result: 'ok' })
      return 'sent'
    }
    if (r.status === 410 || r.reason === 'Unregistered') {
      pushSent.inc({ service: 'apns', result: 'gone' })
      return 'gone'
    }
    // A token this address does not know may be the other's (a development build's, for the sandbox).
    if (r.reason === 'BadDeviceToken') return 'other'
    // Our key or token is refused: no iPhone is getting anything until it is put right.
    if (r.status === 403) {
      forgetApnsToken()
      if (r.reason !== 'ExpiredProviderToken') void alertOwner('push:apns', `Apple refused Impulse's push key (${r.reason ?? r.status}), so the iPhone app is getting no notifications. Check APNS_KEY, APNS_KEY_ID and APPLE_TEAM_ID.`).catch(() => undefined)
    }
    // Only what may pass by itself is tried again: Apple busy or down, a slow-down, or no answer at all.
    const passing = r.status === 0 || r.status === 429 || r.status >= 500
    if (!passing || attempt >= TRIES) {
      pushSent.inc({ service: 'apns', result: r.status ? String(r.status) : 'network' })
      return 'failed'
    }
    await sleep(retryMs() * attempt * (0.5 + Math.random()))
  }
}

/**
 * Sends one notification to one iPhone. Answers 'gone' only when Apple says the token is no longer there (the app
 * was removed), or neither of its addresses knows it: a message Apple refuses as badly made is ours to fix, and must
 * never cost anyone their notifications.
 */
export async function sendToIphone(token: string, n: PhoneNote & { badge?: number }): Promise<Sent> {
  if (!apnsOn()) return 'failed'
  const headers: Record<string, string> = {
    'apns-topic': config.apns.topic,
    'apns-push-type': 'alert',
    'apns-priority': '10',
    'apns-expiration': String(Math.floor(Date.now() / 1000) + TTL_S),
    // The same chat's next notification replaces this one, as the tag does on Android. Apple takes 64 bytes.
    ...(n.tag ? { 'apns-collapse-id': Buffer.from(n.tag).subarray(0, 64).toString() } : {}),
    'content-type': 'application/json',
  }
  const body = JSON.stringify({
    aps: { alert: { title: n.title, body: n.body }, sound: 'default', ...(typeof n.badge === 'number' ? { badge: n.badge } : {}), ...(n.tag ? { 'thread-id': n.tag } : {}) },
    url: n.url ?? '/chat',
  })
  const first = await sendAt(config.apns.host ?? PRODUCTION, token, headers, body)
  if (first !== 'other') return first
  const second = await sendAt(config.apns.sandboxHost ?? SANDBOX, token, headers, body)
  if (second !== 'other') return second
  pushSent.inc({ service: 'apns', result: 'gone' })
  return 'gone'
}
