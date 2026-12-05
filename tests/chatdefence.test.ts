// The app chat's defences (PR #243): what one account, one network or one crafted page can make the server do is
// bounded. Each test here failed, or could not be written, before its fix.
import { hasDb, wipe } from './helpers/testdb.ts'
import { realR2 } from './helpers/memory-r2.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import http, { createServer, type Server } from 'node:http'
import { gzipSync } from 'node:zlib'
import { Readable } from 'node:stream'
import { handle, ownOrigin } from '../src/server.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { hashToken } from '../src/web/tokens.ts'
import { config } from '../src/config.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { AppChannel } from '../src/gateway/adapters/app.ts'
import { setSender } from '../src/web/push.ts'
import { allow, takeSlot, slotsHeld, used, windows } from '../src/safety/limits.ts'
import { mediaUrl } from '../src/storage/media.ts'
import { carried } from '../src/web/chat.ts'
import { pinnedGet, readTags, safeFetch, setResolver, setTransport, tagsOf, withoutScripts, type Transport } from '../src/web/preview.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let server: Server
let base = ''
let port = 0

before(async () => {
  config.push.publicKey = 'BOrLKyMiYRrc6mCDbP3RHI1tMkpAWQbdqA6QVc8fh1Np6ZKpoSoXFgHHLFd6uXXEP0DGwzPp9ld4c4hnhUZ5H7A'
  config.push.privateKey = 'test-private-key'
  setSender(async () => 201)
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}`
})
/** The ceilings a test sets, put back after it. Limits are on here (the other chat tests turn them off). */
const kept = new Map<string, string | undefined>()
function ceiling(name: string, value: string | number) {
  if (!kept.has(name)) kept.set(name, process.env[name])
  process.env[name] = String(value)
}
beforeEach(async () => {
  for (const [k, v] of kept) v === undefined ? delete process.env[k] : (process.env[k] = v)
  kept.clear()
  ceiling('IMPULSE_LIMITS', '1')
  const app = new AppChannel()
  setChannels({ get: (k) => (k === 'whatsapp' ? new FakeChannel('whatsapp') : k === 'app' ? app : undefined) })
  if (hasDb) await wipe()
})
after(async () => {
  for (const [k, v] of kept) v === undefined ? delete process.env[k] : (process.env[k] = v)
  server.close()
  if (hasDb) await closeDb()
})

let n = 0
async function person(status: 'active' | 'waitlist' = 'active') {
  const phone = `+1202555${String(1000 + ++n).slice(-4)}`
  const u = await users.create(phone, { country: 'US', timeZone: 'America/New_York', status, agentEmail: `d${n}${Math.random().toString(36).slice(2, 6)}@mail.impulse.you` })
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  return { u, cookie: `imp_s=${token}` }
}
const api = async (path: string, cookie: string | undefined, body?: unknown, headers: Record<string, string> = {}) => {
  const raw = body instanceof Uint8Array
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), ...(body === undefined || raw ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: raw ? (body as BodyInit) : JSON.stringify(body) }) })
  return { status: r.status, headers: r.headers, data: (await r.json().catch(() => ({}))) as Record<string, any> }
}
const uuid = () => crypto.randomUUID()
const bytes = (size: number, fill = 7) => new Uint8Array(size).fill(fill)
/** A request made by hand, for what fetch will not send (a size that is not the body's, no size at all). */
function raw(path: string, cookie: string, headers: Record<string, string>, send?: (req: http.ClientRequest) => void): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { cookie, ...headers } }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => done({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', fail)
    send ? send(req) : req.end()
  })
}

// ---- Counters and slots -------------------------------------------------------------------------------------

test('a counter can take an amount at once, and stops at its ceiling', opts, async () => {
  assert.equal(await allow('t:amount', 100, windows.DAY, 60), true)
  assert.equal(await used('t:amount'), 60)
  assert.equal(await allow('t:amount', 100, windows.DAY, 40), true, 'exactly the ceiling is within it')
  assert.equal(await allow('t:amount', 100, windows.DAY, 1), false)
  assert.equal(await allow('t:one', 1, windows.DAY), true, 'one at a time still counts one')
  assert.equal(await allow('t:one', 1, windows.DAY), false)
})

test('slots in flight are held up to the ceiling and given back once', () => {
  ceiling('IMPULSE_LIMITS', '1')
  const a = takeSlot('t:slot', 2)
  const b = takeSlot('t:slot', 2)
  assert.ok(a && b)
  assert.equal(takeSlot('t:slot', 2), undefined, 'a third is refused')
  assert.equal(slotsHeld('t:slot'), 2)
  a()
  a()
  assert.equal(slotsHeld('t:slot'), 1, 'giving the same one back twice frees one, not two')
  assert.ok(takeSlot('t:slot', 2))
  b()
  assert.equal(slotsHeld('t:slot'), 1)
  assert.ok(takeSlot('t:other', 1), 'another holder has its own')
})

// ---- Where a write may come from ------------------------------------------------------------------------------

test('a write is taken only from our own pages: an address that merely begins like one is refused', opts, async () => {
  const own = config.publicUrl.replace(/\/$/, '')
  assert.equal(ownOrigin(own), true)
  assert.equal(ownOrigin('http://localhost:5173'), true)
  assert.equal(ownOrigin('http://localhost'), true)
  assert.equal(ownOrigin(undefined), true, 'not from a page in a browser')
  for (const bad of ['http://localhost.evil.example', 'http://localhost:5173.evil.example', 'http://localhostx', 'https://localhost', `${own}.evil.example`, 'null', 'https://evil.example']) assert.equal(ownOrigin(bad), false, bad)
  const { cookie } = await person()
  const refused = await api('/api/chat/read', cookie, {}, { origin: 'http://localhost.evil.example' })
  assert.equal(refused.status, 403)
  const taken = await api('/api/chat/read', cookie, {}, { origin: 'http://localhost:5173' })
  assert.equal(taken.status, 200)
})

test('a network past its allowance is refused before its body is read or anyone is looked up', opts, async () => {
  // Ten times the API allowance for one network: with 2 a minute, the 21st request in the minute is refused.
  ceiling('IMPULSE_API_PER_MINUTE', 2)
  const from = { 'x-real-ip': '203.0.113.77' }
  const big = JSON.stringify({ text: 'x'.repeat(200_000) })
  let last = 0
  for (let i = 0; i < 21; i++) last = (await fetch(base + '/api/no/such/route', { method: 'POST', headers: { ...from, 'content-type': 'application/json' }, body: big })).status
  assert.equal(last, 429, 'even for a route that does not exist, with no cookie')
  const other = await fetch(base + '/api/no/such/route', { method: 'POST', headers: { 'x-real-ip': '203.0.113.78' }, body: '{}' })
  assert.equal(other.status, 404, 'another network is not held back by it')
})

// ---- Sending ----------------------------------------------------------------------------------------------------

test('messages, reactions and forwards from one person are counted by the minute', opts, async () => {
  ceiling('IMPULSE_CHAT_SENDS_PER_MINUTE', 3)
  const { u, cookie } = await person()
  const other = await person()
  assert.equal((await api('/api/chat/send', cookie, { id: uuid(), text: 'one' })).status, 200)
  assert.equal((await api('/api/chat/send', cookie, { id: uuid(), text: 'two' })).status, 200)
  const [m] = await q<{ id: string }>(`SELECT id FROM messages WHERE user_id = $1 AND body = 'one'`, [u.id])
  assert.equal((await api('/api/chat/react', cookie, { id: m!.id, emoji: '👍' })).status, 200)
  const fourth = await api('/api/chat/send', cookie, { id: uuid(), text: 'four' })
  assert.equal(fourth.status, 429)
  assert.match(fourth.data.error, /fast/)
  assert.equal((await api('/api/chat/react', cookie, { id: m!.id, emoji: '' })).status, 429, 'taking a reaction away counts too')
  assert.equal((await api('/api/chat/forward', cookie, { id: m!.id, to: ['impulse'] })).status, 429)
  const [{ c }] = await q<{ c: number }>(`SELECT count(*)::int AS c FROM messages WHERE user_id = $1 AND direction = 'in' AND kind = 'text'`, [u.id])
  assert.equal(c, 2, 'nothing past the ceiling was stored')
  assert.equal((await api('/api/chat/send', other.cookie, { id: uuid(), text: 'mine' })).status, 200, 'someone else is not held back')
})

// ---- Files ------------------------------------------------------------------------------------------------------

// On the real bucket: the parts and the refusal past the end are R2's own answers, which the server passes on.
// Its key is this person's, made fresh, so files running side by side never share it.
test('a file is stored as it arrives and read back whole, in part, or not at all past its end', opts, async (t) => {
  realR2.on = true
  t.after(() => { realR2.on = false })
  const { cookie } = await person()
  const data = new Uint8Array(300_000).map((_, i) => i % 251)
  const up = await api('/api/chat/upload', cookie, data, { 'content-type': 'image/png', 'x-file-name': 'a.png' })
  assert.equal(up.status, 200)
  const link = new URL(up.data.url)
  const path = link.pathname + link.search
  const whole = await fetch(base + path)
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get('content-length'), '300000')
  assert.equal(whole.headers.get('content-security-policy'), 'sandbox')
  assert.deepEqual(new Uint8Array(await whole.arrayBuffer()), data)
  const part = await fetch(base + path, { headers: { range: 'bytes=10-19' } })
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), 'bytes 10-19/300000')
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()), data.slice(10, 20))
  const tail = await fetch(base + path, { headers: { range: 'bytes=-100' } })
  assert.equal(tail.status, 206)
  assert.equal(tail.headers.get('content-range'), 'bytes 299900-299999/300000')
  const past = await fetch(base + path, { headers: { range: 'bytes=400000-' } })
  assert.equal(past.status, 416)
  assert.equal(past.headers.get('content-range'), 'bytes */300000')
  const odd = await fetch(base + path, { headers: { range: 'bytes=0-9,20-29' } })
  assert.equal(odd.status, 200, 'more than one span is served whole, as before')
  await odd.arrayBuffer()
  assert.equal((await fetch(base + link.pathname + '?s=wrong')).status, 403)
  assert.equal((await fetch(base + link.pathname)).status, 403)
})

test('one network may load only so many stored files at the same moment', opts, async () => {
  ceiling('IMPULSE_MEDIA_AT_ONCE_PER_NETWORK', 1)
  const { cookie } = await person()
  const up = await api('/api/chat/upload', cookie, bytes(2000), { 'content-type': 'image/png' })
  const link = new URL(up.data.url)
  const path = link.pathname + link.search
  const from = { 'x-real-ip': '203.0.113.50' }
  const held = takeSlot('media:203.0.113.50', 1)!
  const busy = await fetch(base + path, { headers: from })
  assert.equal(busy.status, 429)
  assert.equal(busy.headers.get('retry-after'), '2')
  const else1 = await fetch(base + path, { headers: { 'x-real-ip': '203.0.113.51' } })
  assert.equal(else1.status, 200, 'another network loads it')
  await else1.arrayBuffer()
  held()
  const free = await fetch(base + path, { headers: from })
  assert.equal(free.status, 200)
  await free.arrayBuffer()
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(slotsHeld('media:203.0.113.50'), 0, 'the slot is given back when the load is over')
})

test('a file must say its size, and is refused before a byte is read when it is too big, empty or past the day', opts, async () => {
  const { u, cookie } = await person()
  // No size at all (sent in pieces).
  const none = await fetch(base + '/api/chat/upload', { method: 'POST', headers: { cookie, 'content-type': 'image/png' }, body: Readable.toWeb(Readable.from([Buffer.alloc(10)])) as never, duplex: 'half' } as RequestInit)
  assert.equal(none.status, 411)
  // 70 MB said, nothing sent: the answer does not wait for it.
  const huge = await raw('/api/chat/upload', cookie, { 'content-type': 'video/mp4', 'content-length': String(70 * 1024 * 1024) }, (req) => req.flushHeaders())
  assert.equal(huge.status, 413)
  assert.match(huge.body, /up to 64 MB/)
  assert.equal((await api('/api/chat/upload', cookie, new Uint8Array(0), { 'content-type': 'image/png' })).status, 400)
  // A megabyte a day: the second 600 KB does not fit.
  ceiling('IMPULSE_UPLOAD_MB_PER_PERSON_PER_DAY', 1)
  assert.equal((await api('/api/chat/upload', cookie, bytes(600_000), { 'content-type': 'image/png' })).status, 200)
  assert.equal(await used(`upload:kb:${u.id}`), 586)
  const over = await api('/api/chat/upload', cookie, bytes(600_000), { 'content-type': 'image/png' })
  assert.equal(over.status, 429)
  assert.match(over.data.error, /day of files/)
  assert.equal(await used(`upload:kb:${u.id}`), 586, 'a refused file weighs nothing')
  assert.equal((await api('/api/chat/upload', cookie, bytes(100_000), { 'content-type': 'image/png' })).status, 200, 'a smaller one still fits')
})

test('files are counted by the day, and only so many go up at once for one person', opts, async () => {
  const { u, cookie } = await person()
  ceiling('IMPULSE_UPLOADS_AT_ONCE', 1)
  const held = takeSlot(`upload:${u.id}`, 1)!
  const busy = await api('/api/chat/upload', cookie, bytes(1000), { 'content-type': 'image/png' })
  assert.equal(busy.status, 429)
  assert.match(busy.data.error, /at once/)
  held()
  assert.equal((await api('/api/chat/upload', cookie, bytes(1000), { 'content-type': 'image/png' })).status, 200)
  assert.equal(slotsHeld(`upload:${u.id}`), 0, 'its slot is given back')
  ceiling('IMPULSE_UPLOADS_PER_PERSON_PER_DAY', 2)
  assert.equal((await api('/api/chat/upload', cookie, bytes(1000), { 'content-type': 'image/png' })).status, 429, 'two were counted today, the refused one included')
})

test('a file that stops short of the size it said is not kept or weighed', opts, async () => {
  const { u, cookie } = await person()
  const r = await raw('/api/chat/upload', cookie, { 'content-type': 'image/png', 'content-length': '5000' }, (req) => {
    req.write(Buffer.alloc(1000))
    setTimeout(() => req.destroy(), 150)
  }).catch(() => ({ status: 0, body: '' }))
  assert.notEqual(r.status, 200)
  await new Promise((done) => setTimeout(done, 400))
  assert.equal(await used(`upload:kb:${u.id}`), 0)
  assert.equal(slotsHeld(`upload:${u.id}`), 0)
})

test('what costs something to do waits for an open account', opts, async () => {
  const { cookie } = await person('waitlist')
  assert.equal((await api('/api/chat/upload', cookie, bytes(100), { 'content-type': 'image/png' })).status, 403)
  assert.equal((await api('/api/chat/groups', cookie, { name: 'Plans' })).status, 403)
  assert.equal((await api('/api/chat/join', cookie, { code: 'g_aaaaaaaaaaaaaaaa' })).status, 403)
  assert.equal((await api('/api/chat/card', cookie, { url: 'https://example.com' })).status, 403)
  assert.equal((await api('/api/chat/tile/5/1/1', cookie)).status, 403)
  assert.equal((await api('/api/chat/places?lat=1&lon=1', cookie)).status, 403)
  assert.equal((await api('/api/chat/place?lat=1&lon=1', cookie)).status, 403)
  assert.equal((await api('/api/chat', cookie)).status, 200, 'the chat itself still opens')
})

// ---- Groups and devices ---------------------------------------------------------------------------------------

test('a group holds only so many people, and a person is in only so many groups', opts, async () => {
  ceiling('IMPULSE_GROUP_MEMBERS', 2)
  const a = await person()
  const b = await person()
  const c = await person()
  const made = await api('/api/chat/groups', a.cookie, { name: 'Trip' })
  assert.equal(made.status, 200)
  const code = String(made.data.invite).split('/').pop()!
  assert.equal((await api('/api/chat/join', b.cookie, { code })).status, 200)
  const full = await api('/api/chat/join', c.cookie, { code })
  assert.equal(full.status, 409)
  assert.match(full.data.error, /full/)
  assert.equal((await api('/api/chat/join', b.cookie, { code })).status, 200, 'someone already in it is shown it again')
  const [{ m }] = await q<{ m: number }>(`SELECT count(*)::int AS m FROM group_members WHERE group_id = $1`, [made.data.id])
  assert.equal(m, 2)
  ceiling('IMPULSE_GROUP_MEMBERS', 256)
  ceiling('IMPULSE_GROUPS_PER_PERSON', 1)
  assert.equal((await api('/api/chat/groups', a.cookie, { name: 'Second' })).status, 409, 'already in one')
  const mine = await api('/api/chat/groups', c.cookie, { name: 'Mine' })
  assert.equal(mine.status, 200)
  assert.equal((await api('/api/chat/join', c.cookie, { code })).status, 409, 'in one already, cannot join another')
})

test('a person keeps notifications on only so many devices, the newest ones', opts, async () => {
  ceiling('IMPULSE_PUSH_DEVICES_PER_PERSON', 3)
  const { u, cookie } = await person()
  const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) }
  for (let i = 1; i <= 5; i++) {
    assert.equal((await api('/api/push/subscribe', cookie, { endpoint: `https://fcm.googleapis.com/fcm/send/device-${i}`, keys })).status, 200)
    await q(`UPDATE push_subscriptions SET created_at = now() - ($2 || ' minutes')::interval WHERE endpoint = $1`, [`https://fcm.googleapis.com/fcm/send/device-${i}`, String(10 - i)])
  }
  const rows = await q<{ endpoint: string }>(`SELECT endpoint FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at`, [u.id])
  assert.deepEqual(rows.map((r) => r.endpoint.split('-').pop()), ['3', '4', '5'])
})

