// The app server for app.impulse.you: channel webhooks, the workspace's JSON
// API, public pages, media links, and the built workspace (web/dist). One
// plain Node HTTP server; it can also run the worker in the same process
// (IMPULSE_WORKER=1, the default in development).
import { LIGHT } from '../shared/tokens.ts'
import { REPLICA, STARTED_AT } from './replica.ts'
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { allow, apiAllowed, ceilings, clientAddress, takeSlot, codeRefused, windows, edgeOnly, fromEdge, codeEnteredBy, newAccountCounted, newAccountRefused, forgedBlocked, noteForged, uncount, codeNotSent } from './safety/limits.ts'
import { DEVICE_COOKIE, deviceCookie, newDevice, readDevice } from './safety/device.ts'
import { readdir, readFile, stat } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { config } from './config.ts'
import { failedStatuses, parseWhatsApp, type LateFailure } from './gateway/adapters/whatsapp.ts'
import { parseTelegram } from './gateway/adapters/telegram.ts'
import { parseTwilio, smsWebhookUrl, twilioFailure } from './gateway/adapters/twilio.ts'
import { linqFailure, parseLinq } from './gateway/adapters/linq.ts'
import { verifyMeta, verifyStandardWebhook, verifyTelegram, verifyTwilio } from './gateway/verify.ts'
import { handleInbound } from './gateway/inbound.ts'
import { eventItem, intake, runHere, threadKey, type IntakeItem } from './gateway/intake.ts'
import type { ChannelKind, Inbound } from './gateway/types.ts'
import { identities, users, type User } from './db/repo.ts'
import { AuthError, normalisePhone, saveProfile, sendCode, session, SESSION_TTL_S, signInFrom, signOut, verifyCode, verifyTurnstile } from './web/auth.ts'
import { lookPage, pages, reachOf, render, type PageRow } from './pages/pages.ts'
import { DATA_PATH, enteredFor, openToAll } from './pages/store.ts'
import { filesBase, hostOf, inviteBase, pageIdsIn } from './web/hosts.ts'
import { appLink } from './agent/outbox.ts'
import { headObject, openObject } from './storage/r2.ts'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { verifyMedia } from './storage/media.ts'
import { chatLink, numbers } from './gateway/numbers.ts'
import { createLink, findLink } from './agent/links.ts'
import { one, q } from './db/pool.ts'
import { metricsAccess, render as renderMetrics, webhooks, webhookSource, webhookUnreadable } from './metrics.ts'
import { currencyInfo, currencyOfCountry, limitCurrency, type CurrencyInfo } from './money.ts'

export type Handler = (req: IncomingMessage, res: ServerResponse, ctx: Ctx) => Promise<void>
export interface Ctx {
  url: URL
  raw: string
  params: Record<string, string>
  user?: User | undefined
  token?: string | undefined
  /** The session came as a bearer token, from the Android app, not as a browser's cookie. */
  bearer?: boolean
  /** The session is a page the app opened (an hour, tied to the app's own): it cannot open further ones. */
  page?: boolean
}

const routes: Array<{ method: string; pattern: RegExp; keys: string[]; handler: Handler }> = []
export function route(method: string, path: string, handler: Handler) {
  const keys: string[] = []
  const pattern = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')).replace(/\*$/, '(.*)') + '$')
  if (path.endsWith('*')) keys.push('rest')
  routes.push({ method, pattern, keys, handler })
}

export function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers })
  res.end(JSON.stringify(body))
}

function send(res: ServerResponse, status: number, body: string | Uint8Array, type: string, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': type, ...headers })
  res.end(body)
}

