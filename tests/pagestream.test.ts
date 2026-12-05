// A page people fill in hears others' changes the moment they are saved, over one stream per open page that needs no
// session (src/web/pagelive.ts), instead of asking on a timer. The stream is let in exactly as a read is, at the
// start and again on every change, and each copy hears every change on its one listening connection.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { runInNewContext } from 'node:vm'
import pg from 'pg'
import { handle } from '../src/server.ts'
import '../src/routes.ts'
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { config, databaseUrls } from '../src/config.ts'
import { pages } from '../src/pages/pages.ts'
import { helperScript, ownerToken } from '../src/pages/store.ts'
import { createPageHub, pageHub, type PageHub } from '../src/web/pagelive.ts'

const opts = { skip: hasDb && config.r2.accessKeyId ? false : 'needs the test database and R2' }
let server: Server
let base = ''
before(async () => {
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
const saved = { ...process.env }
beforeEach(async () => {
  for (const k of ['IMPULSE_PAGE_STREAMS_PER_PAGE', 'IMPULSE_PAGE_STREAMS_PER_NETWORK', 'IMPULSE_LIMITS']) delete process.env[k]
  if (hasDb) await wipe()
})
const open: Heard[] = []
afterEach(async () => {
  open.splice(0).forEach((s) => s.close())
  await until(() => pageHub.size() === 0, 'every stream to be let go')
})
const others: Array<{ hub: PageHub; server: Server }> = []
after(async () => {
  Object.assign(process.env, saved)
  for (const o of others) {
    await o.hub.close()
    o.server.closeAllConnections()
    o.server.close()
  }
  await pageHub.close()
  server.closeAllConnections()
  await new Promise<void>((r) => server.close(() => r()))
  await closeDb()
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(f: () => boolean, what: string, ms = 3000) {
  const t0 = Date.now()
  while (!f()) {
    if (Date.now() - t0 > ms) assert.fail(`waited ${ms} ms for ${what}`)
    await sleep(5)
  }
}

type State = { v: number; data: Record<string, unknown>; edit: boolean }
interface Heard { status: number; states: State[]; gone: number; comments: number; retry?: number; ended: boolean; headers: Headers; close(): void }
/** Opens a page's stream as its EventSource does (from a boxed page: Origin null, no cookie), and keeps what it hears. */
async function listen(id: string, o: { t?: string; at?: string; from?: string } = {}): Promise<Heard> {
  const ctl = new AbortController()
  const r = await fetch(`${o.at ?? base}/p/${id}/data/stream${o.t ? `?t=${encodeURIComponent(o.t)}` : ''}`, { headers: { accept: 'text/event-stream', origin: 'null', ...(o.from ? { 'x-real-ip': o.from } : {}) }, signal: ctl.signal })
  const s: Heard = { status: r.status, states: [], gone: 0, comments: 0, ended: false, headers: r.headers, close: () => ctl.abort() }
  open.push(s)
  if (r.status !== 200) {
    await r.text()
    s.ended = true
    return s
  }
  void (async () => {
    const reader = r.body!.getReader()
    const dec = new TextDecoder()
    let buf = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i)
          buf = buf.slice(i + 2)
          if (block.startsWith(':')) s.comments++
          else if (/^event: gone$/m.test(block)) s.gone++
          else for (const line of block.split('\n')) {
            if (line.startsWith('retry: ')) s.retry = Number(line.slice(7))
            if (line.startsWith('data: ')) s.states.push(JSON.parse(line.slice(6)))
          }
        }
      }
    } catch { /* closed by the test */ }
    s.ended = true
  })()
  await until(() => s.states.length > 0, 'the page as it is now')
  return s
}
const save = (id: string, patch: object, t?: string) =>
  fetch(`${base}/p/${id}/data${t ? `?t=${encodeURIComponent(t)}` : ''}`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'null' }, body: JSON.stringify(patch) })

let n = 0
const owner = () => users.create(`+1555000${String(4100 + ++n)}`, { agentEmail: `stream${n}@mail.impulse.you` })
const CHECKLIST = '<ul></ul><script>impulse.watch(function(d){})</script>'

