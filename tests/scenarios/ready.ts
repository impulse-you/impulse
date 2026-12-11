// The scenarios' database is kept between runs, so each run starts by bringing it to the schema of the code it is
// about to run: made if it is not there, and given the migrations it lacks. The unit tests make a fresh database
// from the migrations on every run (tests/helpers/global-setup.ts); nothing did the same here, and a database made
// weeks ago failed every scenario on the first column added since.
import pg from 'pg'
import { MIGRATE_LOCK } from '../../src/db/locks.ts'
import { applyMigrations } from '../../src/db/migrations.ts'

const folder = new URL('../../drizzle', import.meta.url).pathname

/**
 * Makes the database at `url` if it is missing and applies the migrations it lacks, from `admin`, the address of a
 * database on the same server that is known to be there. Returns how many migrations it applied.
 */
export async function readyDatabase(url: string, admin: string, o: { log?: (line: string) => void } = {}): Promise<number> {
  const name = decodeURIComponent(new URL(url).pathname.slice(1))
  // The name goes into a statement that takes no parameters, so only what a plain name can hold is let through.
  if (!/^[a-z0-9_]{1,63}$/.test(name)) throw new Error(`"${name}" is not a database name the scenarios can use`)
  const a = new pg.Client({ connectionString: admin })
  await a.connect()
  try {
    await a.query(`CREATE DATABASE "${name}" TEMPLATE template0`)
  } catch (err) {
    // Already there from an earlier run (42P04), or being made by a run starting at this same moment, which
    // Postgres reports as the name taken in its own catalogue (23505).
    const { code, constraint } = err as { code?: string; constraint?: string }
    if (code !== '42P04' && !(code === '23505' && constraint === 'pg_database_datname_index')) throw err
  } finally {
    await a.end()
  }
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  try {
    // Two runs starting together apply the migrations one after the other. The lock is asked for again and again
    // and never waited on: a statement waiting for it would be a transaction left open, which a concurrent index
    // build of the run that holds it waits on in turn, and Postgres ends that as a deadlock.
    while (!(await c.query<{ got: boolean }>('SELECT pg_try_advisory_lock($1) AS got', [MIGRATE_LOCK])).rows[0]!.got) await new Promise((r) => setTimeout(r, 100))
    // Never as a preview, which may only add to a database it shares: this one is the scenarios' own.
    return await applyMigrations(c, folder, { log: o.log, preview: false })
  } finally {
    await c.end()
  }
}
