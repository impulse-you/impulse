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
import { PgSandboxRegistry } from '../src/db/repo.ts'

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
  return {
    objects,
    get: async (key: string) => objects.get(key),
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
