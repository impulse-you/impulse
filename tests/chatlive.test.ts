// Chat's live connection (src/web/live.ts, src/db/changes.ts): a signed-in tab's stream hears which of its chats
// changed the moment a write is made, on whichever copy of the server holds it, and nothing about anyone else's.
// Through the real server and database; a second hub with its own listening connection stands in for another copy.
import { after, afterEach, before, beforeEach, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { api, base, group, hasDb, limited, opts, person, q, spent, start, stop, wipe } from './helpers/chat.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { AppChannel, appOpen } from '../src/gateway/adapters/app.ts'
import { messages, jobs } from '../src/db/repo.ts'
import { changed, decode, encode, sent } from '../src/db/changes.ts'
import { createHub, hub, type Hub, type LiveEvent } from '../src/web/live.ts'
import { db } from '../src/db/pool.ts'
import { session, AuthError } from '../src/web/auth.ts'
import { onJob, runJob } from '../src/worker.ts'

before(async () => {
  await start()
})
beforeEach(async () => {
  const wa = new FakeChannel('whatsapp')
  const app = new AppChannel()
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'app' ? app : undefined) })
  if (hasDb) await wipe()
})
const others: Array<{ hub: Hub; server: Server }> = []
after(async () => {
  for (const o of others) {
    await o.hub.close()
    o.server.closeAllConnections()
    o.server.close()
  }
  await hub.close()
  await stop()
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(f: () => boolean, what: string, ms = 3000) {
  const t0 = Date.now()
  while (!f()) {
    if (Date.now() - t0 > ms) assert.fail(`waited ${ms} ms for ${what}`)
    await sleep(5)
  }
}

interface Listening { status: number; events: LiveEvent[]; comments: number; ended: boolean; body?: Record<string, unknown>; headers: Headers; close(): void }
/** Opens a stream as the page's EventSource does, and keeps what it hears. Resolves once it is ready. */
async function listen(cookie: string | undefined, o: { at?: string; open?: boolean } = {}): Promise<Listening> {
  const ctl = new AbortController()
  const r = await fetch(`${o.at ?? base}/api/chat/stream${o.open ? '?open=1' : ''}`, { headers: { accept: 'text/event-stream', ...(cookie ? { cookie } : {}) }, signal: ctl.signal })
  const s: Listening = { status: r.status, events: [], comments: 0, ended: false, headers: r.headers, close: () => ctl.abort() }
  if (r.status !== 200) {
    s.body = (await r.json()) as Record<string, unknown>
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
          else for (const line of block.split('\n')) if (line.startsWith('data: ')) s.events.push(JSON.parse(line.slice(6)))
        }
      }
    } catch { /* closed by the test */ }
    s.ended = true
  })()
  await until(() => s.events.length > 0, 'ready')
  assert.deepEqual(s.events, [{ t: 'ready' }])
  return s
}
const heard = (s: Listening) => s.events.slice(1)
const streams: Listening[] = []
async function open(cookie: string | undefined, o: { at?: string; open?: boolean } = {}) {
  const s = await listen(cookie, o)
  streams.push(s)
  return s
}
// Each test's streams end with it. A stream left open keeps its copy's heartbeat marking its person as looking
// (every 100 ms on a copy made with a short seenEveryMs), on the same pool as everything else: a later test that
// counts the statements one request makes counted that write too whenever it fell inside the request.
afterEach(async () => {
  streams.splice(0).forEach((s) => s.close())
  await until(() => hub.size() === 0 && others.every((o) => o.hub.size() === 0), 'every stream to be let go')
})
after(() => streams.forEach((s) => s.close()))

