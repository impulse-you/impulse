// Runs once in the test runner before any test file (npm test passes it as --test-global-setup). Test files run
// side by side, each in its own process, and every file that uses the database empties it first: on one shared
// database they would empty each other's rows mid-test. So this makes one database for the run from the
// versioned migrations, and each test process takes its own copy of it (testdb.ts). A copy of a database that
// holds only the schema takes a few tens of milliseconds, far less than migrating each one.
//
// The run's databases are named after TEST_DATABASE_URL's database and this process: impulse_test__run123 for
// the migrated one, impulse_test__run123_456 for the copy test process 456 took. All of them are dropped when
// the run ends. A run that was killed leaves its databases behind, so each run first drops those of runs whose
// process is gone; a run still going (in another checkout, say) keeps its own.
import pg from 'pg'
import { applyMigrations } from '../../src/db/migrations.ts'

const url = process.env.TEST_DATABASE_URL
const hasDb = !!url && !url.includes('REPLACE_ME')
/** The database every run's databases are named after. */
export const base = hasDb ? decodeURIComponent(new URL(url!).pathname.slice(1)) : ''
const template = `${base}__run${process.pid}`
// Only names this setup makes: `impulse_test_card`, another database a developer keeps, never matches.
// A test may make databases of its own beside its copy, named after it with _scn_ and a word
// (tests/scenario-db.test.ts): they are the run's too, so a run that was killed does not leave them for good.
const ofSomeRun = new RegExp(`^${base.replace(/[^a-z0-9]/gi, '\\$&')}__run(\\d+)(?:_\\d+(?:_scn_[\\w-]+)?)?$`)

function onDatabase(name: string): string {
  const u = new URL(url!)
  u.pathname = `/${encodeURIComponent(name)}`
  return u.toString()
}

async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  try {
    return await fn(c)
  } finally {
    await c.end()
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // Another user's process: alive, only not ours to signal.
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * How many databases are dropped at once. Each DROP DATABASE waits for a checkpoint, and with other runs loading
 * the server one takes seconds: some 200 copies dropped one after another kept the runner waiting for half an hour
 * after its last test. Drops waiting at the same moment are all served by one checkpoint, so they go side by side,
 * each on a connection of its own, a bounded number at a time to leave the server connections to spare.
 */
export const DROPS_AT_ONCE = 16

/** A run's databases split into its copies, and the migrated databases they were made from. */
export function dropOrder(names: string[]): { copies: string[]; templates: string[] } {
  const ours = names.filter((n) => ofSomeRun.test(n) || /__run\d+(_\d+(_scn_[\w-]+)?)?$/.test(n))
  return { copies: ours.filter((n) => /__run\d+_\d+(_scn_[\w-]+)?$/.test(n)), templates: ours.filter((n) => /__run\d+$/.test(n)) }
}

/**
 * Drops `names` with `dropOne`, DROPS_AT_ONCE at a time: every copy first, then the migrated databases, which cannot
 * go while a copy is being made from them.
 */
export async function dropRunDatabases(names: string[], dropOne: (name: string) => Promise<void>, at = DROPS_AT_ONCE): Promise<void> {
  const { copies, templates } = dropOrder(names)
  for (const group of [copies, templates]) {
    const queue = [...group]
    await Promise.all(Array.from({ length: Math.min(at, queue.length) }, async () => {
      for (let name = queue.shift(); name !== undefined; name = queue.shift()) await dropOne(name)
    }))
  }
}

/** Drops the databases of this run, or with `stale`, those of earlier runs whose process has gone. */
async function drop(which: 'this run' | 'stale') {
  const { rows } = await admin((c) => c.query<{ datname: string }>(`SELECT datname FROM pg_database`))
  const names = rows.map((r) => r.datname).filter((name) => {
    const run = ofSomeRun.exec(name)
    return !!run && (which === 'this run' ? Number(run[1]) === process.pid : !alive(Number(run[1])))
  })
  await dropRunDatabases(names, (name) => admin(async (c) => void (await c.query(`DROP DATABASE IF EXISTS "${name.replace(/"/g, '""')}" WITH (FORCE)`))))
}

/** Drops what runs that are gone left behind (a run that was killed). */
export const dropStale = () => drop('stale')

export async function globalSetup() {
  if (!hasDb) return
  await drop('stale')
  await admin((c) => c.query(`CREATE DATABASE "${template}" TEMPLATE template0`))
  const c = new pg.Client({ connectionString: onDatabase(template) })
  await c.connect()
  try {
    // The same way the app applies them (scripts/migrate.ts), concurrent index builds included.
    await applyMigrations(c, new URL('../../drizzle', import.meta.url).pathname, { log: () => {} })
  } finally {
    await c.end()
  }
  // Every test process inherits this and makes its copy from it (testdb.ts).
  process.env.IMPULSE_TEST_TEMPLATE = template
}

export async function globalTeardown() {
  if (!hasDb) return
  await drop('this run')
}
