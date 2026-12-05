// The chat server's refactor (PR #243's architecture review): each rule that used to be written twice is now
// written once, and these hold the places that disagreed to the one rule. Each test failed before its change.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { Readable } from 'node:stream'
import { handle } from '../src/server.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { hashToken } from '../src/web/tokens.ts'
import { config } from '../src/config.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { AppChannel } from '../src/gateway/adapters/app.ts'
import { setSender } from '../src/web/push.ts'
import { pinnedGet, setResolver, setTransport } from '../src/web/preview.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let server: Server
let base = ''
const pushed: Array<{ endpoint: string; body: Record<string, unknown> }> = []
/** Storage is not reached from here: a card or a file is never written to the real bucket by a test. */
const storage = process.env.R2_ACCOUNT_ID

before(async () => {
  process.env.IMPULSE_LIMITS = '0'
  delete process.env.R2_ACCOUNT_ID
  config.push.publicKey = 'BOrLKyMiYRrc6mCDbP3RHI1tMkpAWQbdqA6QVc8fh1Np6ZKpoSoXFgHHLFd6uXXEP0DGwzPp9ld4c4hnhUZ5H7A'
  config.push.privateKey = 'test-private-key'
  setSender(async (sub, payload) => (pushed.push({ endpoint: sub.endpoint, body: JSON.parse(payload) }), 201))
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  pushed.length = 0
  const app = new AppChannel()
  setChannels({ get: (k) => (k === 'whatsapp' ? new FakeChannel('whatsapp') : k === 'app' ? app : undefined) })
  if (hasDb) await wipe()
})
after(async () => {
  if (storage !== undefined) process.env.R2_ACCOUNT_ID = storage
  setTransport(pinnedGet)
  server.close()
  if (hasDb) await closeDb()
})

let n = 0
async function person(o: { status?: 'active' | 'waitlist'; name?: string } = {}) {
  const phone = `+1202555${String(2000 + ++n).slice(-4)}`
  const u = await users.create(phone, { country: 'US', timeZone: 'America/New_York', status: o.status ?? 'active', agentEmail: `r${n}${Math.random().toString(36).slice(2, 6)}@mail.impulse.you` })
  await q(`UPDATE users SET name = $2 WHERE id = $1`, [u.id, o.name ?? `Person ${n}`])
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  return { u, cookie: `imp_s=${token}` }
}
const api = async (path: string, cookie: string | undefined, body?: unknown) => {
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) })
  return { status: r.status, data: (await r.json().catch(() => ({}))) as Record<string, any> }
}
const uuid = () => crypto.randomUUID()
async function row(o: { userId?: string | null; groupId?: string | null; channel?: string; direction?: 'in' | 'out'; kind?: string; body?: string; providerId?: string; meta?: Record<string, unknown>; replyTo?: string; minutesAgo?: number }) {
  const [r] = await q<{ id: string }>(`INSERT INTO messages (id, user_id, group_id, channel, direction, provider_id, kind, body, meta, reply_to, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`, [uuid(), o.userId ?? null, o.groupId ?? null, o.channel ?? 'app', o.direction ?? 'in', o.providerId ?? null, o.kind ?? 'text', o.body ?? '', JSON.stringify(o.meta ?? {}), o.replyTo ?? null, new Date(Date.now() - (o.minutesAgo ?? 1) * 60_000)])
  return r!.id
}

/** Pages asked for while a test runs: every one answers with a card titled "Menu". */
function pages(): string[] {
  const asked: string[] = []
  setResolver(async () => ['93.184.216.34'])
  setTransport(async (url) => (asked.push(url.toString()), { status: 200, headers: { 'content-type': 'text/html' }, body: Readable.from([Buffer.from('<html><head><meta property="og:title" content="Menu"></head></html>')]) }))
  return asked
}

// ---- One access check for messages and accounts ---------------------------------------------------------------

test("a message's link card is made only for an open account, and only for a message the app shows them", opts, async () => {
  const asked = pages()
  const a = await person()
  // An id of the right length that is not a message's id: refused as one that is not theirs.
  for (const id of ['-'.repeat(36), 'f'.repeat(36), 'nope']) assert.equal((await api('/api/chat/preview', a.cookie, { id })).status, 404, id)
  // A WhatsApp group they are in: the app never shows its messages, so it makes no card for them.
  const [wa] = await q<{ id: string }>(`INSERT INTO groups (id, channel, external_id) VALUES ($1, 'whatsapp', 'wa-grp') RETURNING id`, [uuid()])
  await q(`INSERT INTO group_members (group_id, external_id, user_id) VALUES ($1, $2, $2)`, [wa!.id, a.u.id])
  const inWa = await row({ groupId: wa!.id, channel: 'whatsapp', body: `see https://cards.example/${uuid()}` })
  assert.equal((await api('/api/chat/preview', a.cookie, { id: inWa })).status, 404)
  // A person still on the waitlist: no page is fetched for them, from a message or while typing.
  const w = await person({ status: 'waitlist' })
  const theirs = await row({ userId: w.u.id, body: `see https://cards.example/${uuid()}` })
  assert.equal((await api('/api/chat/preview', w.cookie, { id: theirs })).status, 403)
  assert.equal(asked.length, 0, 'no page was fetched for any of these')
  // The app's own messages still get their card: in their chat with Impulse, and in an app group.
  const own = await row({ userId: a.u.id, direction: 'out', body: `see https://cards.example/${uuid()}` })
  assert.equal((await api('/api/chat/preview', a.cookie, { id: own })).data.preview?.title, 'Menu')
  const g = await api('/api/chat/groups', a.cookie, { name: 'Dinner' })
  const inGroup = await row({ groupId: g.data.id, meta: { from: a.u.id }, body: `see https://cards.example/${uuid()}` })
  assert.equal((await api('/api/chat/preview', a.cookie, { id: inGroup })).data.preview?.title, 'Menu')
})