/** Another copy of the server: its own hub, listening on its own connection, behind its own port. */
async function copy(o: Parameters<typeof createHub>[0] = {}): Promise<{ hub: Hub; at: string }> {
  const h = createHub(o)
  const server = createServer(async (req, res) => {
    const token = /imp_s=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    try {
      await h.serve(req, res, (await session(token))?.user, token, new URL(req.url ?? '/', 'http://x'))
    } catch (err) {
      res.writeHead(err instanceof AuthError ? err.status : 500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: (err as Error).message }))
    }
  })
  await new Promise<void>((r) => server.listen(0, r))
  others.push({ hub: h, server })
  return { hub: h, at: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

const message = (o: { userId?: string; groupId?: string; body?: string }) =>
  messages.add({ userId: o.userId ?? null, groupId: o.groupId ?? null, channel: 'app', direction: 'out', providerId: null, replyTo: null, kind: 'text', body: o.body ?? 'hello', meta: null, taskId: null })

// ---- Who hears what -----------------------------------------------------------------------------------------

test('a message written for a person reaches their open stream as a thread change, and nobody else hears it', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  // Two tabs opening at the same moment.
  const [sa, sa2] = await Promise.all([open(a.cookie), open(a.cookie)])
  const sb = await open(b.cookie)
  assert.equal(sa.headers.get('content-type'), 'text/event-stream; charset=utf-8')
  assert.equal(sa.headers.get('cache-control'), 'no-cache, no-transform')
  await message({ userId: a.u.id, body: 'Your table is booked' })
  await until(() => heard(sa).length > 0 && heard(sa2).length > 0, 'the change on both of her tabs')
  assert.deepEqual(heard(sa), [{ t: 'thread', id: 'impulse' }])
  assert.deepEqual(heard(sa2), [{ t: 'thread', id: 'impulse' }])
  await message({ userId: b.u.id })
  await until(() => heard(sb).length > 0, 'his own change')
  assert.deepEqual(heard(sb), [{ t: 'thread', id: 'impulse' }], 'only his own')
  assert.deepEqual(heard(sa), [{ t: 'thread', id: 'impulse' }], 'his message is not hers')
})

test('a message in an app group reaches every member’s stream and nobody outside it', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const c = await person('Cy Doe')
  const g = await group('Goa', a, b)
  const sb = await open(b.cookie)
  const sc = await open(c.cookie)
  const r = await api('/api/chat/send', a.cookie, { id: crypto.randomUUID(), text: 'Flights?', thread: g.id })
  assert.equal(r.status, 200)
  await until(() => heard(sb).some((e) => e.t === 'thread'), 'the group change')
  assert.ok(heard(sb).every((e) => 'id' in e && e.id === g.id), JSON.stringify(heard(sb)))
  await message({ userId: c.u.id })
  await until(() => heard(sc).length > 0, 'his own change')
  assert.deepEqual(heard(sc), [{ t: 'thread', id: 'impulse' }], 'the group’s message never reached him')
})

test('two copies of the server each deliver to the streams they hold, from writes made anywhere', opts, async () => {
  const two = await copy()
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const sa = await open(a.cookie)
  const sb = await open(b.cookie, { at: two.at })
  assert.equal(hub.size() >= 1 && two.hub.size() === 1, true)
  await message({ userId: b.u.id })
  await until(() => heard(sb).length > 0, 'the other copy')
  await message({ userId: a.u.id })
  await until(() => heard(sa).length > 0, 'this copy')
  assert.deepEqual([heard(sa), heard(sb)], [[{ t: 'thread', id: 'impulse' }], [{ t: 'thread', id: 'impulse' }]])
})

test('Impulse starting and finishing a reply is heard as typing, in a person’s chat and in a group', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Goa', a, b)
  const sb = await open(b.cookie)
  onJob('group_turn', async () => {})
  await jobs.add('group_turn', null, { groupId: g.id })
  await runJob((await jobs.claim('copy-a'))!)
  await until(() => heard(sb).filter((e) => e.t === 'typing').length >= 1, 'typing')
  assert.ok(heard(sb).every((e) => e.t === 'typing' && e.id === g.id))
  // A reply that ended in an error still takes "typing" away.
  const n = heard(sb).length
  onJob('group_turn', async () => { throw new Error('nothing to say') })
  await jobs.add('group_turn', null, { groupId: g.id })
  await runJob((await jobs.claim('copy-a'))!)
  await until(() => heard(sb).length >= n + 1, 'typing again')
  assert.ok(heard(sb).every((e) => e.t === 'typing' && e.id === g.id))
})

