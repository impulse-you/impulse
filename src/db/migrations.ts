// Applies the versioned migrations in drizzle/, as drizzle's own migrator does (same files, same record in
// drizzle.__drizzle_migrations, so either can take over from the other), with two differences that keep a deploy
// from stopping the app:
//
// - A migration whose statements are all CREATE INDEX CONCURRENTLY (an index marked .concurrently() in schema.ts,
//   which drizzle-kit writes that way) is built outside any transaction, as Postgres requires, so the table keeps
//   taking writes while it builds. Drizzle's migrator runs everything in one transaction, where Postgres refuses
//   such a build. A build that was interrupted leaves an invalid index behind: it is dropped and built again.
// - Every other migration waits at most a few seconds for a lock. Without a limit, an ALTER queued behind a long
//   transaction makes every query on that table queue behind it, and the app stops while the deploy waits. With
//   one, the migration gives way and tries again a little later.
//
//
// What is pending is decided by what is recorded, not by time. Drizzle's own migrator counts as pending only what is
// newer than the newest migration recorded. A preview of a branch migrates the live database before its branch is
// merged (Dockerfile, scripts/migrate.ts), so a migration made earlier on main but deployed after it would be skipped
// for good, and the log would still say migrations applied. Here every migration in the journal whose contents
// (hash) are not recorded is pending, applied in the journal's order, and one older than the newest recorded is
// named in the log. Each is recorded with its name (tag), so one whose name is recorded with other contents (edited
// or made again after a preview applied it) stops the run: a migration once applied is frozen, and a change to it
// belongs in a new migration.
//
// A preview may only add (see NOT_ADDITIVE): it shares the live database with copies on older code.
//
// drizzle-kit stays the only thing that writes migrations. Put concurrent index builds in a migration of their own.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import type pg from 'pg'
import { runsInline } from '../preview.ts'
import { MIGRATE_LOCK } from './locks.ts'

export interface MigrateOptions {
  /** How long a migration's statement may wait for a lock before it gives way (ms). */
  lockMs?: number
  /** How many times a migration that gave way for a lock is tried in all. */
  tries?: number
  /** The pause between those tries (ms). */
  pauseMs?: number
  /** How often a copy waiting for the one that is migrating asks whether it is done (ms). */
  lockPollMs?: number
  log?: (line: string) => void
  /** Apply only migrations that add (NOT_ADDITIVE): true on a preview, which shares the live database. Default: runsInline(). */
  preview?: boolean
}

type Migration = ReturnType<typeof readMigrationFiles>[number]

const CONCURRENT = /^CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+(IF\s+NOT\s+EXISTS\s+)?"([^"]+)"/i

/** The statements of a migration that are not empty. */
const statements = (m: Migration) => m.sql.map((s) => s.trim()).filter(Boolean)

/** Whether every statement of `m` is a concurrent index build; throws when only some are. */
export function concurrent(m: Migration): boolean {
  const all = statements(m)
  const built = all.filter((s) => CONCURRENT.test(s))
  if (built.length && built.length !== all.length) throw new Error('a migration that builds an index CONCURRENTLY must hold nothing else: put the other statements in a migration of their own')
  return built.length > 0
}

/**
 * Statements a preview may not apply, each with why. A preview's migrations change the live database while the
 * live copies, on the code before them, keep running against it: anything they still read or write must stay as
 * it is. Matched with comments, quoted names and quoted values set aside, so a column named "dropped_at", a default
 * of 'drop me' or a foreign key's ON DELETE never counts.
 */
export const NOT_ADDITIVE: Array<{ what: string; test: (sql: string) => boolean; why: string; existingOnly?: true }> = [
  { what: 'DROP', test: (s) => /\bDROP\b/i.test(s), why: 'it removes a table, column, index or rule the live code may still use' },
  { what: 'RENAME', test: (s) => /\bRENAME\b/i.test(s), why: 'the live code still uses the old name' },
  { what: 'ALTER COLUMN ... TYPE', test: (s) => /\bALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE\b/i.test(s), why: 'a new type can fail on rows already there, or change what the live code reads' },
  { what: 'SET NOT NULL', test: (s) => /\bSET\s+NOT\s+NULL\b/i.test(s), why: 'the live code may still write null there' },
  // Every new column is nullable or has a default (AGENTS.md): the live code's inserts do not name it.
  { what: 'ADD COLUMN ... NOT NULL without a DEFAULT', test: (s) => s.split(/\bADD\s+COLUMN\b/i).slice(1).some((c) => /\bNOT\s+NULL\b/i.test(c) && !/\bDEFAULT\b/i.test(c)), why: 'the live code inserts rows without it' },
  { what: 'TRUNCATE', test: (s) => /\bTRUNCATE\b/i.test(s), why: 'it removes rows the live copies hold' },
  { what: 'DELETE', test: (s) => /\bDELETE\s+FROM\b/i.test(s), why: 'it removes rows the live copies hold' },
  { what: 'UPDATE', test: (s) => /\bUPDATE\s+\S+\s+SET\b/i.test(s), why: 'it rewrites rows the live copies hold' },
  // These hold only for a table that already has rows and live code writing to it (existingOnly): on a table the
  // same migration creates, a constraint or a unique index is only an addition.
  { what: 'CREATE UNIQUE INDEX', test: (s) => /\bCREATE\s+UNIQUE\s+INDEX\b/i.test(s), existingOnly: true, why: 'rows already there may repeat the value, and the live code may insert a repeat, which then fails' },
  { what: 'ADD CONSTRAINT UNIQUE, CHECK, FOREIGN KEY or PRIMARY KEY', test: (s) => /\bADD\s+(CONSTRAINT\s+\S+\s+)?(UNIQUE|CHECK|FOREIGN\s+KEY|PRIMARY\s+KEY|EXCLUDE)\b/i.test(s), existingOnly: true, why: 'rows already there may break it, and the live code\'s inserts and updates, which know nothing of it, may then fail' },
]

