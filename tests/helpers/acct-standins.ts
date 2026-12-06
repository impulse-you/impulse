// Stand-ins for everything outside the app, for the account, connection and page tests. The app's .env holds
// live keys (Twilio, WhatsApp, Turnstile, Google KMS, R2, E2B, the model), and several of its default paths
// would use them. Installing these first means none can: every outgoing request goes through one router that
// answers for the test server itself, an in-memory R2, and whatever provider a test names; anything else is
// refused and written down, and each file checks that list is empty.
import { hasDb, wipe } from './testdb.ts'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Storage needs names to sign with; nothing signed with these leaves the process.
process.env.R2_ACCOUNT_ID ||= 'test-account'
process.env.R2_ACCESS_KEY_ID ||= 'test-key'
process.env.R2_SECRET_ACCESS_KEY ||= 'test-secret'
delete process.env.IMPULSE_ALERT_EMAIL
delete process.env.IMPULSE_ADMIN_PHONES

const { config } = await import('../../src/config.ts')
const { setKek, LocalKek } = await import('../../src/vault/kms.ts')
const { setChannels } = await import('../../src/gateway/channels.ts')
const { FakeChannel } = await import('../../src/gateway/fake.ts')
const { AppChannel } = await import('../../src/gateway/adapters/app.ts')
const { providers, forgetNumbers } = await import('../../src/gateway/numbers.ts')
const { uninstall } = await import('./model.ts')
const { hashToken } = await import('../../src/web/tokens.ts')
const { q } = await import('../../src/db/pool.ts')
const { users } = await import('../../src/db/repo.ts')

export { hasDb, wipe }
export const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }

// ---- The network ----------------------------------------------------------------------------------------

const realFetch = globalThis.fetch
type Handler = (req: Request) => Response | Promise<Response>
const handlers: Array<{ match: (url: string) => boolean; handler: Handler }> = []
/** Requests that nothing here answers: each file asserts this stays empty. */
export const stray: string[] = []
/** Every request a provider stand-in answered, in order. */
export const calls: Array<{ method: string; url: string; body: string; headers: Record<string, string> }> = []

/** Answers requests whose address starts with `prefix` (or matches it), until `reset()`. */
export function on(prefix: string | RegExp, handler: Handler) {
  handlers.push({ match: (u) => (typeof prefix === 'string' ? u.startsWith(prefix) : prefix.test(u)), handler })
}

export const r2 = new Map<string, { data: Uint8Array; type: string; meta: Record<string, string>; at?: Date }>()
/** Keys whose delete storage refuses (a 500), by prefix: for a test of a storage failure part way through an erase. */
export const failingDeletes = new Set<string>()
const R2_HOST = /^https:\/\/[^/]+\.r2\.cloudflarestorage\.com\//

async function storage(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const [, bucket, ...rest] = url.pathname.split('/')
  if (bucket !== config.r2.bucket) return new Response('no such bucket', { status: 404 })
  if (!rest.length || (rest.length === 1 && rest[0] === '')) {
    const prefix = url.searchParams.get('prefix') ?? ''
    const keys = [...r2.keys()].filter((k) => k.startsWith(prefix))
    return new Response(`<ListBucketResult>${keys.map((k) => `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><LastModified>${(r2.get(k)!.at ?? new Date(0)).toISOString()}</LastModified></Contents>`).join('')}<IsTruncated>false</IsTruncated></ListBucketResult>`)
  }
  const key = rest.map(decodeURIComponent).join('/')
  if (req.method === 'PUT') {
    const meta: Record<string, string> = {}
    req.headers.forEach((v, k) => { if (k.startsWith('x-amz-meta-')) meta[k.slice(11)] = v })
    r2.set(key, { data: new Uint8Array(await req.arrayBuffer()), type: req.headers.get('content-type') ?? 'application/octet-stream', meta, at: new Date() })
    return new Response(null, { status: 200 })
  }
  if (req.method === 'DELETE') {
    if ([...failingDeletes].some((p) => key.startsWith(p))) return new Response('InternalError', { status: 500 })
    r2.delete(key)
    return new Response(null, { status: 204 })
  }
  const o = r2.get(key)
  if (!o) return new Response('not found', { status: 404 })
  const headers: Record<string, string> = { 'content-type': o.type, 'content-length': String(o.data.length) }
  for (const [k, v] of Object.entries(o.meta)) headers[`x-amz-meta-${k}`] = v
  return new Response(req.method === 'HEAD' ? null : (o.data as BodyInit), { status: 200, headers })
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input)
  if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) return realFetch(input, init)
  const req = input instanceof Request ? input : new Request(url, init)
  if (R2_HOST.test(url)) return storage(req)
  for (const h of [...handlers].reverse()) {
    if (!h.match(url)) continue
    const body = await req.clone().text().catch(() => '')
    const headers: Record<string, string> = {}
    req.headers.forEach((v, k) => (headers[k] = v))
    calls.push({ method: req.method, url, body, headers })
    return h.handler(req)
  }
  stray.push(`${req.method} ${url}`)
  throw new Error(`No stand-in for ${req.method} ${url}: a test may not reach a real service.`)
}) as typeof fetch

