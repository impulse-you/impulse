// The cloud computer: the person's signed-in browser and their computer sandbox at E2B. No test here starts a
// sandbox or calls E2B: each one stands in for the service.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync, gzipSync } from 'node:zlib'
import { browserTools, type BrowserSession } from '../src/agent/browser.ts'
import { R2ProfileStore } from '../src/storage/r2.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { PgSandboxRegistry, users } from '../src/db/repo.ts'
import { E2BMachines, type ListedSandbox, type SandboxApi } from '../src/computer/e2b.ts'
import { setMachines } from '../src/computer/machines.ts'
import { ticks } from '../src/ticks.ts'
import { config } from '../src/config.ts'

// Nothing here may reach real storage either: where a test stands in for it, a mistake fails instead.
for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) delete process.env[k]
const db = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
before(() => setKek(new LocalKek()))
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  setKek(undefined)
  if (hasDb) await closeDb()
})

/** Storage that keeps objects in memory, in the shape r2.ts reads and writes them. */
function memoryObjects() {
  const objects = new Map<string, { data: Uint8Array; meta: Record<string, string>; contentType: string }>()
  const reads: string[] = []
  return {
    objects,
    reads,
    get: async (key: string) => (reads.push(`get ${key}`), objects.get(key)),
    head: async (key: string) => (reads.push(`head ${key}`), objects.has(key) ? { size: objects.get(key)!.data.length, contentType: objects.get(key)!.contentType, meta: objects.get(key)!.meta } : undefined),
    put: async (key: string, body: Uint8Array | string, contentType = 'application/octet-stream', meta: Record<string, string> = {}) => void objects.set(key, { data: typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body), meta, contentType }),
  }
}

/** A profile archive with a cookie in it, as the export makes one: gzip, holding the live cookies as JSON. */
const COOKIE = 'sid-6f1c2a9e-live-session'
const profile = () => new Uint8Array(gzipSync(Buffer.from(JSON.stringify([{ name: 'sid', value: COOKIE, domain: '.shop.example' }]))))

/** Whether bytes hold the cookie, read as they are or, if they are gzip, unpacked. */
function showsCookie(data: Uint8Array): boolean {
  let plain = Buffer.from(data)
  try {
    plain = gunzipSync(plain)
  } catch {
    /* not gzip: read as it is */
  }
  return plain.includes(COOKIE)
}

test('a saved browser profile is sealed: what is stored shows no cookie, and it comes back whole', async () => {
  const s = memoryObjects()
  const store = new R2ProfileStore(s)
  const data = profile()
  assert.ok(showsCookie(data), 'the archive itself holds the cookie')
  await store.put('u1', data, new Date(1_700_000_000_000))
  const stored = s.objects.get('profiles/u1.tgz')!
  assert.ok(!showsCookie(stored.data), 'nothing stored shows the cookie')
  assert.notDeepEqual([...stored.data.subarray(0, 2)], [0x1f, 0x8b], 'it is not a plain archive')
  const back = (await store.get('u1'))!
  assert.deepEqual(back.data, data)
  assert.equal(back.savedAt.getTime(), 1_700_000_000_000)
  // Sealed for this person only: the same bytes under someone else's name do not open.
  s.objects.set('profiles/u2.tgz', stored)
  await assert.rejects(store.get('u2'))
})

test('when a profile was saved is read without downloading or opening it', async () => {
  const s = memoryObjects()
  const store = new R2ProfileStore(s)
  assert.equal(await store.savedAt('u1'), undefined)
  await store.put('u1', profile(), new Date(1_700_000_000_000))
  s.reads.length = 0
  // KMS out of reach: the time can still be read, because nothing is unsealed for it.
  setKek({ wrap: async () => { throw new Error('KMS unreachable') }, unwrap: async () => { throw new Error('KMS unreachable') } })
  try {
    assert.equal((await store.savedAt('u1'))?.getTime(), 1_700_000_000_000)
  } finally {
    setKek(new LocalKek())
  }
  assert.deepEqual(s.reads, ['head profiles/u1.tgz'], 'only its metadata was asked for')
})