// ---- A forwarded file -----------------------------------------------------------------------------------------

test('only our own signed link is carried on as a stored file', () => {
  const key = 'inbound/someone/0b8a0f0e-0000-4000-8000-000000000001.jpg'
  assert.equal(carried({ url: `r2:${key}`, mime: 'image/jpeg' })?.url, `r2:${key}`)
  assert.equal(carried({ url: mediaUrl(key), mime: 'image/jpeg' })?.url, `r2:${key}`)
  const signed = new URL(mediaUrl(key))
  assert.equal(carried({ url: `https://evil.example${signed.pathname}${signed.search}` }), undefined, 'another site, even with a real signature')
  assert.equal(carried({ url: `${signed.origin}${signed.pathname}?s=${'x'.repeat(32)}` }), undefined, 'our address with a wrong signature')
  assert.equal(carried({ url: `${signed.origin}${signed.pathname}` }), undefined, 'our address with none')
  assert.equal(carried({ url: `${signed.origin}/m/tiles/3/1/1.png?s=${signed.searchParams.get('s')}` }), undefined, 'a signature for another file')
  assert.equal(carried({ url: 'https://example.com/photo.jpg' }), undefined)
  assert.equal(carried({ url: 'not a link' }), undefined)
  assert.equal(carried({}), undefined)
})

