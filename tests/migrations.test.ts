// Migrations run at every deploy, while the app is serving. A large index is built without blocking writes to its
// table, an interrupted build is built again, and a migration never waits without limit for a lock (an ALTER queued
// behind a long transaction would queue every query on that table behind it).
import { hasDb } from './helpers/testdb.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { applyMigrations } from '../src/db/migrations.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const name = `mig_${process.pid}`
const on = (db: string) => {
  const u = new URL(process.env.DATABASE_URL!)
  u.pathname = `/${db}`
  return u.toString()
}
async function admin(sql: string) {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL })
  await c.connect()
  try {
    await c.query(sql)
  } finally {
    await c.end()
  }
}
/** A fresh empty database, and a connection to it. */
async function fresh(): Promise<pg.Client> {
  await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
  await admin(`CREATE DATABASE "${name}" TEMPLATE template0`)
  const c = new pg.Client({ connectionString: on(name) })
  await c.connect()
  return c
}
/** A migrations folder as drizzle-kit writes one: each migration's statements, split at its breakpoints. */
function folder(migrations: string[][]): string {
  const dir = mkdtempSync(join(tmpdir(), 'impulse-mig-'))
  mkdirSync(join(dir, 'meta'))
  const entries = migrations.map((stmts, idx) => {
    const tag = `${String(idx).padStart(4, '0')}_m${idx}`
    writeFileSync(join(dir, `${tag}.sql`), stmts.join('\n--> statement-breakpoint\n'))
    return { idx, version: '7', when: 1_700_000_000_000 + idx * 1000, tag, breakpoints: true }
  })
  writeFileSync(join(dir, 'meta', '_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries }))
  return dir
}
const quiet = { log: () => {}, pauseMs: 10 }
const valid = async (c: pg.Client, index: string) =>
  (await c.query<{ valid: boolean }>(`SELECT i.indisvalid AS valid FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid WHERE x.relname = $1`, [index])).rows[0]?.valid

const MIGRATIONS = [
  ['CREATE TABLE "things" ("id" integer PRIMARY KEY, "owner" text);'],
  ['CREATE INDEX CONCURRENTLY "things_owner" ON "things" USING btree ("owner");'],
  ['ALTER TABLE "things" ADD COLUMN "seen_at" timestamp;'],
]

before(async () => {
  if (hasDb) await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
})
after(async () => {
  if (hasDb) await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
})

test('drizzle\'s own migrator cannot build an index concurrently: it runs every migration in one transaction', opts, async () => {
  const c = await fresh()
  try {
    await assert.rejects(migrate(drizzle(c), { migrationsFolder: folder(MIGRATIONS) }), (e: Error & { cause?: Error }) => /cannot run inside a transaction block/.test(String(e.cause?.message ?? e.message)))
  } finally {
    await c.end()
  }
})

test('a concurrent index build runs outside a transaction, in order with the migrations around it, and is recorded', opts, async () => {
  const c = await fresh()
  try {
    const dir = folder(MIGRATIONS)
    assert.equal(await applyMigrations(c, dir, quiet), 3)
    assert.equal(await valid(c, 'things_owner'), true)
    assert.equal((await c.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'things' AND column_name = 'seen_at'`)).rows.length, 1)
    assert.equal((await c.query(`SELECT 1 FROM drizzle.__drizzle_migrations`)).rows.length, 3)
    assert.equal(await applyMigrations(c, dir, quiet), 0, 'applied once')
    // Drizzle's migrator, reading the same record, also finds nothing to do.
    await migrate(drizzle(c), { migrationsFolder: dir })
  } finally {
    await c.end()
  }
})

test('an index left invalid by an interrupted build is dropped and built again', opts, async () => {
  const c = await fresh()
  try {
    await c.query('CREATE TABLE "things" ("id" integer PRIMARY KEY, "owner" text)')
    await c.query(`INSERT INTO things VALUES (1, 'a'), (2, 'a')`)
    // A unique build over duplicates fails part-way and leaves its index behind, invalid, as an interrupted one does.
    await assert.rejects(c.query('CREATE UNIQUE INDEX CONCURRENTLY "things_owner" ON "things" ("owner")'))
    assert.equal(await valid(c, 'things_owner'), false)
    await c.query(`UPDATE things SET owner = 'b' WHERE id = 2`)
    const dir = folder([['SELECT 1;'], ['CREATE UNIQUE INDEX CONCURRENTLY "things_owner" ON "things" USING btree ("owner");']])
    // The first is already applied here (the table was made by hand).
    await c.query(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint); INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('x', 1700000000000)`)
    assert.equal(await applyMigrations(c, dir, quiet), 1)
    assert.equal(await valid(c, 'things_owner'), true)
  } finally {
    await c.end()
  }
})

test('a migration blocked by a long transaction gives way after its lock limit and tries again, rather than stopping the table', opts, async () => {
  const c = await fresh()
  const reader = new pg.Client({ connectionString: on(name) })
  await reader.connect()
  try {
    const dir = folder(MIGRATIONS.slice(0, 1))
    await applyMigrations(c, dir, quiet)
    // A transaction that has read the table and stays open.
    await reader.query('BEGIN')
    await reader.query('SELECT * FROM things')
    const more = folder([...MIGRATIONS.slice(0, 1), ['ALTER TABLE "things" ADD COLUMN "seen_at" timestamp;']])
    const t0 = Date.now()
    await assert.rejects(applyMigrations(c, more, { ...quiet, lockMs: 200, tries: 2 }), /lock timeout/)
    assert.ok(Date.now() - t0 < 5_000, 'it gave way within its limit, twice')
    // Once the long transaction ends, the next try goes through.
    let tries = 0
    const done = applyMigrations(c, more, { ...quiet, lockMs: 200, tries: 20, pauseMs: 50, log: () => { if (tries++ === 1) reader.query('COMMIT').catch(() => {}) } })
    assert.equal(await done, 1)
  } finally {
    await reader.query('ROLLBACK').catch(() => {})
    await reader.end()
    await c.end()
  }
})

test('a migration that mixes a concurrent build with other statements is refused, so it cannot half-apply', opts, async () => {
  const c = await fresh()
  try {
    const dir = folder([['CREATE TABLE "things" ("id" integer PRIMARY KEY, "owner" text);', 'CREATE INDEX CONCURRENTLY "things_owner" ON "things" USING btree ("owner");']])
    await assert.rejects(applyMigrations(c, dir, quiet), /must hold nothing else/)
  } finally {
    await c.end()
  }
})