test('reading, keeping and joining are heard by the person’s other tabs', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const sa = await open(a.cookie)
  assert.equal((await api('/api/chat/read', a.cookie, {})).status, 200)
  await until(() => heard(sa).length > 0, 'read')
  assert.deepEqual(heard(sa), [{ t: 'read', id: 'impulse' }])
  assert.equal((await api('/api/chat/state', a.cookie, { pin: true })).status, 200)
  await until(() => heard(sa).length > 1, 'list')
  assert.deepEqual(heard(sa)[1], { t: 'list' })
  // Starring is in her own view of the chat only.
  const id = await message({ userId: a.u.id, body: 'keep this' })
  await until(() => heard(sa).length > 2, 'the message')
  assert.equal((await api('/api/chat/star', a.cookie, { id, on: true })).status, 200)
  await until(() => heard(sa).length > 3, 'star')
  assert.deepEqual(heard(sa)[3], { t: 'thread', id: 'impulse' })
  // A group started after the stream opened: the copy learns she is in it, and its messages reach her.
  const sb = await open(b.cookie)
  const lists = () => heard(sa).filter((e) => e.t === 'list').length
  const had = lists()
  const g = await group('Goa', b, a)
  await until(() => lists() > had, 'joined')
  const n = heard(sa).length
  await message({ groupId: g.id })
  await until(() => heard(sa).length > n && heard(sb).some((e) => e.t === 'thread' && e.id === g.id), 'the group’s message')
  assert.deepEqual(heard(sa).at(-1), { t: 'thread', id: g.id })
  // And once she leaves it, they stop.
  assert.equal((await api('/api/chat/leave', a.cookie, { thread: g.id })).status, 200)
  await sent()
  await sleep(50)
  const m = heard(sa).length
  await message({ groupId: g.id, body: 'after she left' })
  await message({ userId: a.u.id, body: 'marker' })
  await until(() => heard(sa).length > m && heard(sa).at(-1)?.t === 'thread' && (heard(sa).at(-1) as { id: string }).id === 'impulse', 'the marker')
  assert.ok(!heard(sa).slice(m).some((e) => 'id' in e && e.id === g.id), JSON.stringify(heard(sa).slice(m)))
})

// ---- Who may open one, and how many -------------------------------------------------------------------------

test('the stream needs a session: refused when signed out, and ended when the session is signed out', opts, async () => {
  for (const cookie of [undefined, 'imp_s=tok-nobody']) {
    const s = await listen(cookie)
    assert.deepEqual([s.status, s.body], [401, { error: 'Please sign in.' }])
  }
  const a = await person('Asha Rao')
  const keep = await open(a.cookie)
  // A second session of hers (another device) stays open when this one signs out.
  const token2 = `tok2-${a.u.id}`
  const { hashToken } = await import('../src/web/tokens.ts')
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token2), a.u.id])
  const other = await open(`imp_s=${token2}`)
  assert.equal((await api('/api/auth/signout', a.cookie, {})).status, 200)
  await until(() => keep.ended, 'the stream to end')
  await sleep(50)
  assert.equal(other.ended, false, 'the other device keeps its own')
  changed.ended({ userId: a.u.id })
  await until(() => other.ended, 'every stream of a deleted account to end')
})

test('one person may hold only a few streams on a copy, and open only so many a minute', opts, async () => {
  const a = await person('Asha Rao')
  await limited(async () => {
    const before = hub.size()
    for (let i = 0; i < 5; i++) await open(a.cookie)
    const sixth = await listen(a.cookie)
    assert.deepEqual([sixth.status, sixth.body], [429, { error: 'Too many open chats.' }])
    streams.splice(-5).forEach((s) => s.close())
    await until(() => hub.size() === before, 'the streams to be let go')
    const again = await open(a.cookie)
    assert.equal(again.status, 200, 'a tab closed frees its place')
    await spent(`live:${a.u.id}`, 60)
    const fast = await listen(a.cookie)
    assert.deepEqual([fast.status, fast.body], [429, { error: 'Too many requests. Please slow down.' }])
  })
})

// ---- Keeping it alive, and letting it go --------------------------------------------------------------------

test('each stream gets a comment every beat, and is ended when it has lasted long enough', opts, async () => {
  const two = await copy({ heartbeatMs: 30, maxAgeMs: 400 })
  const a = await person('Asha Rao')
  const s = await open(a.cookie, { at: two.at })
  await until(() => s.comments >= 2, 'two comments')
  await until(() => s.ended, 'the stream to end on its age', 2000)
  assert.equal(two.hub.size(), 0)
})