const COOKIE = 'imp_s'
function cookies(req: IncomingMessage): Record<string, string> {
  return Object.fromEntries((req.headers.cookie ?? '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length === 2).map(([k, v]) => [k!, decodeURIComponent(v!)]))
}
/**
 * The session a request carries. A browser sends its cookie. The Android app (issue #348) has no cookie jar to
 * trust, so it sends the same token as a bearer header, which a page in a browser cannot be made to send to
 * another site's address. A header that is not exactly one bearer token is no token.
 */
export function sessionToken(req: IncomingMessage): { token: string | undefined; bearer: boolean } {
  const m = /^Bearer ([A-Za-z0-9_-]{8,200})$/.exec(String(req.headers.authorization ?? ''))
  return m ? { token: m[1], bearer: true } : { token: cookies(req)[COOKIE], bearer: false }
}
/**
 * Who is signed in. A sign-in just renewed by use gets its cookie renewed too, on whatever this response is. The
 * app is handed no cookie: its token is the one it already keeps, and the database holds the new end.
 */
async function signedIn(res: ServerResponse, token: string | undefined, bearer = false) {
  const s = await session(token)
  if (s?.renewed && token && !bearer) res.setHeader('set-cookie', sessionCookie(token, SESSION_TTL_S))
  return s
}
export function sessionCookie(token: string, maxAgeS: number) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeS}`
}

/** The Android app names itself on its sign-in calls, so its answers carry what a page gets in cookies. */
export const fromApp = (req: IncomingMessage) => /^android\b/.test(String(req.headers['x-impulse-app'] ?? ''))
/**
 * The device a request for a code comes from (safety/device.ts): a browser's cookie, or the same signed value in a
 * header from the app. The value is ours and signed either way, so a made-up one is no device.
 */
const deviceOf = (req: IncomingMessage) => readDevice(cookies(req)[DEVICE_COOKIE] ?? (typeof req.headers['x-impulse-device'] === 'string' ? req.headers['x-impulse-device'] : undefined))

/** A request's JSON body, always an object: anything else (not JSON, or "null", "[]", "3") is a 400, never a 500. */
export function body<T = Record<string, unknown>>(ctx: Ctx): T {
  let v: unknown
  try {
    v = ctx.raw ? JSON.parse(ctx.raw) : {}
  } catch {
    throw new AuthError('Bad request body.')
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new AuthError('Bad request body.')
  return v as T
}

function requireUser(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

/** A webhook that failed its signature check: say so in the log (path and which headers came, never the body). */
export function refuse(req: IncomingMessage, res: ServerResponse) {
  const seen = Object.keys(req.headers).filter((h) => /signature|webhook|svix|timestamp/i.test(h)).join(', ')
  console.warn(`[webhook] refused ${req.url?.split('?')[0]}: bad signature (headers: ${seen || 'none'})`)
  return json(res, 401, { error: 'bad signature' })
}

/**
 * Stores what a webhook brought as jobs, then answers it, then runs here what this copy claimed (gateway/intake.ts).
 * When nothing can be stored the webhook is not answered (the error becomes a 500) and the provider sends it again.
 * A call is the exception: it rings now and is answered at once or not at all, so it is handled, not stored.
 */
async function take(items: IntakeItem[], answer: () => void, calls: Inbound[] = []) {
  const said = items.flatMap((i) => (i.payload.type === 'event' ? [i.payload.event] : []))
  if (said.length) console.log(`[webhook] ${said[0]!.channel}: ${said.map((e) => e.kind).join(', ')}`)
  const mine = await intake(items)
  answer()
  runHere(mine)
  for (const e of calls) void handleInbound(e).catch((err) => console.error('[inbound] call', e.channel, e.id, err))
}

/** Parsed events as intake items, with calls kept apart (see take). */
function sortOut(list: Inbound[], o: { places?: boolean } = {}) {
  return { items: list.filter((e) => e.kind !== 'call').map((e) => eventItem(e, o)), calls: list.filter((e) => e.kind === 'call') }
}

/** Messages a provider reported as never delivered, after taking them: each goes another way (outbox.ts), in a job. */
function failures(kind: ChannelKind, list: Array<LateFailure | undefined>): IntakeItem[] {
  return list.filter((f): f is LateFailure => !!f).map((f) => ({ key: `failed:${kind}:${f.providerId}:${f.code}`, payload: { type: 'failure', channel: kind, failure: f } }))
}

/** A signed body that cannot be read is answered and dropped: sent again, it would be just as unreadable. */
function readable<T>(path: string, f: () => T, empty: T): T {
  try {
    return f()
  } catch (err) {
    webhookUnreadable.inc({ source: webhookSource(path) })
    console.warn(`[webhook] ${path}: a signed body that could not be read was dropped`, String(err).slice(0, 160))
    return empty
  }
}

// ---- Channel webhooks ----------------------------------------------------

route('GET', '/api/webhooks/whatsapp', async (_req, res, { url }) => {
  if (url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === config.whatsapp.verifyToken) {
    return send(res, 200, url.searchParams.get('hub.challenge') ?? '', 'text/plain')
  }
  send(res, 403, 'forbidden', 'text/plain')
})

route('POST', '/api/webhooks/whatsapp', async (req, res, { raw }) => {
  if (!config.whatsapp.appSecret || !verifyMeta(raw, req.headers['x-hub-signature-256'] as string, config.whatsapp.appSecret)) return refuse(req, res)
  const { items, calls, failed } = readable('whatsapp', () => {
    const body = JSON.parse(raw)
    return { ...sortOut(parseWhatsApp(body)), failed: failures('whatsapp', failedStatuses(body)) }
  }, { items: [], calls: [], failed: [] })
  await take([...items, ...failed], () => json(res, 200, { ok: true }), calls)
})

route('POST', '/api/webhooks/telegram', async (req, res, { raw }) => {
  if (!config.telegram.secret || !verifyTelegram(req.headers['x-telegram-bot-api-secret-token'] as string, config.telegram.secret)) return json(res, 401, { error: 'bad secret' })
  const { items, calls } = readable('telegram', () => sortOut(parseTelegram(JSON.parse(raw))), { items: [], calls: [] })
  await take(items, () => json(res, 200, { ok: true }), calls)
})

route('POST', '/api/webhooks/twilio/sms', async (req, res, { raw }) => {
  const form = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>
  const publicUrl = smsWebhookUrl(config.publicUrl)
  if (!config.twilio.token || !verifyTwilio(publicUrl, form, req.headers['x-twilio-signature'] as string, config.twilio.token)) return send(res, 401, 'bad signature', 'text/plain')
  const { items, calls } = readable('twilio/sms', () => sortOut(parseTwilio(form)), { items: [], calls: [] })
  await take(items, () => send(res, 200, '<Response/>', 'text/xml'), calls)
})

// What became of a text sent by SMS (TwilioChannel asks for this with each one): only a failure needs anything.
route('POST', '/api/webhooks/twilio/status', async (req, res, { raw }) => {
  const form = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>
  const publicUrl = `${config.publicUrl.replace(/\/$/, '')}/api/webhooks/twilio/status`
  if (!config.twilio.token || !verifyTwilio(publicUrl, form, req.headers['x-twilio-signature'] as string, config.twilio.token)) return send(res, 401, 'bad signature', 'text/plain')
  await take(failures('sms', [twilioFailure(form)]), () => send(res, 200, '<Response/>', 'text/xml'))
})

function standardHeaders(req: IncomingMessage) {
  return { id: String(req.headers['webhook-id'] ?? req.headers['svix-id'] ?? ''), timestamp: String(req.headers['webhook-timestamp'] ?? req.headers['svix-timestamp'] ?? ''), signature: String(req.headers['webhook-signature'] ?? req.headers['svix-signature'] ?? '') }
}

route('POST', '/api/webhooks/linq', async (req, res, { raw }) => {
  const headers = standardHeaders(req)
  if (!config.linq.secret || !verifyStandardWebhook(raw, headers, config.linq.secret)) return refuse(req, res)
  const body = readable('linq', () => JSON.parse(raw) as Record<string, any>, {})
  // A place can come as a location card to be read, or as someone starting to share their location with the line,
  // which is read from Linq: both inside the job, after the webhook has had its answer.
  const share: IntakeItem[] = body.event_type === 'location.sharing.started' && body.data?.chat_id
    ? [{ key: `linq-share:${headers.id || createHash('sha256').update(raw).digest('hex')}`, thread: threadKey('imessage', String(body.data.chat_id)), payload: { type: 'linq_share', body } }]
    : []
  const { items, calls } = share.length ? { items: [], calls: [] } : readable('linq', () => sortOut(parseLinq(body), { places: true }), { items: [], calls: [] })
  const all = [...share, ...items, ...failures('imessage', [linqFailure(body)])]
  if (!all.length && !calls.length) console.log(`[webhook] linq: ${body.event_type ?? body.type ?? 'unknown event'} (nothing to act on)`)
  await take(all, () => json(res, 200, { ok: true }), calls)
})

route('POST', '/api/webhooks/resend', async (req, res, { raw }) => {
  if (!config.resend.secret || !verifyStandardWebhook(raw, standardHeaders(req), config.resend.secret)) return refuse(req, res)
  const ev = readable('resend', () => JSON.parse(raw) as { type?: string; data?: { email_id?: string } }, {})
  // Mail to an agent address is fetched and read inside the job (gateway/intake.ts receiveEmail).
  const id = ev.type === 'email.received' ? ev.data?.email_id : undefined
  await take(id ? [{ key: `resend:${id}`, payload: { type: 'email', id } }] : [], () => json(res, 200, { ok: true }))
})

/** Mail to an agent address, read as a job does (kept here for scripts that call it by this name). */
export { receiveEmail } from './gateway/intake.ts'

// ---- Sign-in and profile (R1) --------------------------------------------

route('GET', '/api/config', async (req, res) => {
  const n = await numbers().catch(() => ({}))
  // Cloudflare tells us the visitor's country, for the sign-in country picker.
  // The sign-in page's browser is handed a signed cookie, which the limits on sign-in codes count against
  // (see safety/device.ts). A network is only handed so many new ones an hour.
  const from = clientAddress(req.headers, req.socket.remoteAddress)
  const fresh = !deviceOf(req) && (await allow(`dev:new:${from}`, ceilings.devicesPerNetworkPerHour(), windows.HOUR)) ? newDevice() : undefined
  // A page keeps its device in a cookie no script can read. The app has no such place, so it is handed the value
  // and sends it back in a header.
  const app = fromApp(req)
  json(res, 200, { turnstileSiteKey: config.turnstile.siteKey ?? null, numbers: n, country: String(req.headers['cf-ipcountry'] ?? '') || null, siteUrl: config.siteUrl, filesUrl: filesBase() ?? null, ...(app && fresh ? { device: fresh } : {}) }, fresh && !app ? { 'set-cookie': deviceCookie(fresh) } : {})
})

route('POST', '/api/auth/code', async (req, res, ctx) => {
  const b = body<{ phone: string; turnstile?: string }>(ctx)
  const phone = normalisePhone(String(b.phone ?? ''))
  const from = clientAddress(req.headers, req.socket.remoteAddress)
  if (!(await verifyTurnstile(b.turnstile, from))) throw new AuthError('Please complete the check and try again.', 403)
  const refused = await codeRefused(from, phone, deviceOf(req) ?? null)
  if (refused) throw new AuthError(refused.message, refused.status)
  json(res, 200, await sendCode(phone).catch(async (err) => {
    // Nothing went: what was counted for it is given back, so the person can ask again when sending works.
    await codeNotSent(phone)
    throw err
  }))
})

route('POST', '/api/auth/verify', async (req, res, ctx) => {
  const b = body<{ phone: string; code: string; country?: string; timeZone?: string; invite?: string }>(ctx)
  // Guessing codes across many numbers from one place is cut off (each number also allows only a few tries).
  // Each try is counted before its code is checked, so guesses sent all at once are each counted, and a right
  // code is given back: only wrong ones count, so a busy shared network is not cut off for signing in.
  const from = clientAddress(req.headers, req.socket.remoteAddress)
  const tries = `verify:addr:${from}`
  if (from && !(await allow(tries, ceilings.wrongCodesPerAddressPerHour(), windows.HOUR))) throw new AuthError('Too many tries. Please try again later.', 429)
  // One browser creates an account or two a day, not hundreds.
  const device = deviceOf(req)
  const known = await users.byPhone(normalisePhone(String(b.phone ?? '')))
  if (!known && (await newAccountRefused(from, device?.id))) throw new AuthError('Too many new accounts from this device today. Please try again tomorrow.', 429)
  const r = await verifyCode(normalisePhone(String(b.phone ?? '')), String(b.code ?? ''), {
    ...(b.country ? { country: b.country } : {}),
    ...(b.timeZone ? { timeZone: b.timeZone } : {}),
    ...(b.invite ? { invite: b.invite } : {}),
    from: signInFrom(req.headers, req.socket.remoteAddress),
  })
  if (from) await uncount(tries)
  await codeEnteredBy(from, device?.id)
  if (r.isNew) await newAccountCounted(from, device?.id)
  const answer = { isNew: r.isNew, needsProfile: !r.user.name || !r.user.email, status: r.user.status }
  // The app keeps the session itself (in the phone's keystore) and sends it as a bearer token. A page is never
  // shown it: its cookie is kept from scripts.
  if (fromApp(req)) return json(res, 200, { ...answer, token: r.token })
  json(res, 200, answer, { 'set-cookie': sessionCookie(r.token, SESSION_TTL_S) })
})

route('POST', '/api/auth/signout', async (_req, res, ctx) => {
  if (ctx.token) await signOut(ctx.token)
  json(res, 200, { ok: true }, ctx.bearer ? {} : { 'set-cookie': sessionCookie('', 0) })
})

/**
 * A page that was slow to show on someone's device says where the time went (web/src/lib/rum.ts). It goes to
 * the log, where a slow load can be read back. Numbers and short paths only; anything else is dropped.
 */
route('POST', '/api/rum', async (_req, res, ctx) => {
  res.writeHead(204).end()
  try {
    const b = JSON.parse(ctx.raw.slice(0, 4000) || '{}') as Record<string, unknown>
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : '?')
    const word = (v: unknown, max = 24) => (typeof v === 'string' ? v.replace(/[^\w./…:-]/g, '').slice(0, max) : '?')
    const calls = (Array.isArray(b.calls) ? b.calls : []).slice(0, 20).map((c: Record<string, unknown>) => `${word(c.path, 60)}@${n(c.start)}+${n(c.ms)}${c.cached === true ? 'c' : ''}`)
    console.warn(`[rum] ${word(b.path, 60)} shown ${n(b.shown)} ms (first byte ${n(b.ttfb)}, page ${n(b.html)}, ready ${n(b.ready)}; ${word(b.proto)} ${word(b.kind)} net ${word(b.net)} redirects ${n(b.redirects)} data-in-page ${b.hadData === true}) ${ctx.user ? 'signed-in' : 'visitor'} calls: ${calls.join(' ') || 'none'}`)
  } catch {
    // An unreadable report is nothing to act on.
  }
})

/**
 * The currency Settings shows the no-ask limit in: the one a limit is kept in, or for none yet the one their
 * country pays in. Null where spending without asking is not offered.
 */
function payCurrency(u: User): CurrencyInfo | null {
  const code = u.autopayLimit ? limitCurrency(u) : currencyOfCountry(u.country)
  return code ? currencyInfo(code) : null
}

export function publicUser(u: User) {
  return { id: u.id, phone: u.phone, name: u.name, email: u.email, status: u.status, agentEmail: u.agentEmail, timeZone: u.timeZone, country: u.country, homeChannel: u.homeChannel, trainingOptIn: u.trainingOptIn, connectionsOn: u.connectionsOn, autopayLimit: u.autopayLimit, currency: payCurrency(u), chatted: !!u.lastUserMsgAt, appInstalled: !!u.appInstalledAt }
}

/**
 * The build now being served. A page left open, or an app opened from the home screen and never closed, keeps
 * running the build it loaded: it asks here when it comes back into view, and reloads itself if it is behind.
 * (Seen: an iPhone still showed a section in its old place a day after it had moved.)
 */
route('GET', '/api/version', async (_req, res) => {
  await pageTemplate('/')
  // The Android app asks too: a build older than `min` shows only "Update Impulse".
  json(res, 200, { build: template?.build ?? null, app: { android: { min: config.android.minBuild } } })
})

/**
 * Tells Android that the app and this site are one, so an Impulse link opens in the app (Digital Asset Links).
 * The fingerprints are public: they name the keys the app is signed with. None set, no app is named.
 */
route('GET', '/.well-known/assetlinks.json', async (_req, res) => {
  const { appId, certs } = config.android
  json(res, 200, certs.length ? [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: appId, sha256_cert_fingerprints: certs } }] : [], { 'cache-control': 'public, max-age=3600' })
})

/**
 * Tells Apple that the iPhone app and this site are one, so an Impulse link opens in the app (universal links): the
 * chat's links, connecting a trusted person, and invites, as Android's file names them. No team set, no app is named.
 */
route('GET', '/.well-known/apple-app-site-association', async (_req, res) => {
  const { appId, teamId } = config.ios
  const details = teamId ? [{ appIDs: [`${teamId}.${appId}`], components: [{ '/': '/chat*' }, { '/': '/c/*' }, { '/': '/invite/*' }] }] : []
  json(res, 200, { applinks: { details } }, { 'cache-control': 'public, max-age=3600' })
})

route('GET', '/api/me', async (_req, res, ctx) => {
  const { meData } = await import('./web/boot.ts')
  json(res, 200, await meData(requireUser(ctx)))
})

/** Impulse was installed on one of their phones: recorded once, for the admin dashboard. */
route('POST', '/api/me/app-installed', async (_req, res, ctx) => {
  const u = requireUser(ctx)
  if (!u.appInstalledAt) await users.update(u.id, { appInstalledAt: new Date() })
  json(res, 200, { ok: true })
})

route('POST', '/api/me/profile', async (_req, res, ctx) => {
  const u = requireUser(ctx)
  await saveProfile(u, body(ctx) as { name: string; email: string; birthDate: string; gender: string })
  json(res, 200, { ok: true })
})

/** "Let's get started": the chosen channel's deep link with a first message typed (R1.6). */
route('POST', '/api/me/channel', async (_req, res, ctx) => {
  const u = requireUser(ctx)
  const channel = String(body(ctx).channel ?? '') as 'whatsapp' | 'telegram' | 'imessage'
  if (!['whatsapp', 'telegram', 'imessage'].includes(channel)) throw new AuthError('Pick a channel.')
  await users.update(u.id, { homeChannel: channel })
  // Their phone number is how WhatsApp and iMessage find them; Telegram needs a start token.
  if (channel !== 'telegram') await identities.upsert(u.id, channel, u.phone)
  const start = channel === 'telegram' ? (await createLink(u.id, 'connect_telegram')).url.split('/s/')[1] : undefined
  const link = chatLink(channel, await numbers(), start)
  if (!link) throw new AuthError(`${channel} is not available yet.`, 503)
  json(res, 200, { link })
})

// ---- Secure links (vault forms, purchase confirmations) -------------------

route('GET', '/api/links/:token', async (_req, res, ctx) => {
  const l = await findLink(ctx.params.token!)
  // An export's download link opens only as a download (export/routes.ts), never as a page here. Nor does a link
  // the app made to open a page signed in (web/applink.ts).
  if (!l || l.usedAt || l.expiresAt < new Date() || l.purpose === 'export' || l.purpose === 'open') return json(res, 410, { error: 'This link has expired or was already used. Ask Impulse for a new one.' })
  if (ctx.user?.id !== l.userId) return json(res, 401, { error: 'Sign in to continue.', needsSignIn: true })
  json(res, 200, { purpose: l.purpose, meta: l.meta, expiresAt: l.expiresAt })
})

// ---- Pages and media ------------------------------------------------------

/** A small standalone page for something that doesn't exist (a page someone made and later removed, a bad link). */
// The logo comes from the app: this page is also served on the files host, which has no /brand.
export function notFoundHtml(title: string, text: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title} · Impulse</title>
<style>body{margin:0;min-height:100dvh;display:flex;flex-direction:column;align-items:center;padding:12vh 1.25rem 2.5rem;box-sizing:border-box;background:${LIGHT.paper};color:${LIGHT.ink};font:16px/1.5 ui-sans-serif,system-ui,sans-serif;text-align:center}img{height:2.5rem;margin-bottom:3rem}small{color:${LIGHT.inkFaint};letter-spacing:.05em}h1{font:400 2rem/1.2 ui-serif,Georgia,serif;margin:.75rem 0 0}p{margin:.75rem 0 0;color:${LIGHT.inkSoft};max-width:24rem}a.b{display:inline-flex;align-items:center;height:2.75rem;padding:0 1.5rem;margin-top:2rem;border-radius:999px;background:${LIGHT.ink};color:${LIGHT.paper};text-decoration:none;font-size:.9rem;font-weight:500}</style></head>
<body><a href="${config.siteUrl}"><img src="${appLink('/brand/impulse-logotype-ink.svg')}" alt="Impulse"></a><small>404</small><h1>${title}</h1><p>${text}</p><a class="b" href="${config.siteUrl}">Go to impulse.you</a></body></html>`
}

