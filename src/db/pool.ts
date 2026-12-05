// One Postgres pool per process. Queries go through Drizzle (`orm()`),
// typed against src/db/schema.ts; `q`/`one` remain for the few hand-tuned
// statements (job claiming, schema-wide maintenance) and tests.
import pg from 'pg'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { need } from '../config.ts'
import * as schema from './schema.ts'
import { watchPool } from '../metrics.ts'

let pool: pg.Pool | undefined
let typed: NodePgDatabase<typeof schema> | undefined

// The schema's timestamps are `timestamp without time zone` holding UTC.
// Read them as UTC, write Dates as UTC, and run sessions in UTC so now()
// agrees; otherwise every time comparison is off by the machine's offset.
pg.types.setTypeParser(1114, (s: string) => new Date(s.replace(' ', 'T') + 'Z'))
pg.defaults.parseInputDatesAsUTC = true

/**
 * How long one statement may run, how long it may wait for a lock, and how long a transaction may sit idle, set
 * on every session the pool opens. Without them a query stuck behind a lock (a transaction a stalled process left
 * open) waited for ever, and the worker or the pass that ran it stopped with nothing said while /health stayed
 * green. A job that legitimately needs longer sets its own limit for its own transaction (SET LOCAL). The
 * migrations open their own connection with their own limits (db/migrations.ts).
 */
export const LIMITS = {
  statementMs: Number(process.env.IMPULSE_DB_STATEMENT_MS) || 30_000,
  lockMs: Number(process.env.IMPULSE_DB_LOCK_MS) || 5_000,
  idleInTransactionMs: 60_000,
}
/**
 * The client's own limit on one query, above the database's: the database cancels a slow statement first and says
 * why, and this only ends a wait on a connection that died without either end being told.
 */
const QUERY_MS = LIMITS.statementMs + 10_000

export function db(): pg.Pool {
  if (pool) return pool
  // A new connection costs several round trips to the database (about half a second when it is far away), and
  // the library closes one after ten idle seconds by default: a person opening the app after a pause paid that
  // on every call. Connections are kept for ten minutes.
  //
  // A connection kept that long can die without either end being told (the network between drops it). The
  // operating system only starts checking an idle connection after two hours by default, and a request
  // handed a dead one would hang. So each is probed after 30 idle seconds, and opening a new one gives up
  // after ten seconds, not never.
  pool = new pg.Pool({
    connectionString: need('DATABASE_URL'),
    max: Number(process.env.IMPULSE_DB_POOL) || 10,
    idleTimeoutMillis: 10 * 60_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    query_timeout: QUERY_MS,
    options: `-c timezone=UTC -c statement_timeout=${LIMITS.statementMs} -c lock_timeout=${LIMITS.lockMs} -c idle_in_transaction_session_timeout=${LIMITS.idleInTransactionMs}`,
  })
  // A connection dropped while idle (the database restarted, the network blinked) must not take the process down.
  pool.on('error', (err) => console.error('[db] idle connection lost:', String(err.message ?? err).slice(0, 160)))
  watchPool(pool)
  return pool
}

/** The typed query builder over the shared pool. */
export function orm(): NodePgDatabase<typeof schema> {
  typed ??= drizzle(db(), { schema })
  return typed
}

export async function q<T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db().query<T>(sql, params)
  return r.rows
}

export async function one<T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await q<T>(sql, params))[0]
}

/** What to do once each open transaction (by its client) has committed: see afterCommit. */
const commits = new WeakMap<object, Array<() => void>>()

/**
 * Runs `f` once the transaction `c` is in has committed, and never if it rolls back; at once when `c` is not in a
 * transaction tx() opened (the pool itself, or a client outside one), since what it wrote is already committed.
 * For telling others of a write (db/wake.ts), who must not look before they can see it.
 */
export function afterCommit(c: unknown, f: () => void): void {
  const list = typeof c === 'object' && c ? commits.get(c) : undefined
  if (list) list.push(f)
  else f()
}

/** Runs `fn` in one transaction. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db().connect()
  const then: Array<() => void> = []
  commits.set(c, then)
  try {
    await c.query('BEGIN')
    const out = await fn(c)
    await c.query('COMMIT')
    commits.delete(c)
    for (const f of then) {
      try {
        f()
      } catch (err) {
        console.error('[db] after commit:', String(err).slice(0, 160))
      }
    }
    return out
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    commits.delete(c)
    c.release()
  }
}

const closing: Array<() => Promise<void>> = []
/** Work to finish before the pool is closed (changes still to be sent, see db/changes.ts). */
export function beforeClose(f: () => Promise<void>) {
  closing.push(f)
}

export async function closeDb() {
  for (const f of closing) await f().catch(() => {})
  await pool?.end()
  pool = undefined
  typed = undefined
}