// ---- A page someone else chose --------------------------------------------------------------------------------

test('the connection goes to the address that was checked, whatever the name answers later', async () => {
  // A name that answers a public address when checked and a private one afterwards (DNS rebinding).
  let asked = 0
  setResolver(async () => (asked++ === 0 ? ['93.184.216.34'] : ['127.0.0.1']))
  const seen: Array<{ host: string; address: string }> = []
  const page: Transport = async (url, address) => (seen.push({ host: url.hostname, address }), { status: 200, headers: { 'content-type': 'text/html' }, body: Readable.from([Buffer.from('<title>Hi</title>')]) })
  setTransport(page)
  try {
    const got = await safeFetch('https://rebind.example/', { limit: 1000, accept: 'text/html' })
    assert.equal(got.data.toString(), '<title>Hi</title>')
    assert.deepEqual(seen, [{ host: 'rebind.example', address: '93.184.216.34' }])
    assert.equal(asked, 1, 'the name is looked up once, by the check')
  } finally {
    setTransport(pinnedGet)
  }
})

test('the real transport connects where it is told, not where the name points', async () => {
  const local = createServer((req, res) => void res.writeHead(200, { 'content-type': 'text/plain', 'x-host': String(req.headers.host) }).end('reached'))
  await new Promise<void>((r) => local.listen(0, '127.0.0.1', r))
  try {
    const at = (local.address() as AddressInfo).port
    // This name resolves nowhere: only the address given can have answered.
    const a = await pinnedGet(new URL(`http://name-that-does-not-resolve.invalid:${at}/x`), '127.0.0.1', { headers: {}, signal: AbortSignal.timeout(3000) })
    assert.equal(a.status, 200)
    assert.equal(a.headers['x-host'], `name-that-does-not-resolve.invalid:${at}`, 'the site still sees its own name')
    let body = ''
    for await (const c of a.body) body += c
    assert.equal(body, 'reached')
  } finally {
    local.close()
  }
})

