// Notifications from the Impulse app (issue #172, part 2). A device that turned them on is a row in
// push_subscriptions, tied to the session that made it; a message is pushed to each of the person's devices.
// A push service that says the subscription is gone (404, 410) has that row removed, so a deleted app stops
// counting as reachable after one message.
//
// A phone with the Android app (issue #348) is a row in push_devices and is reached through Firebase (fcm.ts),
// by the same door: notify() sends to every device of either kind, and a phone Firebase says is gone is removed
// the same way. Callers never ask which kind a person has.
import { and, count, desc, eq, inArray, notInArray } from 'drizzle-orm'
import webpush from 'web-push'
import { route, json, body, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { hashToken } from './tokens.ts'
import { orm } from '../db/pool.ts'
import { pushDevices, pushSubscriptions } from '../db/schema.ts'
import { fcmOn, sendToPhone } from './fcm.ts'
import { apnsOn, sendToIphone } from './apns.ts'
import { config } from '../config.ts'
import { ceilings } from '../safety/limits.ts'

/** The push services browsers use. An endpoint is an address the server will post to, so only these are taken. */
const SERVICES = ['.push.apple.com', 'fcm.googleapis.com', '.push.services.mozilla.com', '.notify.windows.com', 'updates.push.services.mozilla.com']
export function knownService(endpoint: string): boolean {
  let u: URL
  try {
    u = new URL(endpoint)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' || u.port) return false
  return SERVICES.some((s) => (s.startsWith('.') ? u.hostname.endsWith(s) && u.hostname.length > s.length : u.hostname === s))
}

export const pushOn = () => !!(config.push.publicKey && config.push.privateKey)

/** Whether this person has turned notifications on, on any device: a browser, or a phone with the Android app. */
export async function hasPush(userId: string): Promise<boolean> {
  if (pushOn()) {
    const [r] = await orm().select({ n: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))
    if ((r?.n ?? 0) > 0) return true
  }
  // A phone counts only when the service that reaches it is set up: Firebase for Android, Apple's for an iPhone.
  const platforms = phonePlatforms()
  if (platforms.length) {
    const [r] = await orm().select({ n: count() }).from(pushDevices).where(and(eq(pushDevices.userId, userId), inArray(pushDevices.platform, platforms)))
    if ((r?.n ?? 0) > 0) return true
  }
  return false
}

/** The platforms whose phones can be sent to now. */
const phonePlatforms = () => [...(fcmOn() ? ['android'] : []), ...(apnsOn() ? ['ios'] : [])]
/** Whether a phone of this platform can be sent to. */
const platformOn = (platform: string) => (platform === 'ios' ? apnsOn() : fcmOn())

export interface Note { title: string; body: string; tag?: string; url?: string; badge?: number }

/** What sends one push: replaced in tests. Answers the push service's status. */
export type Sender = (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string) => Promise<number>
let sender: Sender = async (sub, payload) => {
  try {
    const r = await webpush.sendNotification(sub, payload, { vapidDetails: { subject: config.push.subject, publicKey: config.push.publicKey!, privateKey: config.push.privateKey! }, TTL: 24 * 3600, urgency: 'high', timeout: 15_000 })
    return r.statusCode
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode
    if (status) return status
    throw e
  }
}
export const setSender = (s: Sender) => void (sender = s)

/** Sends one notification to every device of theirs that has notifications on. */
export async function notify(userId: string, n: Note): Promise<number> {
  const [subs, phones] = await Promise.all([
    pushOn() ? orm().select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)) : [],
    phonePlatforms().length ? orm().select({ id: pushDevices.id, token: pushDevices.token, platform: pushDevices.platform }).from(pushDevices).where(and(eq(pushDevices.userId, userId), inArray(pushDevices.platform, phonePlatforms()))) : [],
  ])
  let sent = 0
  await Promise.all([
    ...subs.map(async (s) => {
      const status = await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ url: '/chat', ...n })).catch((e) => (console.warn('[push]', String(e).slice(0, 160)), 0))
      if (status === 404 || status === 410) await orm().delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id))
      else if (status >= 200 && status < 300) sent++
    }),
    ...phones.map(async (p) => {
      const phoneNote = { title: n.title, body: n.body, ...(n.tag ? { tag: n.tag } : {}), ...(n.url ? { url: n.url } : {}) }
      // An iPhone by Apple's service, with the number for its icon; an Android phone by Firebase.
      const how = p.platform === 'ios' ? await sendToIphone(p.token, { ...phoneNote, ...(typeof n.badge === 'number' ? { badge: n.badge } : {}) }) : await sendToPhone(p.token, phoneNote)
      if (how === 'gone') await orm().delete(pushDevices).where(eq(pushDevices.id, p.id))
      else if (how === 'sent') sent++
    }),
  ])
  return sent
}