route('GET', '/p/:id', async (_req, res, ctx) => {
  const page = await pages.byId(ctx.params.id!)
  if (!page) return send(res, 404, notFoundHtml('This page isn’t here.', 'The link may be old, or the page may have been removed.'), 'text/html; charset=utf-8')
  if (!openToAll(page) && ctx.user?.id !== page.userId) {
    // Someone else who is signed in is told so: the sign-in page would send them straight back here, for ever.
    if (ctx.user) return send(res, 404, notFoundHtml('This page is private.', 'Only the person it was made for can open it.'), 'text/html; charset=utf-8')
    res.writeHead(302, { location: `/signin?next=${encodeURIComponent(`/p/${page.id}`)}` })
    return void res.end()
  }
  const stored = await pages.html(page)
  const owner = ctx.user?.id === page.userId
  if (owner && !page.openedAt) await pages.opened(page.id).catch((err) => console.warn('[pages] could not note an open', err))
  const entered = stored === undefined ? undefined : await enteredFor(page, owner)
  const html = stored === undefined ? undefined : render(page, stored, { timeZone: (await users.byId(page.userId).catch(() => undefined))?.timeZone, owner, ...(entered ? { entered } : {}), ...(await bookReach(page)) })
  if (!html) return send(res, 404, notFoundHtml('This page isn’t here.', 'The link may be old, or the page may have been removed.'), 'text/html; charset=utf-8')
  send(res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-store', 'content-security-policy': policyFor(page) })
})

/**
 * A read-only link to one page of theirs, sent in a message on a chat app or by mail (pages/views.ts). It opens the
 * page for whoever holds it, without a sign-in and without signing anyone in, until it expires; then the tap goes on
 * to /p/<id>, which asks for one. A chat app's link reader gets an empty page, so no title reaches a card.
 */
route('GET', '/v/:token', async (req, res, ctx) => {
  const views = await import('./pages/views.ts')
  const gone = () => send(res, 404, notFoundHtml('This link isn’t here.', 'It may be old. Open Impulse to find what it showed.'), 'text/html; charset=utf-8', { 'cache-control': 'no-store' })
  const token = ctx.params.token!
  if (views.LINK_READER.test(String(req.headers['user-agent'] ?? ''))) return send(res, 200, '<!doctype html><html><head><meta name="robots" content="noindex"><title>Impulse</title></head><body></body></html>', 'text/html; charset=utf-8', { 'cache-control': 'no-store' })
  const v = await views.openView(token)
  if (!v) {
    const was = await views.expiredView(token)
    const to = was?.pageId ? `/p/${encodeURIComponent(was.pageId)}` : was?.taskId ? `/t/${encodeURIComponent(was.taskId)}` : undefined
    if (!to) return gone()
    res.writeHead(302, { location: to, 'cache-control': 'no-store' })
    return void res.end()
  }
  if (v.taskId) {
    // A task's page, read-only: it is started by a reply in their chat, never by whoever holds the link.
    const { taskView, taskHtml } = await import('./agent/taskview.ts')
    const { START_IN_CHAT } = await import('../shared/task.ts')
    const task = await taskView(v.userId, v.taskId)
    if (!task) return gone()
    const zone = (await users.byId(v.userId).catch(() => undefined))?.timeZone ?? 'UTC'
    return send(res, 200, lookPage(task.title, taskHtml(task, zone, START_IN_CHAT)), 'text/html; charset=utf-8', { 'cache-control': 'no-store', 'content-security-policy': policyFor({ kind: 'doc' } as PageRow), 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' })
  }
  const page = v.pageId ? await pages.byId(v.pageId) : undefined
  if (!page || page.userId !== v.userId) return gone()
  const stored = await pages.html(page)
  if (stored === undefined) return gone()
  if (!page.openedAt) await pages.opened(page.id).catch((err) => console.warn('[pages] could not note an open', err))
  const html = render(page, stored, { timeZone: (await users.byId(page.userId).catch(() => undefined))?.timeZone })
  send(res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-store', 'content-security-policy': policyFor(page), 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' })
})

/**
 * A guide's map, made the first time its page is opened and kept (pages.guideMap). The link is signed, and only a
 * page that may be opened carries it, so it needs no sign-in: a guide on the files host loads it from here.
 */
route('GET', '/p/:id/map', async (_req, res, ctx) => {
  const id = ctx.params.id!
  if (!verifyMedia(`pages/${id}/map`, ctx.url.searchParams.get('s') ?? '')) return send(res, 403, 'forbidden', 'text/plain')
  const page = await pages.byId(id)
  const g = page ? await pages.guide(page) : undefined
  const map = page && g ? await pages.guideMap(page, g).catch(() => undefined) : undefined
  if (!map) return send(res, 404, 'No map', 'text/plain', { 'cache-control': 'no-store' })
  send(res, 200, map, 'image/jpeg', { 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' })
})

/**
 * What a generated page may do: run its own script, in a box with no origin of its own, loading only over https,
 * and reach the app for what is entered on it (pages/store.ts), which is plain http when run on a computer.
 */
const pagePolicy = () => `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src https: data: 'unsafe-inline'; connect-src https: ${new URL(config.publicUrl).origin}; frame-ancestors 'none'`
/**
 * A hotel guide is drawn by Impulse, not written by the agent, and is stricter: no script at all, and pictures
 * and fonts only from the app's own host (its photos and map are our copies, behind signed links). Its Book
 * links open a chat app, which some browsers refuse a boxed page unless it is allowed custom protocols.
 */
const guidePolicy = () => {
  const app = new URL(config.publicUrl).origin
  return `sandbox allow-popups allow-popups-to-escape-sandbox allow-top-navigation-to-custom-protocols; default-src 'none'; img-src ${app} data:; font-src ${app}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
}
// A doc is drawn by Impulse too, with no script and no pictures of its own: the guide's strict policy fits it.
const policyFor = (page: PageRow) => (page.kind === 'guide' || page.kind === 'doc' ? guidePolicy() : pagePolicy())
/** For a guide, where its owner talks to Impulse, so its Book links open that chat. */
const bookReach = async (page: PageRow) => {
  if (page.kind !== 'guide') return {}
  const reach = await reachOf(page.userId).catch(() => undefined)
  return reach ? { reach } : {}
}

/**
 * A request to the files or the invite host. Nobody is signed in here (the session cookie is the app host's
 * alone), so a public page is shown as anyone sees it, with a way to sign in on the app's host, where its
 * owner gets the Share button; a private page is handed to the app's host, which knows who is asking.
 */
async function otherHost(host: 'files' | 'invite', method: string, url: URL, res: ServerResponse): Promise<void> {
  const gone = () => send(res, 404, notFoundHtml('This page isn’t here.', 'The link may be old, or the page may have been removed.'), 'text/html; charset=utf-8')
  if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain')
  if (url.pathname === '/') return void res.writeHead(302, { location: config.siteUrl }).end()
  if (host === 'invite') {
    const token = /^\/j\/([^/]+)\/?$/.exec(url.pathname)?.[1]
    if (!token) return gone()
    const { invitePage } = await import('./web/cards.ts')
    return send(res, 200, await invitePage(decodeURIComponent(token), `${inviteBase()}/j/${token}`), 'text/html; charset=utf-8', { 'cache-control': 'no-store' })
  }
  for (const id of pageIdsIn(url.pathname)) {
    const page = await pages.byId(decodeURIComponent(id))
    if (!page) continue
    if (!openToAll(page)) return void res.writeHead(302, { location: appLink(`/p/${page.id}`), 'cache-control': 'no-store' }).end()
    const stored = await pages.html(page)
    if (stored === undefined) return gone()
    const entered = await enteredFor(page, false)
    const html = render(page, stored, { timeZone: (await users.byId(page.userId).catch(() => undefined))?.timeZone, signIn: appLink(`/signin?next=${encodeURIComponent(`/p/${page.id}`)}`), ...(entered ? { entered } : {}), ...(await bookReach(page)) })
    return send(res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-store', 'content-security-policy': policyFor(page) })
  }
  return gone()
}

/** A Range the media route passes on: one span of bytes ("bytes=0-99", "bytes=500-", "bytes=-500"). Anything else is served whole. */
const ONE_RANGE = /^bytes=(\d+-\d*|-\d+)$/

/**
 * A stored file, by its signed link (storage/media.ts). It is passed through as it comes from storage, a piece at a
 * time and only the part asked for: held whole in memory, as it once was, a few dozen loads of one 64 MB video at the
 * same moment would have used up the server (the app takes files that size since issue #172). One network may have
 * only so many loads going at once; a provider fetching a file to deliver it, or a screen full of pictures, is well
 * within that.
 */
route('GET', '/m/*', async (req, res, ctx) => {
  const key = decodeURIComponent(ctx.params.rest!)
  if (!verifyMedia(key, ctx.url.searchParams.get('s') ?? '')) return send(res, 403, 'forbidden', 'text/plain')
  const done = takeSlot(`media:${clientAddress(req.headers, req.socket.remoteAddress)}`, ceilings.mediaAtOncePerNetwork())
  if (!done) return send(res, 429, 'Too many requests', 'text/plain', { 'retry-after': '2' })
  // The load from storage stops when the reader goes away, and the slot is given back either way.
  const gone = new AbortController()
  res.once('close', () => (gone.abort(), done()))
  const asked = req.headers.range?.trim()
  const range = asked && ONE_RANGE.test(asked) ? asked : undefined
  const o = await openObject(key, { ...(range ? { range } : {}), signal: gone.signal })
  if (o.status === 404) return (void o.body?.cancel().catch(() => {}), send(res, 404, 'Not found', 'text/plain'))
  if (o.status === 416) {
    void o.body?.cancel().catch(() => {})
    const size = (await headObject(key).catch(() => undefined))?.size
    return void res.writeHead(416, size === undefined ? {} : { 'content-range': `bytes */${size}` }).end()
  }
  if (!o.ok) throw new Error(`R2 get ${key} failed: ${o.status}`)
  const stored = o.headers.get('content-type')
  const type = stored && stored !== 'application/octet-stream' ? stored : MIME[extname(key)] ?? 'application/octet-stream'
  // Agent-made files are not trusted as pages on our origin: images and PDFs show inline, the rest download.
  const inline = /^image\/(png|jpeg|gif|webp|heic)$|^application\/pdf$|^audio\/|^video\/(mp4|webm|quicktime)$/.test(type)
  const length = o.headers.get('content-length')
  const part = o.status === 206 ? o.headers.get('content-range') : null
  // An iPhone plays a video or a voice note only from a server that answers for parts of the file.
  res.writeHead(part ? 206 : 200, {
    'content-type': type,
    'cache-control': 'private, max-age=3600',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${key.split('/').pop()}"`,
    'content-security-policy': 'sandbox',
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
    ...(length ? { 'content-length': length } : {}),
    ...(part ? { 'content-range': part } : {}),
  })
  if (!o.body) return void res.end()
  await pipeline(Readable.fromWeb(o.body as never), res).catch(() => {
    /* the reader went away, or storage stopped part-way: the connection is closed, there is nothing to answer */
  })
})

route('GET', '/health', async (req, res) => {
  await one('SELECT 1')
  // A copy whose background work has stopped is not well, though it answers: the host is told, so it can be
  // replaced, and so is whoever looks.
  const { unwell } = await import('./liveness.ts')
  const why = unwell()
  if (why) return json(res, 503, { ok: false, why, replica: REPLICA.slice(0, 8) })
  // `edge` says whether this request came through our Cloudflare edge: a yes or no, to check the edge is set
  // up right before it is made the only door.
  json(res, 200, { ok: true, edge: fromEdge(req.headers), replica: REPLICA.slice(0, 8), up: Math.round((Date.now() - STARTED_AT) / 1000) })
})

// What this copy has counted, in Prometheus's text format, for a scraper with the token (metrics.ts).
route('GET', '/metrics', async (req, res) => {
  const access = metricsAccess(req.headers.authorization)
  if (access === 'off') return send(res, 404, 'Not found', 'text/plain')
  if (access === 'refused') return send(res, 401, 'Unauthorized', 'text/plain')
  send(res, 200, await renderMetrics(), 'text/plain; version=0.0.4; charset=utf-8')
})

// ---- The workspace (static single-page app) ------------------------------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
  '.mp4': 'video/mp4', '.pdf': 'application/pdf', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.csv': 'text/csv',
}
/** Where the built workspace is. Tests point this at a stand-in. */
const dist = () => process.env.IMPULSE_WEB_DIST ?? join(import.meta.dirname, '..', 'web', 'dist')