test('a fetch of someone else\'s address checks every hop, unpacks, and stops at its size', async () => {
  const answers = new Map<string, () => { status: number; headers: Record<string, string>; body: Readable }>()
  const hops: string[] = []
  setTransport(async (url) => (hops.push(url.toString()), answers.get(url.toString())!()))
  setResolver(async (host) => (host === 'inside.example' ? ['10.0.0.5'] : ['93.184.216.34']))
  const ok = (body: Buffer | string, headers: Record<string, string> = {}) => () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers }, body: Readable.from([Buffer.from(body)]) })
  const to = (where: string) => () => ({ status: 302, headers: { location: where }, body: Readable.from([]) })
  try {
    answers.set('https://a.example/', to('/b'))
    answers.set('https://a.example/b', ok(gzipSync('<title>Packed</title>'), { 'content-encoding': 'gzip' }))
    const got = await safeFetch('https://a.example/', { limit: 10_000, accept: 'text/html' })
    assert.equal(got.data.toString(), '<title>Packed</title>')
    assert.equal(got.type, 'text/html')
    assert.equal(got.url, 'https://a.example/b')
    // A redirect into our own network is refused at the check, before any connection.
    hops.length = 0
    answers.set('https://c.example/', to('http://inside.example/admin'))
    await assert.rejects(safeFetch('https://c.example/', { limit: 1000, accept: '*/*' }), /private address/)
    assert.deepEqual(hops, ['https://c.example/'])
    await assert.rejects(safeFetch('http://127.0.0.1/', { limit: 1000, accept: '*/*' }), /private address/)
    await assert.rejects(safeFetch('http://[::1]/', { limit: 1000, accept: '*/*' }), /private address/)
    await assert.rejects(safeFetch('https://a.example:22/', { limit: 1000, accept: '*/*' }), /unusual port/)
    await assert.rejects(safeFetch('ftp://a.example/', { limit: 1000, accept: '*/*' }), /not a web address/)
    await assert.rejects(safeFetch('https://user:pw@a.example/', { limit: 1000, accept: '*/*' }), /not a web address/)
    // Four redirects is one too many.
    for (const n of [1, 2, 3, 4]) answers.set(`https://loop.example/${n}`, to(`/${n + 1}`))
    await assert.rejects(safeFetch('https://loop.example/1', { limit: 1000, accept: '*/*' }), /too many redirects/)
    answers.set('https://d.example/', () => ({ status: 302, headers: {}, body: Readable.from([]) }))
    await assert.rejects(safeFetch('https://d.example/', { limit: 1000, accept: '*/*' }), /redirect without a place/)
    answers.set('https://e.example/', () => ({ status: 404, headers: {}, body: Readable.from([]) }))
    await assert.rejects(safeFetch('https://e.example/', { limit: 1000, accept: '*/*' }), /status 404/)
    // Too large: by what it says, by what arrives, and by what a small packed body grows into.
    answers.set('https://f.example/', ok('x', { 'content-length': '5000' }))
    await assert.rejects(safeFetch('https://f.example/', { limit: 1000, accept: '*/*' }), /too large/)
    answers.set('https://g.example/', ok('y'.repeat(5000)))
    await assert.rejects(safeFetch('https://g.example/', { limit: 1000, accept: '*/*' }), /too large/)
    answers.set('https://h.example/', ok(gzipSync('z'.repeat(200_000)), { 'content-encoding': 'gzip' }))
    await assert.rejects(safeFetch('https://h.example/', { limit: 1000, accept: '*/*' }), /too large/)
  } finally {
    setTransport(pinnedGet)
  }
})