test('a copy that is stopping ends its streams and refuses new ones, so screens reconnect elsewhere', opts, async () => {
  const two = await copy()
  const a = await person('Asha Rao')
  const s = await open(a.cookie, { at: two.at })
  const s2 = await open(a.cookie, { at: two.at })
  two.hub.drain()
  await until(() => s.ended && s2.ended, 'both streams to end')
  const late = await listen(a.cookie, { at: two.at })
  assert.deepEqual([late.status, late.body], [503, { error: 'This server is restarting. Try again.' }])
})

test('a listening connection that is lost comes back, and every stream is told to catch up', opts, async () => {
  const two = await copy()
  const a = await person('Asha Rao')
  const s = await open(a.cookie, { at: two.at })
  const pid = (two.hub.listener() as unknown as { processID: number }).processID
  await q(`SELECT pg_terminate_backend($1)`, [pid])
  await until(() => heard(s).some((e) => e.t === 'ready'), 'ready again', 5000)
  await message({ userId: a.u.id })
  await until(() => heard(s).some((e) => e.t === 'thread'), 'changes heard again')
})

test('a copy that cannot listen refuses the stream, so the screen falls back to asking', opts, async () => {
  const pg = (await import('pg')).default
  const two = await copy({ connect: () => new pg.Client({ connectionString: 'postgres://nobody@127.0.0.1:1/none', connectionTimeoutMillis: 500 }) })
  const a = await person('Asha Rao')
  const s = await listen(a.cookie, { at: two.at })
  assert.deepEqual([s.status, s.body], [503, { error: 'Live updates are resting. Try again.' }])
  assert.equal(two.hub.size(), 0)
})

// ---- Looking at a conversation ------------------------------------------------------------------------------

test('a stream with a conversation on screen keeps its person marked as looking, and one on the list does not', opts, async () => {
  // Beats every 40 ms, written at most every 1.5 s: the beats in between are well clear of the next write even on a
  // loaded machine (with 100 ms, a slow run had passed it before the check, and the beat had written again).
  const two = await copy({ heartbeatMs: 40, seenEveryMs: 1500 })
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  await open(a.cookie, { at: two.at, open: true })
  await open(b.cookie, { at: two.at })
  assert.equal(await appOpen(a.u.id), true)
  assert.equal(await appOpen(b.u.id), false)
  await q(`UPDATE users SET app_seen_at = now() - interval '1 hour' WHERE id = $1`, [a.u.id])
  assert.equal(await appOpen(a.u.id), false)
  await sleep(150)
  assert.equal(await appOpen(a.u.id), false, 'not written again on every beat')
  for (const until = Date.now() + 5000; !(await appOpen(a.u.id)) && Date.now() < until; ) await sleep(50)
  assert.equal(await appOpen(a.u.id), true, 'but again once enough time has passed')
  assert.equal(await appOpen(b.u.id), false)
})

// ---- Asking with nothing new (the slow asking while a stream cannot connect) --------------------------------------

/** How many statements the server ran for one request. */
async function counted<T>(t: TestContext, f: () => Promise<T>): Promise<{ out: T; statements: number }> {
  const pool = db()
  let statements = 0
  const real = pool.query.bind(pool)
  t.mock.method(pool, 'query', (...a: unknown[]) => (statements++, (real as (...x: unknown[]) => unknown)(...a)))
  const out = await f()
  t.mock.restoreAll()
  return { out, statements }
}