async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string) {
  const safe = normalize(pathname).replace(/^(\.\.[/\\])+/, '')
  const file = join(dist(), safe)
  const info = await stat(file).catch(() => undefined)
  if (!info?.isFile() || safe.startsWith('/.vite/')) return send(res, 404, 'Not found', 'text/plain')
  // A file whose name carries its own fingerprint never changes: keep it for a year. Any other (the logo, the
  // icons) is kept for a day and then checked against its tag, which costs a few bytes when it has not changed.
  const hashed = safe.startsWith('/assets/')
  // The service worker is checked on every load: a stale one would show old notifications' behaviour for a day.
  const worker = safe === '/sw.js'
  const etag = `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`
  // Fonts are read by generated pages, which run with no origin of their own: a browser only lets such a page
  // use a font the server says anyone may read.
  const headers = { 'cache-control': worker ? 'no-cache' : hashed ? 'public, max-age=31536000, immutable' : 'public, max-age=86400, stale-while-revalidate=604800', etag, ...(safe.startsWith('/fonts/') ? { 'access-control-allow-origin': '*' } : {}) }
  if (req.headers['if-none-match'] === etag) return void res.writeHead(304, headers).end()
  const data = await readFile(file).catch(() => undefined)
  if (!data) return send(res, 404, 'Not found', 'text/plain')
  const type = MIME[extname(file)] ?? 'application/octet-stream'
  // A part of the file, when that is what was asked for. An iPhone plays a video only from a server that
  // answers such requests: it asks for the first two bytes, then for the pieces it needs.
  const part = byteRange(req.headers.range, data.length)
  if (part === 'none') return void res.writeHead(416, { 'content-range': `bytes */${data.length}` }).end()
  if (part) return send(res, 206, data.subarray(part.start, part.end + 1), type, { ...headers, 'accept-ranges': 'bytes', 'content-range': `bytes ${part.start}-${part.end}/${data.length}`, 'content-length': String(part.end - part.start + 1) })
  send(res, 200, data, type, { ...headers, 'accept-ranges': 'bytes', 'content-length': String(data.length) })
}