export const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

// ---- Everything else that would leave the process --------------------------------------------------------

setKek(new LocalKek())
uninstall()
config.e2bKey = undefined
config.sessionSecret ??= 'test-session-secret'
config.turnstile.secret = 'test-turnstile-secret'
config.turnstile.siteKey = 'test-site-key'
providers.whatsapp = async () => '+15550100200'
providers.telegram = async () => undefined
providers.imessage = async () => undefined
delete process.env.WHATSAPP_DISPLAY_NUMBER
delete process.env.TELEGRAM_BOT_USERNAME
delete process.env.LINQ_NUMBER
forgetNumbers()

/** Sign-in codes as they were sent: the fake SMS and the fake WhatsApp sign-in number record them here. */
export const codesSent: Array<{ phone: string; code: string; via: 'sms' | 'whatsapp' }> = []
export const sender = { failSms: false, failWhatsApp: false }
export const wa = new FakeChannel('whatsapp')
const app = new AppChannel()
const sms = { sms: async (phone: string, text: string) => { if (sender.failSms) throw new Error('sms down'); codesSent.push({ phone, code: /\b(\d{6})\b/.exec(text)![1]!, via: 'sms' }) } }
const whatsappSignin = { sendCode: async (phone: string, code: string) => { if (sender.failWhatsApp) throw new Error('whatsapp down'); codesSent.push({ phone, code, via: 'whatsapp' }) } }
export const liveChannels = { get: (k: string) => (k === 'whatsapp' ? wa : k === 'app' ? app : undefined), sms, whatsappSignin }
setChannels(liveChannels as never)

/** Clears what a test left in the stand-ins (not the database). */
export function reset() {
  handlers.length = 0
  calls.length = 0
  codesSent.length = 0
  wa.sent.length = 0
  sender.failSms = false
  sender.failWhatsApp = false
  r2.clear()
  failingDeletes.clear()
  setChannels(liveChannels as never)
  // The human check: "ok" passes, anything else fails.
  on('https://challenges.cloudflare.com/turnstile/v0/siteverify', async (req) => jsonResponse({ success: new URLSearchParams(await req.text()).get('response') === 'ok' }))
}
reset()

// ---- The app's server and its people -----------------------------------------------------------------------

let server: Server | undefined
export let base = ''
export async function startServer() {
  const { handle } = await import('../../src/server.ts')
  await import('../../src/routes.ts')
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server!.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return base
}
export async function stopServer() {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
}

/** A stand-in for the built workspace, so page addresses reach the server's own redirects. */
export function fakeDist() {
  const dist = mkdtempSync(join(tmpdir(), 'impulse-acct-dist-'))
  mkdirSync(join(dist, 'assets'))
  writeFileSync(join(dist, 'index.html'), '<!doctype html><html lang="en"><head><title>Impulse</title><meta name="description" content="The workspace"></head><body><div id="root"></div></body></html>')
  process.env.IMPULSE_WEB_DIST = dist
  return dist
}

let n = 0
/** Someone with an account and a sign-in of a day; `cookie` is what their browser sends. */
export async function person(o: { phone?: string; name?: string | null; email?: string | null; status?: string; timeZone?: string } = {}) {
  n++
  const phone = o.phone ?? `+1202555${String(3000 + n).padStart(4, '0')}`
  const u = await users.create(phone, { country: 'US', timeZone: o.timeZone ?? 'America/New_York', status: o.status ?? 'active', agentEmail: `acct${n}${Math.random().toString(36).slice(2, 6)}@mail.impulse.you` })
  await q(`UPDATE users SET name = $2, email = $3 WHERE id = $1`, [u.id, o.name === undefined ? `Person ${n}` : o.name, o.email === undefined ? `p${n}@example.com` : o.email])
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  return { u: (await users.byId(u.id))!, token, cookie: `imp_s=${token}` }
}

export type Answer = { status: number; data: Record<string, any>; headers: Headers; location: string | null }
/** Calls the app as its pages do: GET without a body, POST with JSON. */
export async function api(path: string, o: { cookie?: string; body?: unknown; method?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
  const method = o.method ?? (o.body === undefined ? 'GET' : 'POST')
  const r = await realFetch(base + path, { method, redirect: 'manual', headers: { ...(o.cookie ? { cookie: o.cookie } : {}), ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...(o.headers ?? {}) }, ...(method === 'GET' ? {} : { body: JSON.stringify(o.body ?? {}) }) })
  const text = await r.text()
  let data: Record<string, any> = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { text } }
  return { status: r.status, data, headers: r.headers, location: r.headers.get('location') }
}

/** Rows in `table` that belong to `userId` (by `column`). */
export const rows = async (table: string, userId: string, column = 'user_id') => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [userId]))[0]!.n