test('a chat asked for again with nothing new costs one read besides the session, and any change to it is seen', opts, async (t) => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  await message({ userId: a.u.id, body: 'first' })
  await sent()
  const first = await api('/api/chat', a.cookie)
  assert.equal(first.status, 200)
  const tag = first.etag!
  const again = await counted(t, () => api('/api/chat', a.cookie, undefined, { 'if-none-match': tag }))
  assert.deepEqual([again.out.status, again.out.etag, again.statements], [304, tag, 2], 'the session, then one statement')
  // A new message, Impulse starting to type, a star: each is a full answer once.
  const news = async (what: string, change: () => Promise<unknown>) => {
    const was = (await api('/api/chat', a.cookie)).etag!
    await change()
    await sent()
    const r = await api('/api/chat', a.cookie, undefined, { 'if-none-match': was })
    assert.equal(r.status, 200, what)
  }
  await news('a message', () => message({ userId: a.u.id, body: 'second' }))
  await news('typing', async () => changed.typing({ userId: a.u.id }))
  const id = await message({ userId: a.u.id, body: 'keep' })
  await news('a star', () => api('/api/chat/star', a.cookie, { id, on: true }))
  // Someone else's news is not hers.
  const quiet = (await api('/api/chat', a.cookie)).etag!
  await message({ userId: b.u.id })
  await sent()
  assert.equal((await api('/api/chat', a.cookie, undefined, { 'if-none-match': quiet })).status, 304)
  // An answer is made in full at least once a minute, whatever the counts say.
  const old = quiet.replace(/^"(\d+)\.(\d+)\.(\d+)\./, (_m, x, y, z) => `"${x}.${y}.${Number(z) - 1}.`)
  assert.equal((await api('/api/chat', a.cookie, undefined, { 'if-none-match': old })).status, 200)
})

test('in a group the cheap answer follows the group’s changes and the person’s own, and is for members only', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const c = await person('Cy Doe')
  const g = await group('Goa', a, b)
  const tag = (await api(`/api/chat?thread=${g.id}`, b.cookie)).etag!
  assert.equal((await api(`/api/chat?thread=${g.id}`, b.cookie, undefined, { 'if-none-match': tag })).status, 304)
  await message({ groupId: g.id, body: 'from the group' })
  await sent()
  assert.equal((await api(`/api/chat?thread=${g.id}`, b.cookie, undefined, { 'if-none-match': tag })).status, 200)
  // Not a member: refused as before, whatever tag is sent, and never marked as looking.
  const r = await api(`/api/chat?thread=${g.id}`, c.cookie, undefined, { 'if-none-match': tag })
  assert.equal(r.status, 404)
  assert.equal((await q<{ at: Date | null }>(`SELECT app_seen_at AS at FROM users WHERE id = $1`, [c.u.id]))[0]!.at, null)
  assert.equal((await api(`/api/chat?thread=not-a-group`, b.cookie, undefined, { 'if-none-match': tag })).status, 404)
})

test('asking for the chat marks the person as looking at most every 30 s', opts, async () => {
  const a = await person('Asha Rao')
  const seen = async () => (await q<{ at: Date | null }>(`SELECT app_seen_at AS at FROM users WHERE id = $1`, [a.u.id]))[0]!.at
  await api('/api/chat', a.cookie)
  assert.ok(await seen())
  const recent = new Date(Date.now() - 20_000)
  await q(`UPDATE users SET app_seen_at = $2 WHERE id = $1`, [a.u.id, recent])
  await api('/api/chat', a.cookie)
  assert.equal((await seen())!.getTime(), recent.getTime(), 'twenty seconds ago: not written again')
  await q(`UPDATE users SET app_seen_at = now() - interval '31 seconds' WHERE id = $1`, [a.u.id])
  await api('/api/chat', a.cookie)
  assert.ok(Date.now() - (await seen())!.getTime() < 5000, 'over thirty: written')
})

// ---- The changes themselves ---------------------------------------------------------------------------------

test('a change is a few characters, and anything else on the channel is ignored', () => {
  for (const c of [{ what: 't', scope: 'u', id: 'u1' }, { what: 'r', scope: 'u', id: 'u1', thread: 'g1' }, { what: 'x', scope: 's', id: 'abc' }] as const) assert.deepEqual(decode(encode(c)), c)
  for (const junk of ['', 'hello', 'q|u|x|', 't|z|x|', 't|u||', 't|u|x|y|z', `t|u|${'x'.repeat(101)}|`]) assert.equal(decode(junk), undefined, junk)
  // The longest one fits easily under NOTIFY's 8000 bytes.
  assert.ok(encode({ what: 'r', scope: 'u', id: crypto.randomUUID(), thread: crypto.randomUUID() }).length < 100)
})

test('every write to a message goes through db/repo.ts, which tells the screens', () => {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) files.push(p)
    }
  }
  walk(new URL('../src', import.meta.url).pathname)
  const writers = files.filter((f) => !f.endsWith('/db/repo.ts') && /(insert|update)\((t\.)?messages\)|(INSERT INTO|UPDATE) messages\b/.test(readFileSync(f, 'utf8')))
  assert.deepEqual(writers, [])
})
