import './no-providers.ts' // never a real messaging provider, whatever the .env holds
import './memory-r2.ts' // storage of this process's own, in memory, not the shared development bucket
process.env.IMPULSE_TYPING_DELAY ??= '0' // no typing pauses in tests
process.env.IMPULSE_DEBOUNCE_MS ??= '0' // no wait for more messages in tests
process.env.IMPULSE_GLANCE ??= '0' // no model call for the first-glance reaction in tests
process.env.IMPULSE_SPEND_CACHE_MS ??= '0' // tests write spend straight into the table and expect it seen; tests/spend-cache.test.ts covers the cache
process.env.IMPULSE_LEARN ??= '0' // no model call to learn from what the person wrote, unless a test turns it on
process.env.IMPULSE_RETENTION = '0' // the worker's loop runs in tests, and tests seed old rows on purpose; tests/retention.test.ts runs the pass itself
process.env.IMPULSE_NEW_ACCOUNTS ??= '1' // most tests sign new people up; tests/signup.test.ts covers sign-up closed, the default
process.env.IMPULSE_SANDBOX_SWEEP = '0' // never in tests, whatever .env says: the worker's loop runs here and the key is real
// Import first in any test that touches Postgres: points the app at the test
// database (never the dev one) and gives a wipe helper.
let url = process.env.TEST_DATABASE_URL
export const hasDb = !!url && !url.includes('REPLACE_ME')
// Under npm test, files run side by side and each process takes its own copy of the run's migrated database
// (global-setup.ts), so one file emptying its tables never touches another's. Run without that setup (a
// script, or node --test on its own), this uses TEST_DATABASE_URL itself, as one file at a time always could.
const template = process.env.IMPULSE_TEST_TEMPLATE
if (hasDb && template) {
  const copy = `${template}_${process.pid}`
  const { default: pg } = await import('pg')
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  try {
    // A copy is dropped with the rest of the run's databases when the run ends (global-setup.ts), not when this
    // process exits: a process cannot wait for the database while it exits. Within a run's lifetime a process
    // id can come round again, so a copy under this name may still be here, left by a process long finished.
    await c.query(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`)
    await c.query(`CREATE DATABASE "${copy}" TEMPLATE "${template}"`)
  } finally {
    await c.end()
  }
  const u = new URL(url!)
  u.pathname = `/${encodeURIComponent(copy)}`
  // TEST_DATABASE_URL too, and the template forgotten: a process a test starts of its own works on this copy.
  url = process.env.TEST_DATABASE_URL = u.toString()
  delete process.env.IMPULSE_TEST_TEMPLATE
}
if (hasDb) process.env.DATABASE_URL = url
else delete process.env.DATABASE_URL
// With TEST_POOLER_URL (a PgBouncer in transaction mode in front of the same server), every test runs the app's
// queries through it, and what keeps session state on the database itself, as in production behind a pooler.
// The database is given Impulse's session settings, as docs/setup.md has them set on the role, since none can be
// sent through the pooler. Side connections a test opens for session state (another copy's lock, a LISTEN) take
// DATABASE_URL_DIRECT, as the app does.
if (hasDb && process.env.TEST_POOLER_URL) {
  const { LIMITS } = await import('../../src/db/pool.ts')
  const { default: pg } = await import('pg')
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  try {
    const { rows: [d] } = await c.query<{ name: string }>(`SELECT current_database() AS name`)
    const db = `"${d!.name.replace(/"/g, '""')}"`
    await c.query(`ALTER DATABASE ${db} SET timezone = 'UTC'`)
    await c.query(`ALTER DATABASE ${db} SET statement_timeout = ${Number(LIMITS.statementMs)}`)
    await c.query(`ALTER DATABASE ${db} SET lock_timeout = ${Number(LIMITS.lockMs)}`)
    await c.query(`ALTER DATABASE ${db} SET idle_in_transaction_session_timeout = ${Number(LIMITS.idleInTransactionMs)}`)
  } finally {
    await c.end()
  }
  const u = new URL(url!)
  const p = new URL(process.env.TEST_POOLER_URL)
  u.host = p.host
  process.env.DATABASE_URL_DIRECT = url
  process.env.DATABASE_URL = u.toString()
}

/**
 * Empties every table, between tests. Work the last test started may still be running (a reply finishing after its
 * answer was sent, a pass), and TRUNCATE takes each table's lock in turn: a transaction of that work holding one
 * table and then asking for another the TRUNCATE already held was a deadlock, and a loaded run failed at random in
 * this function (40P01). So the app's transactions still under way are waited for first (for a few seconds at most,
 * so a client a test keeps checked out cannot stall every test after it). Then the TRUNCATE waits only briefly for a
 * lock, less than Postgres's one second before it looks for deadlocks, so against a transaction from anywhere else
 * it gives up its locks before it could be part of one, and is tried again once that transaction has moved on.
 */
export async function wipe() {
  const { db, q, tx } = await import('../../src/db/pool.ts')
  const pool = db()
  for (const until = Date.now() + 5_000; (pool.totalCount - pool.idleCount > 0 || pool.waitingCount > 0) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 10))
  const rows = await q<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)
  const all = `TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} CASCADE`
  for (let tries = 1; ; tries++) {
    // What held up the TRUNCATE, read while it waits, so a case of it names its cause: each transaction in its way,
    // what it is running, and the tables it holds.
    let blockers: unknown[] = []
    let look: ReturnType<typeof setTimeout> | undefined
    try {
      await tx(async (c) => {
        const { rows: [me] } = await c.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)
        look = setTimeout(() => {
          void q(
            `SELECT a.pid, a.state, left(a.query, 200) AS query,
                    (SELECT string_agg(DISTINCT l.relation::regclass::text || ' ' || l.mode, ', ') FROM pg_locks l WHERE l.pid = a.pid AND l.relation IS NOT NULL AND l.granted) AS holds
               FROM pg_stat_activity a WHERE a.pid = ANY(pg_blocking_pids($1))`,
            [me!.pid],
          ).then((r) => void (blockers = r)).catch(() => {})
        }, 200)
        await c.query(`SET LOCAL lock_timeout = '300ms'`)
        await c.query(all)
      })
      break
    } catch (err) {
      const code = (err as { code?: string }).code
      // 55P03 is the lock not given in time, 40P01 a deadlock all the same.
      if ((code !== '55P03' && code !== '40P01') || tries >= 20) throw err
      console.error(`[wipe] ${code} on try ${tries}, held up by:`, JSON.stringify(blockers))
      await new Promise((r) => setTimeout(r, 50 * tries))
    } finally {
      clearTimeout(look)
    }
  }
  ;(await import('../../src/agent/spent.ts')).forgetSpent() // what was kept of the spend table is gone with it
}
