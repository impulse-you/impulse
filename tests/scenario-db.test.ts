// tests/scenarios/ready.ts: the acceptance scenarios keep a database of their own, and nothing brought it up to
// date. npm test makes a fresh one from the migrations on every run, so a new migration reached the unit tests the
// day it merged and never the scenarios: their database stayed at the schema of the day it was made, and every
// scenario failed on the first column it lacked.
import { hasDb } from './helpers/testdb.ts'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { applyMigrations } from '../src/db/migrations.ts'
import { readyDatabase, scenarioUrl } from './scenarios/ready.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const admin = process.env.TEST_DATABASE_URL ?? ''
const folder = new URL('../drizzle', import.meta.url).pathname
const all = (JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] }).entries.length
// Named after this process's own copy, so two runs side by side never share one, and ending in _scn_ and a word,
// which is how the run's sweep knows them (tests/helpers/global-setup.ts): a run that is killed cannot drop them
// itself, and the next run does.
const name = (word: string) => `${decodeURIComponent(new URL(admin).pathname.slice(1))}_scn_${word}`
const on = (database: string) => {
  const u = new URL(admin)
  u.pathname = `/${encodeURIComponent(database)}`
  return u.toString()
}
async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  try {
    return await fn(c)
  } finally {
    await c.end()
  }
}
const applied = (database: string) => withClient(on(database), async (c) => (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`)).rows[0]!.n)
const made: string[] = []
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // Another user's process: alive, only not ours to signal.
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}
const tmp: string[] = []
after(async () => {
  for (const dir of tmp) rmSync(dir, { recursive: true, force: true })
  if (hasDb) await withClient(admin, async (c) => {
    for (const database of made) await c.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`)
  })
})

/** The migrations folder with only its first `n` migrations in the journal: the schema of an earlier day. */
function firstMigrations(n: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'impulse-migrations-'))
  tmp.push(dir)
  cpSync(folder, dir, { recursive: true })
  const journal = JSON.parse(readFileSync(join(dir, 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] }
  journal.entries = journal.entries.slice(0, n)
  writeFileSync(join(dir, 'meta', '_journal.json'), JSON.stringify(journal))
  return dir
}

test('a scenario database that is not there is made, with every migration applied', opts, async () => {
  const database = name('new')
  made.push(database)
  assert.equal(await readyDatabase(on(database), admin, { log: () => {} }), all)
  assert.equal(await applied(database), all)
  // A second start finds nothing to do, and leaves what is there alone.
  assert.equal(await readyDatabase(on(database), admin, { log: () => {} }), 0)
  assert.equal(await applied(database), all)
})

test('a scenario database left at an earlier schema gets the migrations it lacks, and keeps its rows', opts, async () => {
  const database = name('old')
  made.push(database)
  const before = all - 3
  await withClient(admin, (c) => c.query(`CREATE DATABASE "${database}" TEMPLATE template0`))
  await withClient(on(database), async (c) => {
    await applyMigrations(c, firstMigrations(before), { log: () => {}, preview: false })
    await c.query(`CREATE TABLE left_by_a_run (n int)`)
    await c.query(`INSERT INTO left_by_a_run VALUES (1)`)
  })
  assert.equal(await applied(database), before)
  assert.equal(await readyDatabase(on(database), admin, { log: () => {} }), 3)
  assert.equal(await applied(database), all)
  assert.equal(await withClient(on(database), async (c) => (await c.query(`SELECT n FROM left_by_a_run`)).rowCount), 1)
})

test('the migrations are applied in full even when the run is marked as a preview', opts, async () => {
  // A preview shares the live database and may only add (NOT_ADDITIVE). The scenarios' database is their own.
  const database = name('preview')
  made.push(database)
  const was = { inline: process.env.IMPULSE_RUN_INLINE, worker: process.env.IMPULSE_WORKER }
  process.env.IMPULSE_RUN_INLINE = '1'
  process.env.IMPULSE_WORKER = '0'
  try {
    assert.equal(await readyDatabase(on(database), admin, { log: () => {} }), all)
  } finally {
    if (was.inline === undefined) delete process.env.IMPULSE_RUN_INLINE
    else process.env.IMPULSE_RUN_INLINE = was.inline
    if (was.worker === undefined) delete process.env.IMPULSE_WORKER
    else process.env.IMPULSE_WORKER = was.worker
  }
})

test('two runs starting at the same moment make one database and apply each migration once', opts, async () => {
  const database = name('two')
  made.push(database)
  const counts = await Promise.all([readyDatabase(on(database), admin, { log: () => {} }), readyDatabase(on(database), admin, { log: () => {} })])
  assert.deepEqual(counts.sort((x, y) => x - y), [0, all])
  assert.equal(await applied(database), all)
})