/** A statement with its comments, quoted names and quoted values blanked, for NOT_ADDITIVE to read. */
const bare = (sql: string) => sql.replace(/--[^\n]*/g, ' ').replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '"x"')

/** A name as Postgres reads it: quoted as written, unquoted in lower case, without its schema. */
const NAME = String.raw`(?:"(?:[^"]|"")*"|[\w$]+)(?:\s*\.\s*(?:"(?:[^"]|"")*"|[\w$]+))?`
const plainName = (n: string) => {
  const last = n.match(/(?:"(?:[^"]|"")*"|[\w$]+)$/)![0]
  return last.startsWith('"') ? last.slice(1, -1).replace(/""/g, '"') : last.toLowerCase()
}
/** The tables a statement creates, or the table it changes (ALTER TABLE, or the table an index is on). */
const created = (sql: string) => [...sql.matchAll(new RegExp(String.raw`\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${NAME})`, 'gi'))].map((x) => plainName(x[1]!))
const target = (sql: string) => {
  const x = sql.match(new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${NAME})`, 'i')) ?? sql.match(new RegExp(String.raw`\bINDEX\b[\s\S]*?\bON\s+(?:ONLY\s+)?(${NAME})`, 'i'))
  return x ? plainName(x[1]!) : undefined
}

/** Throws when `m` holds a statement a preview may not apply, naming the migration and the statement. */
function onlyAdds(m: Migration, tag: string) {
  const made = new Set(statements(m).flatMap(created))
  for (const s of statements(m)) {
    const onMade = made.has(target(s) ?? '')
    const bad = NOT_ADDITIVE.find((r) => !(r.existingOnly && onMade) && r.test(bare(s)))
    if (bad) throw new Error(`a preview shares the live database, so it may only add to it: ${tag} holds ${bad.what} (${bad.why}): ${s.slice(0, 200)}`)
  }
}

type Recorded = { id: number; hash: string; created_at: string; tag: string | null }

/**
 * Which recorded row answers for each migration of the journal; those with none are pending. Each row answers for
 * one migration at most, as a multiset: two migrations with the same contents (an index dropped and added back)
 * need two rows. A row is matched by its name first, then (a row recorded before names were kept) by its time,
 * then a row left over by its contents alone (a migration rebased and made again under a new name). A row with the
 * migration's name or time but other contents means it was changed after it was applied, and stops the run.
 */
function matchRecorded(all: Migration[], tagOf: (m: Migration) => string, recorded: Recorded[]): Map<Migration, Recorded> {
  const answered = new Map<Migration, Recorded>()
  const free = new Set(recorded)
  const frozen = (m: Migration) => new Error(`migration ${tagOf(m)} was applied to this database with other contents: it was changed or made again after it was applied (a preview applies its branch's migrations to the live database). An applied migration is frozen: restore it as it was and put the change in a new migration.`)
  const take = (m: Migration, r: Recorded | undefined) => {
    if (!r) return
    if (r.hash !== m.hash) throw frozen(m)
    answered.set(m, r)
    free.delete(r)
  }
  for (const m of all) take(m, [...free].find((r) => r.tag === tagOf(m)))
  for (const m of all) if (!answered.has(m)) take(m, [...free].find((r) => r.tag === null && Number(r.created_at) === m.folderMillis))
  for (const m of all) if (!answered.has(m)) {
    const r = [...free].find((x) => x.hash === m.hash)
    if (r) take(m, r)
  }
  return answered
}

/** Lock waits that gave way, which a later try may get past (Postgres's lock_not_available). */
const gaveWay = (err: unknown) => (err as { code?: string }).code === '55P03'

/**
 * Applies what is pending in `folder` on `c`, a connection of its own (not from the app's pool: these statements
 * may run for minutes). Returns how many migrations it applied.
 */
export async function applyMigrations(c: pg.Client, folder: string, o: MigrateOptions = {}): Promise<number> {
  const lockMs = o.lockMs ?? 5_000
  const tries = o.tries ?? 12
  const log = o.log ?? ((line: string) => console.log(line))
  await c.query(`SET statement_timeout = 0`)
  await c.query(`CREATE SCHEMA IF NOT EXISTS drizzle`)
  await c.query(`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`)
  // The name of each migration, beside what drizzle records (its hash and time), which drizzle's migrator ignores.
  await c.query(`ALTER TABLE drizzle.__drizzle_migrations ADD COLUMN IF NOT EXISTS tag text`)
  const all = readMigrationFiles({ migrationsFolder: folder })
  // readMigrationFiles reads the journal's entries in order, one migration each; it does not keep their names.
  const tags = (JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ tag: string }> }).entries.map((e) => e.tag)
  const tagOf = (m: Migration) => tags[all.indexOf(m)]!
  const { rows: recorded } = await c.query<{ id: number; hash: string; created_at: string; tag: string | null }>(`SELECT id, hash, created_at, tag FROM drizzle.__drizzle_migrations`)
  const answered = matchRecorded(all, tagOf, recorded)
  // Rows recorded before names were kept get the name of the migration they answer for.
  const named = [...answered].filter(([, r]) => r.tag === null)
  if (named.length) await c.query(`UPDATE drizzle.__drizzle_migrations AS d SET tag = j.tag FROM unnest($1::int[], $2::text[]) AS j(id, tag) WHERE d.id = j.id`, [named.map(([, r]) => r.id), named.map(([m]) => tagOf(m))])
  const pending = all.filter((m) => !answered.has(m))
  const newest = Math.max(0, ...recorded.map((r) => Number(r.created_at)))
  for (const m of pending) if (m.folderMillis < newest) log(`[migrate] ${tagOf(m)} was never applied, though later migrations were (a preview applied its own first): applying it now`)
  if (o.preview ?? runsInline()) for (const m of pending) onlyAdds(m, tagOf(m))
  const record = (m: Migration) => c.query(`INSERT INTO drizzle.__drizzle_migrations (hash, created_at, tag) VALUES ($1, $2, $3)`, [m.hash, m.folderMillis, tagOf(m)])
  let i = 0
  while (i < pending.length) {
    if (concurrent(pending[i]!)) {
      await buildConcurrently(c, pending[i]!, log)
      await record(pending[i]!)
      i++
      continue
    }
    // The ordinary migrations up to the next concurrent one, together in one transaction, as drizzle applies them.
    let j = i
    while (j < pending.length && !concurrent(pending[j]!)) j++
    const run = pending.slice(i, j)
    for (let attempt = 1; ; attempt++) {
      try {
        await c.query('BEGIN')
        await c.query(`SET LOCAL lock_timeout = ${Number(lockMs)}`)
        for (const m of run) {
          for (const s of statements(m)) await c.query(s)
          await record(m)
        }
        await c.query('COMMIT')
        break
      } catch (err) {
        await c.query('ROLLBACK').catch(() => {})
        if (!gaveWay(err) || attempt >= tries) throw err
        log(`[migrate] a lock was held too long (try ${attempt} of ${tries}); trying again`)
        await new Promise((r) => setTimeout(r, o.pauseMs ?? 5_000))
      }
    }
    i = j
  }
  return pending.length
}

