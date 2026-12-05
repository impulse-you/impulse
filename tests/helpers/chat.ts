// What the tests of Chat's server side share (tests/chatroutes, chatmaps, chatpush): the real server on a port
// of its own, people made straight in the database with a signed-in session, rows put into a conversation as
// another channel would have stored them, and a stand-in for the map services. The harness is the one
// tests/appchat.test.ts uses.
import { hasDb, wipe } from './testdb.ts'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handle } from '../../src/server.ts'
import { closeDb, q } from '../../src/db/pool.ts'
import { users, type User } from '../../src/db/repo.ts'
import { hashToken } from '../../src/web/tokens.ts'
import { config } from '../../src/config.ts'
import '../../src/routes.ts'

export { hasDb, wipe, q, closeDb }
export const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
/** For what needs a kept copy in storage too (R2 is what keeps tiles and places). */
export const withR2 = { skip: hasDb && config.r2.accessKeyId ? false : 'needs the test database and R2' }
export const uuid = () => crypto.randomUUID()
export const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000)

let server: Server | undefined
export let base = ''

/** Starts the app's own request handler on a free port. */
export async function start(): Promise<string> {
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server!.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return base
}
export async function stop() {
  server?.close()
  server?.closeAllConnections()
  if (hasDb) await closeDb()
}

let phones = 0
/** An active account with a name and a signed-in session. Each call is a new person. */
export async function person(name: string | null = 'Sam Rao', phone = `+1202555${String(1000 + ++phones).slice(-4)}`): Promise<{ u: User; cookie: string; token: string }> {
  const u = await users.create(phone, { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: `p${Math.random().toString(36).slice(2, 10)}@mail.impulse.you` })
  await q(`UPDATE users SET name = $2, email = $3 WHERE id = $1`, [u.id, name, `${phone.slice(-4)}@example.com`])
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  return { u: (await users.byId(u.id))!, cookie: `imp_s=${token}`, token }
}

export interface Answer { status: number; etag: string | null; headers: Headers; data: Record<string, any>; text: string }
/** One request as the page makes it: GET without a body, POST with one (JSON, or bytes for a file). */
export async function api(path: string, cookie: string | undefined, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const bytes = body instanceof Uint8Array
  const r = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(cookie ? { cookie } : {}), ...(body === undefined || bytes ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: (bytes ? body : typeof body === 'string' ? body : JSON.stringify(body)) as BodyInit }),
  })
  const text = await r.text()
  let data: Record<string, any> = {}
  try {
    data = JSON.parse(text) ?? {}
  } catch { /* not JSON: `text` has it */ }
  return { status: r.status, etag: r.headers.get('etag'), headers: r.headers, data, text }
}

export interface RowIn { userId: string | null; channel?: string; direction?: 'in' | 'out'; kind?: string; body?: string | null; providerId?: string | null; meta?: Record<string, unknown> | null; minutesAgo?: number; at?: Date; groupId?: string | null; replyTo?: string }
/** A message stored as a channel's adapter would have stored it. Answers its id. */
export async function row(o: RowIn): Promise<string> {
  const [r] = await q<{ id: string }>(
    `INSERT INTO messages (id, user_id, group_id, channel, direction, provider_id, kind, body, meta, reply_to, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [uuid(), o.userId, o.groupId ?? null, o.channel ?? 'whatsapp', o.direction ?? 'in', o.providerId ?? null, o.kind ?? 'text', o.body === undefined ? '' : o.body, o.meta === null ? null : JSON.stringify(o.meta ?? {}), o.replyTo ?? null, o.at ?? at(o.minutesAgo ?? 0)],
  )
  return r!.id
}

/** An app group made through the server by its first member, joined by the others. Answers its id and invite code. */
export async function group(name: string, owner: { cookie: string }, ...others: Array<{ cookie: string }>): Promise<{ id: string; code: string }> {
  const g = await api('/api/chat/groups', owner.cookie, { name })
  if (g.status !== 200) throw new Error(`group not made: ${g.status} ${g.text}`)
  const code = String(g.data.invite).split('/').pop()!
  for (const o of others) {
    const j = await api('/api/chat/join', o.cookie, { code })
    if (j.status !== 200) throw new Error(`group not joined: ${j.status} ${j.text}`)
  }
  return { id: g.data.id, code }
}

/** Puts a counter of src/safety/limits.ts at `count` for today, so the next thing counted is over its ceiling. */
export async function spent(key: string, count: number) {
  await q(`INSERT INTO limits (key, count, reset_at) VALUES ($1, $2, now() + interval '1 day') ON CONFLICT (key) DO UPDATE SET count = $2, reset_at = now() + interval '1 day'`, [key, count])
}

/** Runs `f` with the limits switched on (they are off for the rest of the file), and switches them off again. */
export async function limited<T>(f: () => Promise<T>): Promise<T> {
  process.env.IMPULSE_LIMITS = '1'
  try {
    return await f()
  } finally {
    process.env.IMPULSE_LIMITS = '0'
  }
}

// ---- The services the server asks (maps, places, addresses) -------------------------------------------------

/** The hosts outside Impulse that Chat's server asks. Nothing else is stood in for: storage goes to the real fetch. */
export const OUTSIDE = ['tile.openstreetmap.org', 'photon.komoot.io', 'nominatim.openstreetmap.org']
export interface Asked { url: URL; headers: Headers }
type Answerer = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>
const realFetch = globalThis.fetch
let answerer: Answerer | undefined
/** Every request that reached one of the outside hosts, in order; `unexpected` holds the ones no test had set up. */
export const asked: Asked[] = []
export const unexpected: string[] = []

/**
 * Puts the stand-in in place of fetch for the outside hosts only, for the whole file. Until a test says how they
 * answer (`answer`), a request to one of them is noted as unexpected and answered with an error, so nothing ever
 * reaches the real services. Storage (aws4fetch hands fetch a signed Request) passes through untouched.
 */
export function standIn() {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(href)
    if (!OUTSIDE.includes(url.hostname)) return realFetch(input, init)
    asked.push({ url, headers: new Headers(init?.headers) })
    if (!answerer) {
      unexpected.push(href)
      return new Response('no stand-in set', { status: 599 })
    }
    return answerer(url, init)
  }) as typeof fetch
}
/** How the outside hosts answer for the rest of this test. */
export const answer = (f: Answerer) => void (answerer = f)
/** Forgets the answers and what was asked (call after each test). */
export function resetStandIn() {
  answerer = undefined
  asked.length = 0
}
export const restoreFetch = () => void (globalThis.fetch = realFetch)

/** A tiny real PNG (one transparent pixel), and any bytes said to be one. */
export const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'))
export const png = (body: Uint8Array = PNG, headers: Record<string, string> = {}) => new Response(body as BodyInit, { status: 200, headers: { 'content-type': 'image/png', ...headers } })

process.env.IMPULSE_LIMITS = '0' // limits off unless a test switches them on (see `limited`)