test('any name Postgres allows is taken whole, and one too long for it is refused before anything is made', opts, async () => {
  // A worktree's database is often named after its branch, hyphens and capitals included.
  const database = name('Fix-It')
  made.push(database)
  assert.equal(await readyDatabase(on(database), admin, { log: () => {} }), all)
  assert.equal(await applied(database), all)
  // Postgres would cut this to 63 bytes without a word, and two such names could be one database.
  const long = `${'x'.repeat(60)}_scn_long`
  await assert.rejects(readyDatabase(on(long), admin, { log: () => {} }), /1 to 63 bytes/)
  assert.equal(await withClient(admin, async (c) => (await c.query(`SELECT 1 FROM pg_database WHERE datname LIKE $1`, [`${'x'.repeat(60)}%`])).rowCount), 0)
})

/** The migrations folder with one more migration at its end: what another branch would have applied. */
function withOneMore(sql: string): string {
  const dir = firstMigrations(all)
  const journal = JSON.parse(readFileSync(join(dir, 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ idx: number; version: string; when: number; tag: string; breakpoints: boolean }> }
  const last = journal.entries.at(-1)!
  journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1000, tag: '9999_of_a_branch' })
  writeFileSync(join(dir, '9999_of_a_branch.sql'), sql)
  writeFileSync(join(dir, 'meta', '_journal.json'), JSON.stringify(journal))
  return dir
}

test('a database another branch has migrated is made again, since a migration is never taken back', opts, async () => {
  const database = name('branch')
  made.push(database)
  // The branch dropped a table this checkout still reads, and left a row behind.
  const branch = withOneMore('DROP TABLE "users" CASCADE;')
  assert.equal(await readyDatabase(on(database), admin, { log: () => {}, folder: branch }), all + 1)
  assert.equal(await withClient(on(database), async (c) => (await c.query(`SELECT to_regclass('public.users') AS t`)).rows[0].t), null)
  const said: string[] = []
  assert.equal(await readyDatabase(on(database), admin, { log: (line) => void said.push(line) }), all)
  assert.equal(await applied(database), all)
  assert.equal(await withClient(on(database), async (c) => (await c.query(`SELECT to_regclass('public.users') AS t`)).rows[0].t), 'users')
  assert.match(said.join('\n'), /holds migrations this checkout does not have/)
  // The same migration made again with other contents, under the same name, is another branch's too.
  const other = withOneMore('CREATE TABLE "of_a_branch" ("n" integer);')
  assert.equal(await readyDatabase(on(database), admin, { log: () => {}, folder: other }), 1)
  const again = withOneMore('CREATE TABLE "of_a_branch" ("n" integer, "m" integer);')
  assert.equal(await readyDatabase(on(database), admin, { log: () => {}, folder: again }), all + 1)
  assert.equal(await withClient(on(database), async (c) => (await c.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'of_a_branch'`)).rows[0].n), 2)
})

test('a role that may not create databases can use one that was made for it', opts, async (t) => {
  const can = await withClient(admin, async (c) => (await c.query<{ ok: boolean }>(`SELECT rolsuper OR rolcreaterole AS ok FROM pg_roles WHERE rolname = current_user`)).rows[0]!.ok)
  if (!can) return void t.skip('the test role may not create roles')
  const database = name('given')
  const role = `scn_given_${process.pid}`
  made.push(database)
  await withClient(admin, async (c) => {
    // A run that was killed could not drop its role. Its database went with the run's sweep, so the role of a
    // process that is gone owns nothing now and is dropped here. One that still owns something is left alone.
    const { rows } = await c.query<{ rolname: string }>(`SELECT rolname FROM pg_roles WHERE rolname ~ '^scn_given_[0-9]+$'`)
    for (const { rolname } of rows) if (!alive(Number(rolname.slice('scn_given_'.length)))) await c.query(`DROP ROLE IF EXISTS "${rolname}"`).catch(() => {})
    await c.query(`DROP ROLE IF EXISTS "${role}"`)
    await c.query(`CREATE ROLE "${role}" LOGIN NOCREATEDB PASSWORD 'scenario'`)
    await c.query(`CREATE DATABASE "${database}" OWNER "${role}" TEMPLATE template0`)
  })
  const as = (url: string) => {
    const u = new URL(url)
    u.username = role
    u.password = 'scenario'
    return u.toString()
  }
  try {
    assert.equal(await readyDatabase(as(on(database)), as(admin), { log: () => {} }), all)
    assert.equal(await applied(database), all)
  } finally {
    await withClient(admin, async (c) => {
      await c.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`)
      await c.query(`DROP ROLE IF EXISTS "${role}"`)
    })
  }
})

test('the scenarios\' database is named after the checkout\'s own test database, on the same server', () => {
  assert.equal(scenarioUrl('postgres://u:p@localhost:5432/impulse_test_android?sslmode=disable'), 'postgres://u:p@localhost:5432/impulse_test_android_scenarios?sslmode=disable')
  assert.equal(scenarioUrl(''), '')
})