/** The bytes a `Range` header asks for, out of `size`: undefined for no (or an unreadable) header, 'none' when it asks past the end. */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'none' | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '')
  if (!m || (!m[1] && !m[2])) return undefined
  // "-500" is the last 500 bytes; "500-" is from byte 500 to the end.
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  if (!m[1] && Number(m[2]) === 0) return 'none'
  return start >= size || start > end ? 'none' : { start, end }
}

/** Which file of the app's code each page needs (see `lazyRouteComponent` in web/src/main.tsx). */
const PAGE_CODE: Array<[RegExp, string]> = [
  [/^\/(signin|start)\/?$/, 'src/routes/signin.tsx'],
  // Settings' own pages are in the same file as Settings (see routes/settings.tsx).
  [/^\/settings(\/[a-z]+(-[a-z]+)*)?\/?$/, 'src/routes/settings.tsx'],
  [/^\/(chat|chats)(\/.*)?$/, 'src/routes/chats.tsx'],
  [/^\/vault\/?$/, 'src/routes/vault.tsx'],
  [/^\/(tasks|t\/[\w-]+)\/?$/, 'src/routes/tasks.tsx'],
  [/^\/connections\/?$/, 'src/routes/connections.tsx'],
  [/^\/admin\/?$/, 'src/routes/admin.tsx'],
  [/^\/design\/?$/, 'src/routes/design.tsx'],
  [/^\/profile\/?$/, 'src/routes/profile.tsx'],
  [/^\/shortcut\/?$/, 'src/routes/shortcut.tsx'],
  [/^\/connect\/whatsapp\/?$/, 'src/routes/connect-whatsapp.tsx'],
  [/^\/link-icloud\/?$/, 'src/routes/link-icloud.tsx'],
  [/^\/invite\/[^/]+\/?$/, 'src/routes/invite.tsx'],
  [/^\/s\/[^/]+\/?$/, 'src/routes/secure.tsx'],
  [/^\/c\/[^/]+\/?$/, 'src/routes/connect-link.tsx'],
  [/^\/p\/[^/]+\/share\/?$/, 'src/routes/page-share.tsx'],
]
interface Built { file: string; imports?: string[]; isEntry?: boolean }

