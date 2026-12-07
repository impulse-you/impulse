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

// ---- One label for a message without words --------------------------------------------------------------------

/** Turns notifications on for a person, on one device. Answers the device's address. */
async function subscribe(cookie: string) {
  const endpoint = `https://fcm.googleapis.com/fcm/send/${uuid()}`
  const r = await api('/api/push/subscribe', cookie, { endpoint, keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } })
  assert.equal(r.status, 200)
  return endpoint
}
/** An app group of a's that b has joined, with its invite code. */
async function group(a: { cookie: string }, b: { cookie: string }) {
  const g = await api('/api/chat/groups', a.cookie, { name: 'Trip' })
  await api('/api/chat/join', b.cookie, { code: String(g.data.invite).split('/').pop() })
  const [x] = await q<{ external_id: string }>(`SELECT external_id FROM groups WHERE id = $1`, [g.data.id])
  return { id: g.data.id as string, code: x!.external_id }
}

test('a message without words is called the same in a quoted reply as on the chat list, and in a notification', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const file = (mime: string, ext: string, name?: string) => ({ url: `r2:inbound/${a.u.id}/${uuid()}.${ext}`, mime, ...(name ? { name } : {}) })
  await row({ userId: a.u.id, providerId: 'p-pdf', meta: { attachments: [file('application/pdf', 'pdf', 'Menu.pdf')] }, minutesAgo: 6 })
  await row({ userId: a.u.id, providerId: 'p-video', meta: { attachments: [file('video/mp4', 'mp4')] }, minutesAgo: 5 })
  await row({ userId: a.u.id, direction: 'out', body: 'Which one?', replyTo: 'p-pdf', minutesAgo: 4 })
  await row({ userId: a.u.id, direction: 'out', body: 'Lovely', replyTo: 'p-video', minutesAgo: 3 })
  const items = (await api('/api/chat', a.cookie)).data.items as Array<{ text: string; reply?: { text: string } }>
  assert.equal(items.find((i) => i.text === 'Which one?')?.reply?.text, 'Menu.pdf', "a reply to a document quotes the document's name")
  assert.equal(items.find((i) => i.text === 'Lovely')?.reply?.text, 'Video')
  // In a group, the others are told a video came, by a member or by the group's Impulse.
  const b = await person({ name: 'Ben Cole' })
  const g = await group(a, b)
  await subscribe(b.cookie)
  await api('/api/chat/send', a.cookie, { id: uuid(), thread: g.id, files: [{ key: `inbound/${a.u.id}/${uuid()}.mp4`, mime: 'video/mp4' }] })
  await new AppChannel().send(g.code, { kind: 'text', text: '', attachments: [{ url: 'r2:outbound/clip.mp4', mime: 'video/mp4' }] })
  assert.deepEqual(pushed.map((p) => p.body.body), ['Asha Rao: Video', 'Impulse: Video'])
})

// ---- One alert loop for a group -------------------------------------------------------------------------------

test("a group's notifications stack as one chat, from a member or its Impulse, and skip whoever muted it or is looking", opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Ben Cole' })
  const c = await person({ name: 'Cy Doe' })
  const d = await person({ name: 'Di Lee' })
  const g = await group(a, b)
  for (const x of [c, d]) await api('/api/chat/join', x.cookie, { code: g.code })
  const [eb, ec, ed] = [await subscribe(b.cookie), await subscribe(c.cookie), await subscribe(d.cookie)]
  // Cy muted the group; Di has it on screen.
  assert.equal((await api('/api/chat/state', c.cookie, { thread: g.id, mute: true })).status, 200)
  await api(`/api/chat?thread=${g.id}`, d.cookie)
  await api('/api/chat/send', a.cookie, { id: uuid(), thread: g.id, text: 'Hotel is booked' })
  await new AppChannel().send(g.code, { kind: 'text', text: 'I added it to the trip' })
  // A message in Ben's own chat with Impulse keeps its own tag.
  await new AppChannel().send(b.u.id, { kind: 'text', text: 'Just you' })
  const to = (e: string) => pushed.filter((p) => p.endpoint === e).map((p) => [p.body.tag, p.body.body])
  assert.deepEqual(to(eb), [[g.id, 'Asha Rao: Hotel is booked'], [g.id, 'Impulse: I added it to the trip'], [b.u.id, 'Just you']])
  assert.deepEqual(to(ec), [], 'a muted member is not alerted')
  assert.deepEqual(to(ed), [], 'nor one looking at the chat')
})

// ---- A body that is not JSON ----------------------------------------------------------------------------------

test('a body that is not JSON is a bad request, not a server error', opts, async (t) => {
  const errors = t.mock.method(console, 'error', () => {})
  const a = await person()
  // Not JSON, or JSON that is not an object: the chat's routes, and the account and passkey routes that parse the same way.
  for (const path of ['/api/chat/send', '/api/chat/card', '/api/push/subscribe', '/api/me', '/api/me/icloud/send', '/api/me/delete']) {
    for (const raw of ['{"id": "half', 'null', '[]', '3']) {
      const r = await api(path, a.cookie, raw)
      assert.equal(r.status, 400, `${path} ${raw}`)
      assert.equal(r.data.error, 'Bad request body.', `${path} ${raw}`)
    }
  }
  assert.deepEqual(errors.mock.calls.filter((c) => c.arguments[0] === '[server]').map((c) => c.arguments.slice(0, 3)), [], 'nothing is logged as a fault of the server')
})