function me(ctx: Ctx) {
  if (!ctx.user || !ctx.token) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

/** The public key the page subscribes with (null while notifications are off). */
route('GET', '/api/push/key', async (_req, res, ctx) => {
  me(ctx)
  json(res, 200, { key: pushOn() ? config.push.publicKey : null })
})

route('POST', '/api/push/subscribe', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }>(ctx)
  const endpoint = typeof b.endpoint === 'string' ? b.endpoint : ''
  const p256dh = typeof b.keys?.p256dh === 'string' ? b.keys.p256dh : ''
  const auth = typeof b.keys?.auth === 'string' ? b.keys.auth : ''
  if (!knownService(endpoint) || endpoint.length > 1000 || !/^[A-Za-z0-9_-]{20,200}$/.test(p256dh) || !/^[A-Za-z0-9_-]{8,100}$/.test(auth)) throw new AuthError('Bad request.')
  const sessionId = hashToken(ctx.token!)
  // One row per device: a device signed in as someone else since takes the row over.
  await orm().insert(pushSubscriptions).values({ userId: u.id, sessionId, endpoint, p256dh, auth })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId: u.id, sessionId, p256dh, auth } })
  // Only so many devices for one person, the newest kept: every message is sent to each of them, so a script that
  // signed up thousands of made-up ones would turn one message into thousands of requests from here.
  const keep = await orm().select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, u.id)).orderBy(desc(pushSubscriptions.createdAt), desc(pushSubscriptions.id)).limit(ceilings.pushDevicesPerPerson())
  if (keep.length >= ceilings.pushDevicesPerPerson()) await orm().delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, u.id), notInArray(pushSubscriptions.id, keep.map((k) => k.id))))
  json(res, 200, { ok: true })
})

route('POST', '/api/push/unsubscribe', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ endpoint?: unknown }>(ctx)
  if (typeof b.endpoint === 'string') await orm().delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, u.id), eq(pushSubscriptions.endpoint, b.endpoint)))
  json(res, 200, { ok: true })
})

// ---- A phone with the Android app -----------------------------------------------------------------------------

/** A Firebase token: letters, digits and a few marks, far shorter than this ceiling. Anything else is not one. */
const PHONE_TOKEN = /^[A-Za-z0-9_:\-]{32,4096}$/

/**
 * The app turned notifications on, or its token changed. The answer says whether notifications can be sent at
 * all, so the app never says "on" on a server that has no Firebase key.
 */
route('POST', '/api/push/device', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ token?: unknown; platform?: unknown }>(ctx)
  const token = b.token
  if (typeof token !== 'string' || !PHONE_TOKEN.test(token)) throw new AuthError('Bad request.')
  // An app built before iPhones were sent to names no platform: it is Android's.
  if (b.platform !== undefined && b.platform !== 'android' && b.platform !== 'ios') throw new AuthError('Bad request.')
  const platform = b.platform === 'ios' ? 'ios' : 'android'
  const sessionId = hashToken(ctx.token!)
  // One row per phone: a phone signed in as someone else since takes the row over.
  await orm().insert(pushDevices).values({ userId: u.id, sessionId, token, platform })
    .onConflictDoUpdate({ target: pushDevices.token, set: { userId: u.id, sessionId, platform } })
  // Only so many for one person, the newest kept, as with browsers: every message is sent to each of them.
  const keep = await orm().select({ id: pushDevices.id }).from(pushDevices).where(eq(pushDevices.userId, u.id)).orderBy(desc(pushDevices.createdAt), desc(pushDevices.id)).limit(ceilings.pushDevicesPerPerson())
  if (keep.length >= ceilings.pushDevicesPerPerson()) await orm().delete(pushDevices).where(and(eq(pushDevices.userId, u.id), notInArray(pushDevices.id, keep.map((k) => k.id))))
  json(res, 200, { ok: true, on: platformOn(platform) })
})

/** The app turned notifications off. Only the person's own phone is removed. */
route('POST', '/api/push/device/remove', async (_req, res, ctx) => {
  const u = me(ctx)
  const token = body<{ token?: unknown }>(ctx).token
  if (typeof token === 'string') await orm().delete(pushDevices).where(and(eq(pushDevices.userId, u.id), eq(pushDevices.token, token)))
  json(res, 200, { ok: true })
})