/**
 * The app's page, read once per build. Two things are added so the browser can fetch them alongside the page
 * and not discover them one after another: the two typefaces every page uses, and (per page) that page's own
 * code. Without the second, a page's code is asked for only after the app's main file has arrived and run.
 */
let template: { html: string; mtime: number; file: string; manifest: Record<string, Built>; build: string } | undefined
async function pageTemplate(pathname: string): Promise<string | undefined> {
  const file = join(dist(), 'index.html')
  const at = (await stat(file).catch(() => undefined))?.mtimeMs
  if (!at) return undefined
  if (template?.mtime !== at || template.file !== file) {
    let html = await readFile(file, 'utf8')
    const fonts = (await readdir(join(dist(), 'assets')).catch(() => [])).filter((f) => /^(geist|newsreader)-latin-wght-normal-[\w-]+\.woff2$/.test(f))
    html = html.replace('</head>', `${fonts.map((f) => `<link rel="preload" href="/assets/${f}" as="font" type="font/woff2" crossorigin>`).join('')}</head>`)
    const manifest = JSON.parse(await readFile(join(dist(), '.vite', 'manifest.json'), 'utf8').catch(() => '{}')) as Record<string, Built>
    // Which build this page is: the page names its own files by their contents, so any change to the app
    // changes it. The page carries it, and asks now and then whether it is still the latest (see /api/version).
    const build = createHash('sha256').update(html).digest('hex').slice(0, 12)
    html = html.replace('</head>', `<meta name="impulse-build" content="${build}"></head>`)
    template = { html, mtime: at, file, manifest, build }
  }
  const source = PAGE_CODE.find(([p]) => p.test(pathname))?.[1]
  if (!source || !template.manifest[source]) return template.html
  // The page's own file and everything it imports, except the main file, which the page already asks for.
  const files = new Set<string>()
  const walk = (key: string) => {
    const b = template!.manifest[key]
    if (!b || b.isEntry || files.has(b.file)) return
    files.add(b.file)
    for (const i of b.imports ?? []) walk(i)
  }
  walk(source)
  return template.html.replace('</head>', `${[...files].map((f) => `<link rel="modulepreload" href="/${f}">`).join('')}</head>`)
}

