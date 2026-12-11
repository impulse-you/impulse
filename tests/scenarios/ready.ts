// The scenarios' database is kept between runs, so each run starts by bringing it to the schema of the code it is
// about to run: made if it is not there, and given the migrations it lacks. The unit tests make a fresh database
// from the migrations on every run (tests/helpers/global-setup.ts); nothing did the same here, and a database made
// weeks ago failed every scenario on the first column added since.
//
// A database that another branch has migrated is made again. Migrations are only ever applied, never taken back, so
// one that holds a migration this checkout does not have (a column dropped on a branch) would fail every scenario
// here, and one that holds a migration under the same name with other contents would stop every run at its start.
// Nothing is lost by it: each scenario empties every table before it begins.
import pg from 'pg'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { SCENARIO_DB_LOCK } from '../../src/db/locks.ts'
import { migrateUnderLock } from '../../src/db/migrations.ts'

const DRIZZLE = new URL('../../drizzle', import.meta.url).pathname

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  try {
    return await fn(c)
  } finally {
    await c.end()
  }
}

/** The scenarios' database for the test database at `testUrl`: on the same server, under that one's name. */
export function scenarioUrl(testUrl: string): string {
  if (!testUrl) return ''
  const u = new URL(testUrl)
  u.pathname = `/${encodeURIComponent(`${decodeURIComponent(u.pathname.slice(1))}_scenarios`)}`
  return u.toString()
}

/** Whether every migration recorded in the database at `url` is one of `folder`'s, with the same contents. */
async function ours(url: string, folder: string): Promise<boolean> {
  const known = new Set(readMigrationFiles({ migrationsFolder: folder }).map((m) => m.hash))
  return withClient(url, async (c) => {
    const { rows: [has] } = await c.query<{ there: boolean }>(`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS there`)
    if (!has!.there) return true
    const { rows } = await c.query<{ hash: string }>(`SELECT hash FROM drizzle.__drizzle_migrations`)
    return rows.every((r) => known.has(r.hash))
  })
}

/**
 * Makes the database at `url` if it is missing, makes it again if another branch's migrations are in it, and
 * applies the migrations it lacks. `admin` is the address of a database on the same server that is known to be
 * there. Returns how many migrations it applied.
 */
export async function readyDatabase(url: string, admin: string, o: { log?: (line: string) => void; folder?: string } = {}): Promise<number> {
  const folder = o.folder ?? DRIZZLE
  const log = o.log ?? ((line: string) => console.log(line))
  const name = decodeURIComponent(new URL(url).pathname.slice(1))
  // Postgres cuts a longer name short without saying so, and two long names could then be one database.
  if (!name || Buffer.byteLength(name) > 63) throw new Error(`"${name}" is not a database name Postgres keeps whole: it must be 1 to 63 bytes`)
  // Quoted, since the statements below take no parameters: any name Postgres allows goes through whole.
  const quoted = `"${name.replace(/"/g, '""')}"`
  await withClient(admin, async (a) => {
    // One run at a time looks, drops and makes, so a run never drops what another is in the middle of making.
    await a.query('SELECT pg_advisory_lock($1)', [SCENARIO_DB_LOCK])
    try {
      // Looked for first, and made only when missing: a role that may not create databases can still use one
      // that somebody made for it.
      const exists = async () => (await a.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [name])).rowCount! > 0
      if ((await exists()) && !(await ours(url, folder))) {
        log(`[scenarios] ${name} holds migrations this checkout does not have: making it again`)
        await a.query(`DROP DATABASE ${quoted} WITH (FORCE)`)
      }
      if (!(await exists())) await a.query(`CREATE DATABASE ${quoted} TEMPLATE template0`)
    } finally {
      await a.query('SELECT pg_advisory_unlock($1)', [SCENARIO_DB_LOCK]).catch(() => {})
    }
  })
  // Under the lock two copies of the app share (two runs may start together), and never as a preview, which may
  // only add to a database it shares: this one is the scenarios' own.
  return withClient(url, (c) => migrateUnderLock(c, folder, { log, preview: false }))
}
