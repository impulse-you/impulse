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
// drizzle-kit stays the only thing that writes migrations. Put concurrent index builds in a migration of their own.
import { readMigrationFiles } from 'drizzle-orm/migrator'
import type pg from 'pg'

export interface MigrateOptions {
  /** How long a migration's statement may wait for a lock before it gives way (ms). */
  lockMs?: number
  /** How many times a migration that gave way for a lock is tried in all. */
  tries?: number
  /** The pause between those tries (ms). */
  pauseMs?: number
  log?: (line: string) => void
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
  const { rows: [last] } = await c.query<{ created_at: string }>(`SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1`)
  // The same rule drizzle uses: what was made after the last migration applied is pending.
  const pending = readMigrationFiles({ migrationsFolder: folder }).filter((m) => !last || Number(last.created_at) < m.folderMillis)
  const record = (m: Migration) => c.query(`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)`, [m.hash, m.folderMillis])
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