/**
 * A page of the app. The server answers what the app would otherwise find out after loading: where a person
 * should be (signed in or not), and what a signed-in page shows. See web/boot.ts.
 */
async function servePage(res: ServerResponse, url: URL, token: string | undefined) {
  let html = await pageTemplate(url.pathname)
  if (!html) return send(res, 503, 'The workspace has not been built yet (npm run web:build).', 'text/plain')
  const { bootFor, embed, isPage, pageRedirect } = await import('./web/boot.ts')
  // A link made to be pasted into a chat says what it is on the card the chat app draws for it.
  const { linkCard, withCard } = await import('./web/cards.ts')
  const card = await linkCard(url.pathname).catch(() => undefined)
  if (card) html = withCard(html, card, url.pathname)
  const type = 'text/html; charset=utf-8'
  // An address the app does not have: its own "not found" page, said as such to browsers and crawlers.
  if (!isPage(url.pathname)) return send(res, 404, html, type, { 'cache-control': 'no-cache' })
  // If the database cannot be asked, the plain page still goes out and the app asks for itself.
  let known = true
  const user = token ? (await signedIn(res, token).catch(() => void (known = false)))?.user : undefined
  // When the database could not be asked, nobody is sent anywhere: the plain page goes out and the app asks.
  const to = known ? pageRedirect(url, user) : undefined
  if (to) return void res.writeHead(302, { location: to, 'cache-control': 'no-store' }).end()
  // Nobody is signed in, and the page says so, so the app does not ask (and a "not signed in" error is not
  // logged in every visitor's browser). If the database could not be asked, the page says nothing either way.
  if (!user) return send(res, 200, known ? embed(html, { me: null }) : html, type, { 'cache-control': 'no-cache' })
  const boot = await bootFor(user, token, url.pathname).catch((err) => void console.error('[page] boot data', String(err).slice(0, 200)))
  // A page with a person's details in it is never kept by a browser or anything between.
  send(res, 200, boot ? embed(html, boot) : html, type, { 'cache-control': 'private, no-store' })
}

// ---- Server ---------------------------------------------------------------

/** Routes that read their own body as bytes (a file upload) instead of as text. */
export const RAW_BODY = new Set<string>()

/** A request's body as bytes, refused past `limit`. */
export async function readBytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new AuthError('Too large.', 413)
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > limit) throw new AuthError('Too large.', 413)
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks)
}

async function readBody(req: IncomingMessage, limit = 5 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > limit) throw new AuthError('Too large.', 413)
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Counts requests that reached the app without coming through the edge, and logs the count once a minute
 * (with a few of the paths). It is how to know when the edge can be made the only door: after the switch to
 * Cloudflare, some resolvers keep sending people to the old address for a while, and closing the door on
 * them refuses real traffic.
 */
const round = { n: 0, paths: new Set<string>(), timer: undefined as ReturnType<typeof setTimeout> | undefined }
function roundTheEdge(path: string) {
  if (!process.env.IMPULSE_EDGE_SECRET) return
  round.n++
  if (round.paths.size < 5) round.paths.add(path.split('/').slice(0, 4).join('/'))
  round.timer ??= setTimeout(() => {
    console.warn(`[edge] ${round.n} request(s) in the last minute did not come through the edge (${edgeOnly() ? 'refused' : 'served'}): ${[...round.paths].join(', ')}`)
    round.n = 0
    round.paths.clear()
    round.timer = undefined
  }, 60_000)
  round.timer.unref?.()
}

/**
 * Headers every response carries, telling the browser what it must not do with our pages:
 * - only ever use HTTPS for this site;
 * - never guess a file's type (a text file that looks like a script is not run);
 * - never show our pages inside another site's frame, where a click can be hijacked;
 * - no plugins, no <base> pointing elsewhere, no form posting to another site;
 * - send only the site's address, not the page's, when following a link out;
 * - no camera; the microphone and location only for our own pages (Chat records voice notes, shares a
 *   location and calls Impulse).
 * Scripts are not restricted here: the workspace loads the human check and analytics from other sites, and a
 * wrong rule would lock everyone out of signing in. A route that sets its own policy (generated pages, media)
 * replaces this one.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(self), microphone=(self), geolocation=(self)',
}

/** A request slower than this is written to the log, so a slow page can be traced to its cause. */
const SLOW_MS = Number(process.env.IMPULSE_SLOW_MS) || 1000
/** An address without the secret part of a link in it, for the log. */
const plainPath = (pathname: string) => pathname.replace(/^\/(s|c|p|j|invite|m)\/[^/]+/, '/$1/…').slice(0, 80)

/**
 * Whether a write may come from this page: our own address, or a developer's own machine. Matched whole, never by
 * its beginning ("http://localhost.example.com" is someone else's site). A request with no Origin is not from a
 * page in a browser, which always sends one with a write to another site.
 */
export function ownOrigin(origin: string | undefined): boolean {
  if (!origin) return true
  return origin === config.publicUrl.replace(/\/$/, '') || /^http:\/\/localhost(:\d{1,5})?$/.test(origin)
}