/**
 * Applies what is pending under the lock that lets one copy migrate at a time: several copies start at the same
 * moment in a deploy, and each runs this first. The others wait, then find nothing to do. `c` is a connection of its
 * own on the database's own address, since the lock belongs to the session, which a pooler would share.
 */
export async function migrateUnderLock(c: pg.Client, folder: string, o: MigrateOptions = {}): Promise<number> {
  // Asked for again and again, never waited on inside one statement. A statement waiting for the lock is an open
  // transaction, and a concurrent index build of the copy that holds the lock waits for every open transaction to
  // end: each then waits on the other, Postgres ends one as a deadlock, and that copy fails to start.
  while (!(await c.query<{ got: boolean }>('SELECT pg_try_advisory_lock($1) AS got', [MIGRATE_LOCK])).rows[0]!.got) await new Promise((r) => setTimeout(r, o.lockPollMs ?? 500))
  try {
    return await applyMigrations(c, folder, o)
  } finally {
    await c.query('SELECT pg_advisory_unlock($1)', [MIGRATE_LOCK]).catch(() => {})
  }
}

/** Builds each index of `m` without blocking writes: after dropping one an interrupted build left invalid. */
async function buildConcurrently(c: pg.Client, m: Migration, log: (line: string) => void) {
  // A concurrent build waits for the transactions already running to end. It blocks nobody meanwhile, so it may.
  await c.query(`SET lock_timeout = 0`)
  for (const s of statements(m)) {
    const [, unique, , name] = CONCURRENT.exec(s)!
    const { rows: [bad] } = await c.query(`SELECT 1 FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid
        WHERE x.relname = $1 AND x.relnamespace = 'public'::regnamespace AND NOT i.indisvalid`, [name])
    if (bad) {
      log(`[migrate] ${name} was left invalid by an interrupted build; building it again`)
      await c.query(`DROP INDEX CONCURRENTLY IF EXISTS "public"."${name!.replace(/"/g, '""')}"`)
    }
    log(`[migrate] building ${name} concurrently`)
    await c.query(s.replace(CONCURRENT, `CREATE ${unique ? 'UNIQUE ' : ''}INDEX CONCURRENTLY IF NOT EXISTS "${name}"`).replace(/;\s*$/, ''))
  }
}