test('a change saved on one device reaches the others on the page at once, as the page now is', opts, async () => {
  const u = await owner()
  const p = await pages.create(u.id, 'Shopping list', CHECKLIST, { isPublic: true })
  const [a, b] = await Promise.all([listen(p.id), listen(p.id)])
  assert.equal(a.headers.get('content-type'), 'text/event-stream; charset=utf-8')
  assert.equal(a.headers.get('access-control-allow-origin'), '*', 'a boxed page may open it')
  assert.deepEqual(a.states, [{ v: 0, data: {}, edit: true }], 'it starts with the page as it is now')
  assert.ok(a.retry && a.retry >= 1000, 'and says how soon to come back when it is let go')
  const t0 = Date.now()
  assert.equal((await save(p.id, { eggs: true })).status, 200)
  await until(() => a.states.length > 1 && b.states.length > 1, 'the tick on both other devices')
  assert.ok(Date.now() - t0 < 1000, `within a second (${Date.now() - t0} ms)`)
  assert.deepEqual(a.states.at(-1), { v: 1, data: { eggs: true }, edit: true })
  // Another page's change is not heard here.
  const q2 = await pages.create(u.id, 'Other list', CHECKLIST, { isPublic: true })
  await save(q2.id, { x: 1 })
  await save(p.id, { milk: true })
  await until(() => a.states.length > 2, 'the second tick')
  assert.deepEqual(a.states.map((s) => s.v), [0, 1, 2])
})

test('a burst of changes is read once for each round, never once for each stream', opts, async () => {
  const u = await owner()
  const p = await pages.create(u.id, 'Sign-up sheet', CHECKLIST, { isPublic: true })
  const streams = await Promise.all(Array.from({ length: 6 }, () => listen(p.id)))
  await Promise.all(Array.from({ length: 10 }, (_, i) => save(p.id, { [`s${i}`]: true })))
  await until(() => streams.every((s) => s.states.at(-1)?.v === 10), 'the last change everywhere')
  for (const s of streams) {
    const vs = s.states.map((x) => x.v)
    assert.deepEqual(vs, [...vs].sort((x, y) => x - y), 'versions only go forward')
    assert.ok(vs.length <= 11)
  }
})

test('the stream is let in as a read is: a private page only for its owner, a guide never', opts, async () => {
  const u = await owner()
  const p = await pages.create(u.id, 'Packing list', CHECKLIST)
  assert.equal((await listen(p.id)).status, 404)
  assert.equal((await listen(p.id, { t: ownerToken(p.id, Date.now() - 8 * 24 * 3600_000) })).status, 404, 'an old token has run out')
  const mine = await listen(p.id, { t: ownerToken(p.id) })
  assert.equal(mine.status, 200)
  assert.equal((await listen('nothere1')).status, 404)
})

test('a page turned private or locked is told at once: link holders are let go, and the lock shows', opts, async () => {
  const u = await owner()
  const p = await pages.create(u.id, 'Guest list', CHECKLIST, { isPublic: true })
  const link = await listen(p.id)
  const mine = await listen(p.id, { t: ownerToken(p.id) })
  await pages.update(u.id, p.id, { dataLocked: true })
  await until(() => link.states.at(-1)?.edit === false, 'the lock on the link holder\'s page')
  assert.equal(mine.states.at(-1)?.edit, true, 'the owner can still change it')
  await pages.update(u.id, p.id, { isPublic: false })
  await until(() => link.gone === 1 && link.ended, 'the link holder let go')
  assert.equal(mine.ended, false, 'the owner stays')
  await save(p.id, { a: 1 }, ownerToken(p.id))
  await until(() => mine.states.at(-1)?.v === 1, 'the owner\'s own change')
})

test('streams are capped per page and per network, on each copy', opts, async () => {
  const u = await owner()
  const p = await pages.create(u.id, 'Poll', CHECKLIST, { isPublic: true })
  process.env.IMPULSE_PAGE_STREAMS_PER_PAGE = '2'
  await listen(p.id, { from: '10.1.0.1' })
  await listen(p.id, { from: '10.1.0.2' })
  const third = await listen(p.id, { from: '10.1.0.3' })
  assert.equal(third.status, 429)
  assert.equal(third.headers.get('access-control-allow-origin'), '*')
  open.splice(0).forEach((s) => s.close())
  await until(() => pageHub.size() === 0, 'the streams let go')
  delete process.env.IMPULSE_PAGE_STREAMS_PER_PAGE
  process.env.IMPULSE_PAGE_STREAMS_PER_NETWORK = '2'
  const others = await Promise.all([1, 2, 3].map((i) => pages.create(u.id, `List ${i}`, CHECKLIST, { isPublic: true })))
  assert.equal((await listen(others[0]!.id, { from: '10.2.0.1' })).status, 200)
  assert.equal((await listen(others[1]!.id, { from: '10.2.0.1' })).status, 200)
  assert.equal((await listen(others[2]!.id, { from: '10.2.0.1' })).status, 429, 'one network holding many')
  assert.equal((await listen(others[2]!.id, { from: '10.2.0.2' })).status, 200, 'another network is not held back')
})