test('a profile saved before sealing still restores, as it was saved', async () => {
  const s = memoryObjects()
  const data = profile()
  s.objects.set('profiles/u1.tgz', { data, meta: { 'saved-at': '1700000000000' }, contentType: 'application/gzip' })
  const back = (await new R2ProfileStore(s).get('u1'))!
  assert.deepEqual(back.data, data)
  assert.equal(back.savedAt.getTime(), 1_700_000_000_000)
})

/** A browser session whose page records where it was sent, and stops there. */
function recordingSession() {
  const went: string[] = []
  let pages = 0
  const page = { goto: async (url: string) => { went.push(url); throw new Error('stopped here') } }
  const session: BrowserSession = { page: async () => (pages++, page as never), secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const open = Object.fromEntries(browserTools(session, { userId: 'u' }).map((t) => [t.name, t])).browser_open!
  return { open, went, pages: () => pages }
}

test('the browser opens web links only: never a file on the sandbox, nor any other scheme', async () => {
  const s = recordingSession()
  // The cookie file the profile export writes, and other ways into the machine or the browser itself.
  for (const url of ['file:///home/user/.config/impulse/chrome/impulse-cookies.json', 'FILE:///etc/passwd', 'view-source:file:///etc/passwd', 'chrome://settings/passwords', 'javascript:alert(1)', 'data:text/html,<script>1</script>', 'about:blank', 'not a link', '']) {
    await assert.rejects(s.open.run({ url }), /http or https/, url)
  }
  assert.deepEqual(s.went, [], 'nothing was opened')
  assert.equal(s.pages(), 0, 'and no browser was taken for it')
  for (const url of ['https://shop.example/a?b=1', 'http://shop.example/']) await assert.rejects(s.open.run({ url }), /stopped here/)
  assert.deepEqual(s.went, ['https://shop.example/a?b=1', 'http://shop.example/'])
})

test('a sandbox\'s traffic token is sealed in the database, and one stored before sealing is still read', db, async () => {
  // With the sandbox's id, the token drives the person's signed-in browser.
  await new PgSandboxRegistry().setToken('sbx-a', 'tok-7c1d-secret')
  const [row] = await q<{ token: string }>(`SELECT token FROM sandboxes WHERE id = 'sbx-a'`)
  assert.ok(!row!.token.includes('tok-7c1d-secret'), 'the token is not stored as it is')
  assert.equal(await new PgSandboxRegistry().token('sbx-a'), 'tok-7c1d-secret', 'read back from the database, not from memory')
  // Sealed for its own sandbox: copied onto another row, it does not open.
  await q(`INSERT INTO sandboxes (id, token) VALUES ('sbx-b', $1)`, [row!.token])
  await assert.rejects(new PgSandboxRegistry().token('sbx-b'))
  await q(`INSERT INTO sandboxes (id, token) VALUES ('sbx-old', 'plain-old-token')`)
  assert.equal(await new PgSandboxRegistry().token('sbx-old'), 'plain-old-token')
  assert.equal(await new PgSandboxRegistry().token('sbx-none'), undefined)
})

/** A stand-in for E2B's listing and kills; anything else is not wanted here. */
function e2bListing(listed: ListedSandbox[] | Error, refuse = new Set<string>(), pageSize = 100) {
  const killed: string[] = []
  const no = async () => { throw new Error('not in these tests') }
  const api: SandboxApi = {
    create: no, connect: no, find: no, fork: no, setProxy: no, proxyOf: no,
    list: async (metadata) => {
      if (listed instanceof Error) throw listed
      return listed.filter((x) => Object.entries(metadata).every(([k, v]) => x.metadata[k] === v))
    },
    // E2B hands a listing out a page at a time, as many as it likes in each.
    async *pages(metadata) {
      if (listed instanceof Error) throw listed
      const all = listed.filter((x) => Object.entries(metadata).every(([k, v]) => x.metadata[k] === v))
      for (let i = 0; i < all.length; i += pageSize) yield all.slice(i, i + pageSize)
    },
    kill: async (id) => {
      if (refuse.has(id)) throw new Error('503: service busy')
      killed.push(id)
      return true
    },
  }
  return { api, killed }
}

const NOW = Date.parse('2026-12-05T12:00:00Z')
const HOUR = 3600_000

test('the sweep kills orphaned sandboxes, and never a live person\'s own, one in use, or one it cannot place', db, async () => {
  const person = async (phone: string, status = 'active') => (await users.create(phone, { status, agentEmail: `${phone.slice(-6)}@mail.impulse.you` })).id
  const alive = await person('+15550020001')
  const gone = await person('+15550020002', 'deleted')
  const busy = await person('+15550020003')
  const unpinned = await person('+15550020004')
  const registry = new PgSandboxRegistry()
  await registry.setPrimary(alive, 'browser', 'a-browser')
  await registry.setPrimary(alive, 'computer', 'a-computer')
  await registry.setToken('a-fork', 'ftok', alive)
  await registry.setPrimary(gone, 'browser', 'g-browser')
  await registry.setPrimary(busy, 'browser', 'b-browser')
  assert.equal(await registry.lease(busy, 'copy-1:task', 60_000), true)
  const sbx = (sandboxId: string, userId: string | undefined, kind: string, state: 'running' | 'paused' = 'paused', age = 2 * HOUR): ListedSandbox =>
    ({ sandboxId, metadata: { app: 'impulse', ...(userId ? { userId } : {}), kind }, state, startedAt: new Date(NOW - age) })
  const e = e2bListing([
    sbx('a-browser', alive, 'browser'),
    sbx('a-computer', alive, 'computer'),
    sbx('a-fork', alive, 'browser'), // a fork whose task died with its copy of the app
    sbx('a-twin', alive, 'computer'), // a second computer, from a race: its files have no other copy
    sbx('a-browser-twin', alive, 'browser'), // a second browser, from a race: it comes back from the saved profile
    sbx('a-fork-running', alive, 'browser', 'running'), // may be in a task's hands right now
    sbx('a-fork-new', alive, 'browser', 'paused', 10 * 60_000),
    sbx('g-browser', gone, 'browser'), // the account was deleted and the kill failed then
    sbx('b-fork', busy, 'browser'), // their browser is leased right now
    sbx('u-computer', unpinned, 'computer'), // nothing pinned: no telling which is theirs
    sbx('x-browser', 'someone-from-another-database', 'browser'),
    sbx('no-person', undefined, 'browser'),
  ])
  const machines = new E2BMachines({ apiKey: 'not-a-key', api: e.api, now: () => NOW, warn: () => {} })
  const swept = await machines.sweep(registry)
  assert.deepEqual([...e.killed].sort(), ['a-browser-twin', 'a-fork', 'g-browser'])
  assert.deepEqual(swept.killed.map((k) => k.sandboxId).sort(), ['a-browser-twin', 'a-fork', 'g-browser'])
  assert.deepEqual(swept.spares, [{ sandboxId: 'a-twin', userId: alive }], 'a spare computer is told of, and kept')
  assert.equal(swept.unknown, 2, 'sandboxes of people this database does not know are counted, and left')
  // What was killed is forgotten; the rest keep their rows.
  assert.deepEqual((await q<{ id: string }>(`SELECT id FROM sandboxes ORDER BY id`)).map((r) => r.id), ['a-browser', 'a-computer', 'b-browser'])
})

test('the sweep goes through a listing of any size in pages, asking about at most 1,000 people at once', db, async () => {
  // 2,500 people, each with a paused browser that is not their pinned one: every one of them is spare.
  const ids = (await q<{ id: string }>(`INSERT INTO users (id, phone, status, agent_email, time_zone)
    SELECT gen_random_uuid(), '+1555003' || lpad(i::text, 4, '0'), 'active', 'sweep' || i || '@mail.impulse.you', 'UTC' FROM generate_series(1, 2500) i RETURNING id`)).map((r) => r.id)
  await q(`INSERT INTO sandboxes (id, user_id, kind, "primary") SELECT 'pin-' || u, u, 'browser', true FROM unnest($1::text[]) u`, [ids])
  const listed: ListedSandbox[] = ids.map((u) => ({ sandboxId: `spare-${u}`, metadata: { app: 'impulse', userId: u, kind: 'browser' }, state: 'paused', startedAt: new Date(NOW - 2 * HOUR) }))
  const registry = new PgSandboxRegistry()
  const asked: number[] = []
  const facts = { people: async (u: string[]) => (asked.push(u.length), registry.people(u)), forget: (id: string) => registry.forget(id) }
  // E2B's pages can be larger than the 1,000 asked about at once.
  const e = e2bListing(listed, new Set(), 1500)
  const swept = await new E2BMachines({ apiKey: 'not-a-key', api: e.api, now: () => NOW, warn: () => {} }).sweep(facts)
  assert.equal(swept.killed.length, 2500, 'every spare browser was judged and killed')
  assert.ok(asked.length >= 3 && asked.every((n) => n <= 1000), `asked in parts of at most 1,000 (${asked.join(', ')})`)
})

test('what the database knows of people is looked up in parts, however many are asked about', db, async () => {
  // One statement with an IN of 70,000 values passes Postgres's limit of 65,535 parameters and fails.
  const ids = Array.from({ length: 70_000 }, (_, i) => `nobody-${i}`)
  const u = (await users.create('+15550029999', { status: 'active', agentEmail: '029999@mail.impulse.you' })).id
  const people = await new PgSandboxRegistry().people([...ids, u])
  assert.deepEqual([...people.keys()], [u])
})

test('the sweep runs only where it is switched on', async () => {
  const tick = ticks.find((t) => t.name === 'sandboxes')!
  let swept = 0
  setMachines({ sweep: async () => (swept++, { killed: [], spares: [], unknown: 0 }) } as never)
  const key = config.e2bKey
  config.e2bKey = 'not-a-key'
  try {
    for (const off of [undefined, '', '0', 'true', 'yes']) {
      if (off === undefined) delete process.env.IMPULSE_SANDBOX_SWEEP
      else process.env.IMPULSE_SANDBOX_SWEEP = off
      await tick.run()
    }
    assert.equal(swept, 0, 'a preview, a developer\'s machine or a copied database never sweeps')
    process.env.IMPULSE_SANDBOX_SWEEP = '1'
    await tick.run()
    assert.equal(swept, 1)
  } finally {
    process.env.IMPULSE_SANDBOX_SWEEP = '0'
    config.e2bKey = key
    setMachines(undefined)
  }
})

test('the sweep kills nothing when the listing or what it knows of people cannot be had, and a failed kill keeps its row', db, async () => {
  const gone = (await users.create('+15550020005', { status: 'deleted', agentEmail: '020005@mail.impulse.you' })).id
  const registry = new PgSandboxRegistry()
  await registry.setPrimary(gone, 'browser', 'g-browser')
  await registry.setPrimary(gone, 'computer', 'g-computer')
  const orphans: ListedSandbox[] = ['g-browser', 'g-computer'].map((sandboxId) => ({ sandboxId, metadata: { app: 'impulse', userId: gone, kind: sandboxId.slice(2) }, state: 'paused', startedAt: new Date(NOW - 2 * HOUR) }))
  // The listing fails (a page of it, say): nothing is killed.
  const failed = e2bListing(new Error('500: listing failed'))
  await assert.rejects(new E2BMachines({ apiKey: 'not-a-key', api: failed.api, now: () => NOW, warn: () => {} }).sweep(registry))
  assert.deepEqual(failed.killed, [])
  // The database cannot say who these people are: nothing is killed.
  const blind = e2bListing(orphans)
  await assert.rejects(new E2BMachines({ apiKey: 'not-a-key', api: blind.api, now: () => NOW, warn: () => {} }).sweep({ people: async () => { throw new Error('database gone') }, forget: async () => {} }))
  assert.deepEqual(blind.killed, [])
  // One kill fails: the other goes ahead, and the one still alive keeps its row for the next sweep.
  const stuck = e2bListing(orphans, new Set(['g-computer']))
  const swept = await new E2BMachines({ apiKey: 'not-a-key', api: stuck.api, now: () => NOW, warn: () => {} }).sweep(registry)
  assert.deepEqual(swept.killed.map((k) => k.sandboxId), ['g-browser'])
  assert.deepEqual((await q<{ id: string }>(`SELECT id FROM sandboxes ORDER BY id`)).map((r) => r.id), ['g-computer'])
})
