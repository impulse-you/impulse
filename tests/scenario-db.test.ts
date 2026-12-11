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
import { readyDatabase } from './scenarios/ready.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const admin = process.env.TEST_DATABASE_URL ?? ''
const folder = new URL('../drizzle', import.meta.url).pathname
const all = (JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] }).entries.length
// Named after this process's own copy, so two runs side by side never share one.
const name = (suffix: string) => `${decodeURIComponent(new URL(admin).pathname.slice(1))}_${suffix}`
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
  const database = name('scn_new')
  made.push(database)
  assert.equal(await readyDatabase(on(database), admin, { log: () => {} }), all)
  assert.equal(await applied(database), all)
  // A second start finds nothing to do, and leaves what is there alone.
  assert.equal(await readyDatabase(on(database), admin, { log: () => {} }), 0)
  assert.equal(await applied(database), all)
})

test('a scenario database left at an earlier schema gets the migrations it lacks, and keeps its rows', opts, async () => {
  const database = name('scn_old')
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
  const database = name('scn_preview')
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
  const database = name('scn_two')
  made.push(database)
  const counts = await Promise.all([readyDatabase(on(database), admin, { log: () => {} }), readyDatabase(on(database), admin, { log: () => {} })])
  assert.deepEqual(counts.sort((x, y) => x - y), [0, all])
  assert.equal(await applied(database), all)
})

test('a name that could not be a database name is refused before anything is made', opts, async () => {
  await assert.rejects(readyDatabase(on('scn"; DROP DATABASE x; --'), admin, { log: () => {} }), /not a database name/)
})