export async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v)
  // How long the server took, told to the browser (its developer tools show it) and, when slow, to the log.
  const t0 = performance.now()
  const writeHead = res.writeHead
  res.writeHead = function (this: ServerResponse, ...a: unknown[]) {
    if (!this.headersSent) this.setHeader('server-timing', `app;dur=${(performance.now() - t0).toFixed(1)}`)
    return (writeHead as (...x: unknown[]) => ServerResponse).apply(this, a)
  } as typeof res.writeHead
  res.once('finish', () => {
    const ms = performance.now() - t0
    // A live stream (web/live.ts) is open for minutes by design: it is not a slow answer.
    if (ms >= SLOW_MS && !String(res.getHeader('content-type') ?? '').startsWith('text/event-stream')) console.warn(`[slow] ${req.method} ${plainPath(url.pathname)} took ${Math.round(ms)} ms (${res.statusCode})`)
  })
  // Once the edge is the only door (IMPULSE_EDGE_ONLY=1), anything that came round it is refused before any
  // work is done. The host's own health check comes from inside and is let through.
  // /metrics is let through too, behind its own token, so a scraper on the private network can read each copy.
  if (!fromEdge(req.headers) && url.pathname !== '/health' && url.pathname !== '/metrics') {
    roundTheEdge(url.pathname)
    if (edgeOnly()) return send(res, 403, 'Forbidden', 'text/plain')
  }
  try {
    const method = req.method ?? 'GET'
    // The files and invite hosts answer their own kind of link and nothing else (see web/hosts.ts).
    const host = hostOf(req)
    if (host !== 'app' && url.pathname !== '/health' && url.pathname !== '/metrics') return await otherHost(host, method, url, res)
    if (url.pathname.startsWith('/api/webhooks/')) {
      // A network that keeps sending forged provider messages is refused before its body is read.
      const from = clientAddress(req.headers, req.socket.remoteAddress)
      if (forgedBlocked(from)) {
        req.resume()
        return send(res, 429, 'Too many requests', 'text/plain')
      }
      res.once('finish', () => { if (res.statusCode === 401) noteForged(from) })
      res.once('finish', () => webhooks.inc({ source: webhookSource(url.pathname), status: String(res.statusCode) }))
    }
    // A generous check by network address first, before a byte of the body is read or the database is asked who
    // this is: a flood of large bodies or made-up cookies must not reach either. Then the real allowance, below.
    const api = url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/webhooks/')
    if (api && !apiAllowed(`net:${clientAddress(req.headers, req.socket.remoteAddress)}`, 10)) {
      req.resume()
      throw new AuthError('Too many requests. Please slow down.', 429)
    }
    // A file put in Chat is read as bytes by its own route, after the person is known (see web/chat.ts).
    const raw = method === 'GET' || method === 'HEAD' || RAW_BODY.has(url.pathname) || DATA_PATH.test(url.pathname) ? '' : await readBody(req)
    const { token, bearer } = sessionToken(req)
    const ctx: Ctx = { url, raw, params: {}, token, user: undefined, bearer }
    for (const r of routes) {
      if (r.method !== method) continue
      const m = url.pathname.match(r.pattern)
      if (!m) continue
      ctx.params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1] ?? '')]))
      if (!url.pathname.startsWith('/api/webhooks/')) {
        const s = await signedIn(res, token, bearer)
        ctx.user = s?.user
        ctx.page = s?.page ?? false
      }
      // Someone signed in is counted on their own; anyone else by their network address. Many people can share
      // one address (a campus, an office, a mobile carrier), and one busy person must not slow the rest of them.
      if (api && !apiAllowed(ctx.user ? `user:${ctx.user.id}` : clientAddress(req.headers, req.socket.remoteAddress))) {
        throw new AuthError('Too many requests. Please slow down.', 429)
      }
      // Cross-site writes are refused: the API is only for our own pages.
      if (method !== 'GET' && api && !ownOrigin(req.headers.origin)) throw new AuthError('Forbidden.', 403)
      return await r.handler(req, res, ctx)
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' })
    // A page is drawn for a browser, which is known by its cookie only.
    if (method === 'GET' || method === 'HEAD') return /\.[a-z0-9]+$/i.test(url.pathname) ? await serveStatic(req, res, url.pathname) : await servePage(res, url, cookies(req)[COOKIE])
    json(res, 405, { error: 'method not allowed' })
  } catch (err) {
    if (res.headersSent) return void console.error('[server]', err)
    if (err instanceof AuthError) return json(res, err.status, { error: err.message })
    console.error('[server]', req.method, url.pathname, err)
    json(res, 500, { error: 'Something went wrong.' })
  }
}

// ---- WebSocket endpoints (a live call's audio) ---------------------------------

/** The little of a WebSocket that a live endpoint needs; the server's sockets and test stand-ins both fit. */
export interface Socket {
  on(event: 'message' | 'close' | 'error', f: (data?: unknown) => void): unknown
  send(data: string): void
  close(): void
}
const sockets = new Map<string, (ws: Socket, req: IncomingMessage) => void>()
/** Registers a WebSocket endpoint at an exact path. */
export function socket(path: string, handler: (ws: Socket, req: IncomingMessage) => void) {
  sockets.set(path, handler)
}

export async function start(port = config.port) {
  // One failed promise with no catch must not take every page, webhook and call on this copy down with it.
  const { guardProcess } = await import('./crash.ts')
  guardProcess()
  // Other modules register their routes on import (vault, connectors, people, voice).
  await import('./routes.ts')
  const server = createServer((req, res) => void handle(req, res))
  // A connection that dribbles its request in slowly holds a place for as long as it is allowed to. Nothing
  // legitimate takes this long: the largest body is 5 MB.
  server.headersTimeout = 20_000
  server.requestTimeout = 120_000
  server.maxHeadersCount = 100
  const { WebSocketServer } = await import('ws')
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 })
  server.on('upgrade', (req, sock, head) => {
    const handler = sockets.get(new URL(req.url ?? '/', 'http://x').pathname)
    // A live endpoint belongs to the app's host alone: the files and invite hosts answer their own links only.
    if (!handler || hostOf(req) !== 'app' || (edgeOnly() && !fromEdge(req.headers))) return void sock.destroy()
    wss.handleUpgrade(req, sock, head, (ws) => handler(ws as unknown as Socket, req))
  })
  await new Promise<void>((r) => server.listen(port, r))
  console.log(`[server] listening on :${port} (public ${config.publicUrl})`)
  // Things the first visitor would otherwise wait for: Impulse's own addresses (asked of the providers), a
  // database connection, and the page's code.
  void numbers().catch(() => {})
  void q('select 1').catch(() => {})
  void import('./web/boot.ts').catch(() => {})
  let loop: Promise<void> | undefined
  if (process.env.IMPULSE_WORKER !== '0') {
    const { workLoop } = await import('./worker.ts')
    loop = workLoop()
  }
  // Asked to stop (a deploy, or this copy being removed when load falls): take no new work, finish what is
  // running, then go. The host waits for a set time before it stops the process by force.
  let leaving = false
  const leave = async (signal: string) => {
    if (leaving) return
    leaving = true
    const t0 = Date.now()
    // Screens holding a live stream here are let go first, so they reconnect to a copy that is staying.
    const { hub } = await import('./web/live.ts')
    hub.drain()
    const { pageHub } = await import('./web/pagelive.ts')
    pageHub.drain()
    const { stopWorker, runningJobs } = await import('./worker.ts')
    const { inlineRunning } = await import('./gateway/intake.ts')
    console.log(`[shutdown] ${signal} received by ${REPLICA.slice(0, 8)}; ${runningJobs() + inlineRunning()} job(s) running, finishing them`)
    stopWorker()
    const tick = setInterval(() => console.log(`[shutdown] still here after ${Math.round((Date.now() - t0) / 1000)} s; ${runningJobs()} job(s) running`), 5000)
    tick.unref?.()
    await loop?.catch(() => {})
    // Messages this copy took from a webhook and is handling itself: finished, not dropped (gateway/intake.ts).
    const { settleInline } = await import('./gateway/intake.ts')
    await settleInline()
    // Phone calls being carried by this copy are people mid-sentence: wait for them to hang up too.
    const { liveCalls } = await import('./voice/calls.ts')
    while (liveCalls() > 0) await new Promise((r) => setTimeout(r, 1000))
    clearInterval(tick)
    console.log(`[shutdown] done after ${Math.round((Date.now() - t0) / 1000)} s`)
    process.exit(0)
  }
  process.on('SIGTERM', () => void leave('SIGTERM').catch((e) => console.error('[shutdown]', e)))
  process.on('SIGINT', () => void leave('SIGINT').catch((e) => console.error('[shutdown]', e)))
  return server
}


if (import.meta.main) void start().catch((err) => {
  console.error(err)
  process.exit(1)
})