test('a quiet stream gets a comment now and then, and is let go after a while to be opened again', opts, async () => {
  const u = await owner()
  const p = await pages.create(u.id, 'List', CHECKLIST, { isPublic: true })
  const h = createPageHub({ heartbeatMs: 40, maxAgeMs: 300, connect: () => new pg.Client({ connectionString: databaseUrls().direct }) })
  const s2 = createServer((req, res) => {
    const id = /^\/p\/([^/]+)\/data\/stream/.exec(req.url ?? '')?.[1] ?? ''
    void h.serve(req, res, id, new URL(req.url ?? '/', 'http://x'))
  })
  await new Promise<void>((r) => s2.listen(0, r))
  others.push({ hub: h, server: s2 })
  const at = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`
  const s = await listen(p.id, { at })
  await until(() => s.comments >= 2, 'the comments that keep it open')
  await until(() => s.ended, 'the stream let go', 2000)
  // Another copy hears a change saved through this one: one NOTIFY, every copy's listening connection.
  const again = await listen(p.id, { at })
  await save(p.id, { a: 1 })
  await until(() => again.states.at(-1)?.v === 1, 'the change on the other copy')
})

test('a page with the helper never asks on a timer: it holds one stream, and asks once when it comes back into view', () => {
  const timers: number[] = []
  const later: Array<{ f: () => void; ms: number }> = []
  const listening: Record<string, () => void> = {}
  const asked: string[] = []
  const sources: Array<{ url: string; closed: boolean; readyState: number; onmessage?: (e: { data: string }) => void; onerror?: () => void }> = []
  const doc = { hidden: false, addEventListener: (e: string, f: () => void) => (listening[e] = f) }
  const win: Record<string, unknown> = {
    setInterval: (_f: unknown, ms: number) => timers.push(ms),
    setTimeout: (f: () => void, ms: number) => (later.push({ f, ms }), later.length),
    clearTimeout: () => undefined,
    addEventListener: (e: string, f: () => void) => (listening[e] = f),
    document: doc,
    fetch: (u: string) => (asked.push(u), new Promise(() => {})),
    EventSource: class {
      url: string
      closed = false
      readyState = 1
      onmessage?: (e: { data: string }) => void
      onerror?: () => void
      constructor(u: string) {
        this.url = u
        sources.push(this)
      }
      addEventListener() {}
      close() {
        this.closed = true
        this.readyState = 2
      }
    },
    Promise,
  }
  win.window = win
  const js = /<script>([\s\S]*)<\/script>/.exec(helperScript('pg1', { v: 3, data: { a: 1 } }, { canEdit: true }))![1]!
  runInNewContext(js, win)
  const impulse = (win as { impulse: { watch(f: (d: unknown) => void): void } }).impulse
  // A plain page that never uses it opens nothing.
  assert.equal(sources.length, 0)
  impulse.watch(() => {})
  impulse.watch(() => {})
  assert.equal(sources.length, 1, 'one stream, however often it watches')
  assert.match(sources[0]!.url, /\/p\/pg1\/data\/stream$/)
  assert.deepEqual(timers, [], 'no timer at all')
  assert.deepEqual(asked, [])
  // Put away, it lets the stream go; back in view, it asks once and opens a fresh one.
  doc.hidden = true
  listening.visibilitychange!()
  assert.equal(sources[0]!.closed, true)
  doc.hidden = false
  listening.visibilitychange!()
  assert.equal(asked.length, 1)
  assert.match(asked[0]!, /\/p\/pg1\/data\?v=3$/)
  assert.equal(sources.length, 2)
  assert.equal(sources[1]!.closed, false)
  // Refused (a server that is restarting, a cap), the browser gives up for good: it is tried again after a wait
  // that grows, and only then. That is one retry after a failure, not a timer.
  sources[1]!.readyState = 2
  sources[1]!.onerror!()
  assert.equal(later.length, 1)
  assert.ok(later[0]!.ms >= 500 && later[0]!.ms <= 1500, `about a second (${later[0]!.ms} ms)`)
  later[0]!.f()
  assert.equal(sources.length, 3, 'opened again')
  sources[2]!.readyState = 2
  sources[2]!.onerror!()
  assert.ok(later[1]!.ms >= 1000 && later[1]!.ms <= 3000, `longer the second time (${later[1]!.ms} ms)`)
  // Heard from again, the wait starts from the beginning.
  later[1]!.f()
  sources[3]!.onmessage!({ data: JSON.stringify({ v: 4, data: { a: 2 }, edit: true }) })
  sources[3]!.readyState = 2
  sources[3]!.onerror!()
  assert.ok(later[2]!.ms <= 1500)
  assert.deepEqual(timers, [])
})

test('a page printed to a PDF holds no stream: the file is made from the page as it is', () => {
  const sources: string[] = []
  const win: Record<string, unknown> = {
    setInterval: () => 0, setTimeout: () => 0, clearTimeout: () => undefined, addEventListener: () => undefined,
    document: { hidden: false, addEventListener: () => undefined },
    fetch: () => new Promise(() => {}),
    EventSource: class { constructor(u: string) { sources.push(u) } addEventListener() {} close() {} },
    Promise,
  }
  win.window = win
  const js = /<script>([\s\S]*)<\/script>/.exec(helperScript('pg1', { v: 1, data: { a: 1 } }, { canEdit: false, live: false }))![1]!
  runInNewContext(js, win)
  let seen: unknown
  ;(win as { impulse: { watch(f: (d: unknown) => void): void } }).impulse.watch((d) => (seen = d))
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), { a: 1 })
  assert.deepEqual(sources, [])
})

test('a stream that is not read is let go before what waits for it grows, and the rest are told once', opts, async () => {
  const u = await owner()
  const p = await pages.create(u.id, 'List', CHECKLIST, { isPublic: true })
  const h = createPageHub({ connect: () => new pg.Client({ connectionString: databaseUrls().direct }) })
  others.push({ hub: h, server: createServer() })
  const fake = (backlog: () => number) => {
    const out: string[] = []
    let ended = false
    const res = {
      setHeader() {}, writeHead() { return res }, on() { return res },
      write: (x: string) => (out.push(x), true),
      end: () => ((ended = true), res),
      get writableLength() { return backlog() },
      destroyed: false,
      socket: { destroyed: false },
    }
    const req = { headers: {}, socket: { remoteAddress: '10.7.0.1', setNoDelay() {} } }
    return { req, res, out, ended: () => ended }
  }
  let behind = 0
  const slow = fake(() => behind)
  const fine = fake(() => 0)
  await h.serve(slow.req as never, slow.res as never, p.id, new URL('http://x/'))
  await h.serve(fine.req as never, fine.res as never, p.id, new URL('http://x/'))
  assert.equal(h.size(), 2)
  await save(p.id, { a: 'x'.repeat(1000) })
  await h.deliver(p.id)
  assert.ok(slow.out.some((x) => x.includes('"v":1')) && fine.out.some((x) => x.includes('"v":1')))
  behind = 10 * 1024 * 1024
  await save(p.id, { b: 1 })
  await h.deliver(p.id)
  assert.equal(slow.ended(), true, 'the one that reads nothing is let go; it comes back to the page as it is then')
  assert.equal(fine.ended(), false)
  assert.equal(h.size(), 1)
})

test('a page whose reader left while the stream was being opened holds nothing', opts, async () => {
  const u = await owner()
  const p = await pages.create(u.id, 'List', CHECKLIST, { isPublic: true })
  const h = createPageHub({ connect: () => new pg.Client({ connectionString: databaseUrls().direct }) })
  others.push({ hub: h, server: createServer() })
  const res = { setHeader() {}, writeHead() { return res }, on() { return res }, write: () => true, end: () => res, writableLength: 0, destroyed: true, socket: null }
  await h.serve({ headers: {}, socket: { remoteAddress: '10.7.0.2', setNoDelay() {} } } as never, res as never, p.id, new URL('http://x/'))
  assert.equal(h.size(), 0)
})
