// Migrations run at every deploy, while the app is serving. A large index is built without blocking writes to its
// table, an interrupted build is built again, and a migration never waits without limit for a lock (an ALTER queued
// behind a long transaction would queue every query on that table behind it).
import { hasDb } from './helpers/testdb.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { applyMigrations, migrateUnderLock } from '../src/db/migrations.ts'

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
/** A migrations folder with each entry's own tag and time, in the order given (the journal's order). */
function journal(entries: Array<{ tag: string; when: number; sql: string[] }>): string {
  const dir = mkdtempSync(join(tmpdir(), 'impulse-mig-'))
  mkdirSync(join(dir, 'meta'))
  for (const e of entries) writeFileSync(join(dir, `${e.tag}.sql`), e.sql.join('\n--> statement-breakpoint\n'))
  writeFileSync(join(dir, 'meta', '_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: entries.map((e, idx) => ({ idx, version: '7', when: e.when, tag: e.tag, breakpoints: true })) }))
  return dir
}
/** The hash drizzle records for a migration of these statements. */
const hashOf = (stmts: string[]) => createHash('sha256').update(stmts.join('\n--> statement-breakpoint\n')).digest('hex')
const quiet = { log: () => {}, pauseMs: 10, lockPollMs: 10 }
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

test('two copies starting together apply each migration once, a concurrent index build among them', opts, async () => {
  // A copy that waited inside one statement for the migrating copy's lock was an open transaction, which that copy's
  // concurrent build waits on in turn: Postgres ended the two as a deadlock, and the copy it stopped failed to start.
  const first = await fresh()
  const second = new pg.Client({ connectionString: on(name) })
  await second.connect()
  try {
    const dir = folder(MIGRATIONS)
    const applied = await Promise.all([migrateUnderLock(first, dir, quiet), migrateUnderLock(second, dir, quiet)])
    assert.deepEqual(applied.sort((a, b) => a - b), [0, 3])
    assert.equal(await valid(first, 'things_owner'), true)
    assert.equal((await first.query(`SELECT 1 FROM drizzle.__drizzle_migrations`)).rows.length, 3)
    // The lock is given back, so a copy starting later is not kept waiting.
    assert.equal(await migrateUnderLock(second, dir, quiet), 0)
  } finally {
    await first.end()
    await second.end()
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
    // The first is already applied here (the table was made by hand), recorded as drizzle records one.
    await c.query(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint); INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('${hashOf(['SELECT 1;'])}', 1700000000000)`)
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

// Two branches that each add a migration: main's is made first (older), the other branch's later. A preview of the
// other branch runs against the live database and applies its own first. When main's is then deployed, it is older
// than the newest one recorded: it must be applied all the same, not skipped without a word.
const BASE = { tag: '0000_things', when: 1_700_000_000_000, sql: ['CREATE TABLE "things" ("id" integer PRIMARY KEY, "owner" text);'] }
const MAINS = { tag: '0001_seen', when: 1_700_000_001_000, sql: ['ALTER TABLE "things" ADD COLUMN "seen_at" timestamp;'] }
const PREVIEWS = { tag: '0001_kept', when: 1_700_000_002_000, sql: ['ALTER TABLE "things" ADD COLUMN "kept_at" timestamp;'] }
const columns = async (c: pg.Client) => (await c.query<{ n: string }>(`SELECT column_name AS n FROM information_schema.columns WHERE table_name = 'things' ORDER BY 1`)).rows.map((r) => r.n)

test('a migration older than the newest one applied, but never applied itself, is applied, and the log names it', opts, async () => {
  const c = await fresh()
  try {
    assert.equal(await applyMigrations(c, journal([BASE, PREVIEWS]), quiet), 2, 'the preview applies its own')
    const said: string[] = []
    assert.equal(await applyMigrations(c, journal([BASE, MAINS, PREVIEWS]), { ...quiet, log: (l) => void said.push(l) }), 1)
    assert.deepEqual(await columns(c), ['id', 'kept_at', 'owner', 'seen_at'])
    assert.ok(said.some((l) => l.includes('0001_seen') && /never applied/.test(l)), said.join('\n'))
    const recorded = (await c.query<{ tag: string }>(`SELECT tag FROM drizzle.__drizzle_migrations ORDER BY id`)).rows.map((r) => r.tag)
    assert.deepEqual(recorded, ['0000_things', '0001_kept', '0001_seen'], 'each is recorded with its name')
    assert.equal(await applyMigrations(c, journal([BASE, MAINS, PREVIEWS]), quiet), 0, 'and once')
  } finally {
    await c.end()
  }
})

test('migrations recorded before names were kept are named from the journal, and count as applied by their contents', opts, async () => {
  const c = await fresh()
  try {
    await c.query(BASE.sql[0]!)
    await c.query(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint); INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('${hashOf(BASE.sql)}', ${BASE.when})`)
    assert.equal(await applyMigrations(c, journal([BASE, MAINS]), quiet), 1)
    assert.deepEqual((await c.query(`SELECT tag FROM drizzle.__drizzle_migrations ORDER BY id`)).rows.map((r) => r.tag), ['0000_things', '0001_seen'])
  } finally {
    await c.end()
  }
})

test('a migration changed after it was applied stops the run and is named: an applied migration is frozen', opts, async () => {
  const c = await fresh()
  try {
    await applyMigrations(c, journal([BASE, PREVIEWS]), quiet)
    // Edited in place: same name and time, other contents.
    const edited = { ...PREVIEWS, sql: ['ALTER TABLE "things" ADD COLUMN "kept_at" timestamp (3);'] }
    await assert.rejects(applyMigrations(c, journal([BASE, edited]), quiet), /0001_kept was applied to this database with other contents/)
    // Made again: same name, a new time and other contents.
    const regenerated = { ...edited, when: PREVIEWS.when + 5000 }
    await assert.rejects(applyMigrations(c, journal([BASE, regenerated]), quiet), /0001_kept was applied to this database with other contents.*new migration/)
    assert.deepEqual(await columns(c), ['id', 'kept_at', 'owner'], 'nothing was applied')
  } finally {
    await c.end()
  }
})

test('a preview shares the live database, so it applies only migrations that add', opts, async () => {
  const c = await fresh()
  try {
    await applyMigrations(c, journal([BASE]), quiet)
    await c.query(`CREATE TABLE "old" ("id" integer)`)
    const refused = [
      'DROP TABLE "old";',
      'ALTER TABLE "things" DROP COLUMN "owner";',
      'ALTER TABLE "things" RENAME COLUMN "owner" TO "holder";',
      'ALTER TABLE "things" ALTER COLUMN "owner" SET DATA TYPE integer;',
      'ALTER TABLE "things" ALTER COLUMN "owner" TYPE varchar(10);',
      'ALTER TABLE "things" ALTER COLUMN "owner" SET NOT NULL;',
      'ALTER TABLE "things" ADD COLUMN "must" text NOT NULL;',
      'TRUNCATE "things";',
      `DELETE FROM "things" WHERE owner = 'a';`,
      `UPDATE "things" SET owner = 'b';`,
    ]
    for (const sql of refused) {
      const dir = journal([BASE, { tag: '0001_change', when: BASE.when + 1000, sql: ['CREATE TABLE "fine" ("id" integer);', sql] }])
      await assert.rejects(applyMigrations(c, dir, { ...quiet, preview: true }), /a preview shares the live database.*0001_change/s, sql)
    }
    assert.deepEqual((await c.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'fine'`)).rows, [], 'nothing of a refused migration is applied')
    // What adds is applied, including words that only look like a change: a foreign key's ON DELETE, a column named for one.
    const adds = ['CREATE TABLE "kids" ("id" integer PRIMARY KEY, "thing_id" integer, "dropped_at" timestamp, "updated" boolean);',
      'ALTER TABLE "kids" ADD CONSTRAINT "kids_thing_fkey" FOREIGN KEY ("thing_id") REFERENCES "public"."things"("id") ON DELETE cascade ON UPDATE cascade;',
      `ALTER TABLE "things" ADD COLUMN "state" text DEFAULT 'drop me' NOT NULL;`,
      'CREATE INDEX "kids_thing" ON "kids" USING btree ("thing_id");']
    assert.equal(await applyMigrations(c, journal([BASE, { tag: '0001_adds', when: BASE.when + 1000, sql: adds }]), { ...quiet, preview: true }), 1)
    // A copy is a preview when it runs the new job kinds in place (runnow.ts), unless told otherwise.
    const was = { inline: process.env.IMPULSE_RUN_INLINE, worker: process.env.IMPULSE_WORKER }
    Object.assign(process.env, { IMPULSE_RUN_INLINE: '1', IMPULSE_WORKER: '0' })
    try {
      const dir = journal([BASE, { tag: '0001_adds', when: BASE.when + 1000, sql: adds }, { tag: '0002_drop', when: BASE.when + 2000, sql: ['DROP TABLE "old";'] }])
      await assert.rejects(applyMigrations(c, dir, quiet), /a preview shares the live database.*0002_drop.*DROP/s)
      assert.equal(await applyMigrations(c, dir, { ...quiet, preview: false }), 1, 'the live copy, deployed, applies it')
    } finally {
      for (const [k, v] of [['IMPULSE_RUN_INLINE', was.inline], ['IMPULSE_WORKER', was.worker]] as const) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  } finally {
    await c.end()
  }
})

test('a preview told not to touch the schema skips migrating altogether, and says so', () => {
  // No database to reach: the script must not try.
  const r = spawnSync(process.execPath, ['scripts/migrate.ts'], { env: { ...process.env, IMPULSE_SKIP_MIGRATE: '1', DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none', DATABASE_URL_DIRECT: 'postgres://nobody@127.0.0.1:1/none' }, encoding: 'utf8', timeout: 30_000 })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /migrations skipped: IMPULSE_SKIP_MIGRATE=1/)
})

// An index dropped and added back, or a column dropped and added again, gives a later migration the same contents
// as an earlier one. Each recorded migration answers for one journal entry only, so the later one is still applied.
const OWNER = { tag: '0001_owner_index', when: BASE.when + 1000, sql: ['CREATE INDEX "things_owner" ON "things" USING btree ("owner");'] }
const UNOWNED = { tag: '0002_drop_owner_index', when: BASE.when + 2000, sql: ['DROP INDEX "things_owner";'] }
const OWNER_AGAIN = { tag: '0003_owner_index_again', when: BASE.when + 3000, sql: OWNER.sql }

test('a migration with the same contents as one applied earlier is still applied', opts, async () => {
  const c = await fresh()
  try {
    assert.equal(await applyMigrations(c, journal([BASE, OWNER, UNOWNED]), quiet), 3)
    assert.equal(await valid(c, 'things_owner'), undefined, 'dropped')
    assert.equal(await applyMigrations(c, journal([BASE, OWNER, UNOWNED, OWNER_AGAIN]), quiet), 1)
    assert.equal(await valid(c, 'things_owner'), true, 'and built again')
    assert.equal(await applyMigrations(c, journal([BASE, OWNER, UNOWNED, OWNER_AGAIN]), quiet), 0, 'once')
  } finally {
    await c.end()
  }
  const d = await fresh()
  try {
    assert.equal(await applyMigrations(d, journal([BASE, OWNER, UNOWNED, OWNER_AGAIN]), quiet), 4, 'all in one run')
    assert.equal(await valid(d, 'things_owner'), true)
  } finally {
    await d.end()
  }
})

test('rows recorded before names were kept answer each for one migration, by its time first', opts, async () => {
  const c = await fresh()
  try {
    await applyMigrations(c, journal([BASE, OWNER, UNOWNED]), quiet)
    // As a database migrated before names were kept holds them: hash and time only.
    await c.query(`UPDATE drizzle.__drizzle_migrations SET tag = NULL`)
    assert.equal(await applyMigrations(c, journal([BASE, OWNER, UNOWNED, OWNER_AGAIN]), quiet), 1)
    assert.equal(await valid(c, 'things_owner'), true)
    assert.deepEqual((await c.query(`SELECT tag FROM drizzle.__drizzle_migrations ORDER BY id`)).rows.map((r) => r.tag), [BASE.tag, OWNER.tag, UNOWNED.tag, OWNER_AGAIN.tag], 'each named for the one it answers')
  } finally {
    await c.end()
  }
})

test('a migration rebased and made again under a new name, with the same contents, is not applied twice', opts, async () => {
  const c = await fresh()
  try {
    await applyMigrations(c, journal([BASE, PREVIEWS]), quiet)
    const remade = { ...PREVIEWS, tag: '0002_kept', when: PREVIEWS.when + 9000 }
    assert.equal(await applyMigrations(c, journal([BASE, MAINS, remade]), quiet), 1, 'only main\'s')
    assert.deepEqual(await columns(c), ['id', 'kept_at', 'owner', 'seen_at'])
  } finally {
    await c.end()
  }
})

test('a preview refuses a constraint or unique index on a table that already has rows, but not on one it creates', opts, async () => {
  const c = await fresh()
  try {
    await applyMigrations(c, journal([BASE]), quiet)
    await c.query(`CREATE TABLE "owners" ("id" integer PRIMARY KEY)`)
    const refused = [
      'CREATE UNIQUE INDEX "things_owner_key" ON "things" USING btree ("owner");',
      'CREATE UNIQUE INDEX CONCURRENTLY "things_owner_key" ON "public"."things" USING btree ("owner");',
      'ALTER TABLE "things" ADD CONSTRAINT "things_owner_unique" UNIQUE("owner");',
      `ALTER TABLE "things" ADD CONSTRAINT "things_owner_check" CHECK (owner <> '');`,
      'ALTER TABLE "public"."things" ADD CONSTRAINT "things_owner_fkey" FOREIGN KEY ("id") REFERENCES "public"."owners"("id") ON DELETE cascade ON UPDATE cascade;',
      'ALTER TABLE things ADD PRIMARY KEY (id, owner);',
    ]
    for (const sql of refused) {
      await assert.rejects(applyMigrations(c, journal([BASE, { tag: '0001_tighten', when: BASE.when + 1000, sql: [sql] }]), { ...quiet, preview: true }), /a preview shares the live database.*0001_tighten/s, sql)
    }
    // A table the migration makes has no rows and no live code writing it: its constraints are only additions.
    const fresh = ['CREATE TABLE "kids" ("id" integer PRIMARY KEY, "thing_id" integer, "name" text);',
      'ALTER TABLE "kids" ADD CONSTRAINT "kids_thing_fkey" FOREIGN KEY ("thing_id") REFERENCES "public"."things"("id") ON DELETE cascade ON UPDATE cascade;',
      'ALTER TABLE "kids" ADD CONSTRAINT "kids_name_unique" UNIQUE("name");',
      `ALTER TABLE "public"."kids" ADD CONSTRAINT "kids_name_check" CHECK (name <> '');`,
      'CREATE UNIQUE INDEX "kids_thing_name" ON "kids" USING btree ("thing_id", "name");']
    assert.equal(await applyMigrations(c, journal([BASE, { tag: '0001_kids', when: BASE.when + 1000, sql: fresh }]), { ...quiet, preview: true }), 1)
  } finally {
    await c.end()
  }
})