test('a page built to stall the tag reader is read in one pass', () => {
  const mb = 1024 * 1024
  const hostile = ['<script>'.repeat(mb / 8), '<meta '.repeat(mb / 6), '<title'.repeat(mb / 6), '<link '.repeat(mb / 6), '<script>a</script>'.repeat(mb / 18) + '<meta ']
  for (const html of hostile) {
    const t0 = performance.now()
    readTags(html, 'https://x.example/')
    const ms = performance.now() - t0
    assert.ok(ms < 1500, `${html.slice(0, 12)}… took ${Math.round(ms)} ms (it took tens of seconds before)`)
  }
})

test('the tag reader still finds what a real page says', () => {
  const far = `<html><head><script>var s = "</head>";</script>${'<style>a{}</style>'.repeat(20_000)}<meta property="og:title" content="Team &amp; sync"><meta name="description" content="Join"><meta property="og:image" content="/pic.png"><link rel="shortcut icon" href="/i.ico"><title>Plain</title></head><body><meta property="og:title" content="in the body"></body></html>`
  assert.deepEqual(readTags(far, 'https://meet.example/abc'), { icon: 'https://meet.example/i.ico', title: 'Team & sync', image: 'https://meet.example/pic.png', description: 'Join' })
  assert.equal(readTags('<title>Only a  title</title>', 'https://x.example/').title, 'Only a title')
  assert.equal(readTags('<head><TITLE lang="en">Upper</TITLE></head>', 'https://x.example/').title, 'Upper')
  assert.equal(readTags('<metadata property="og:title" content="no"><title>Yes</title>', 'https://x.example/').title, 'Yes', '<metadata> is not <meta>')
  assert.equal(readTags('<meta property="og:title" content="first"><meta property="og:title" content="second">', 'https://x.example/').title, 'first')
  assert.equal(readTags(`<meta property="og:title" content="${'a'.repeat(5000)}"><title>Short</title>`, 'https://x.example/').title, 'Short', 'a tag longer than a real one is passed over')
  assert.equal(readTags('<title>No end', 'https://x.example/').title, undefined)
  assert.equal(readTags('', 'https://x.example/').icon, 'https://x.example/favicon.ico')
  assert.equal(withoutScripts('a<script>b</script>c<SCRIPT src=x>d</SCRIPT >e'), 'ace')
  assert.equal(withoutScripts('a<script>never ends'), 'a')
  assert.equal(withoutScripts('a<script>b</script'), 'a')
  assert.deepEqual(tagsOf('<meta a><META b><metax c><meta d', 'meta'), ['<meta a>', '<META b>'])
})
