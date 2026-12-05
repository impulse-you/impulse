// One copy of the app at a time does the work that must happen once: firing reminders, nudging, checking
// in, the periodic jobs, scaling. With several copies each doing it, people would get everything twice.
//
// The copy that holds a Postgres advisory lock is the one. The lock belongs to a database connection kept
// for nothing else: if that copy dies or loses its connection, Postgres lets the lock go by itself and
// another copy picks it up within seconds. Nothing has to notice the death or time anything out.
//
// The connection is the database's own (config.ts databaseUrls), never one through a pooler, which would hand it to
// other clients between statements with the lock still on it.
import pg from 'pg'
import { databaseUrls } from './config.ts'
import { LEADER_LOCK } from './db/locks.ts'
import { beforeClose } from './db/pool.ts'
import { oneAtATime } from './db/serial.ts'

const LOCK = LEADER_LOCK

let client: pg.Client | undefined
let connecting: Promise<void> | undefined

const end = (c: pg.Client) => void c.end().catch(() => {})
let hooked = false
/** Asked by more than one caller at once, the lead's connection answers one at a time. */
const inTurn = oneAtATime()

async function tryToLead(): Promise<void> {
  // Probed when idle and limited per query, like the pool's: a connection that died without a word must not hold
  // the lead for ever.
  const c = new pg.Client({ connectionString: databaseUrls().direct, keepAlive: true, keepAliveInitialDelayMillis: 30_000, connectionTimeoutMillis: 10_000, query_timeout: 15_000, options: '-c statement_timeout=10000 -c lock_timeout=5000' })
  c.on('error', () => { if (client === c) client = undefined })
  try {
    await c.connect()
    const r = await c.query<{ got: boolean }>('SELECT pg_try_advisory_lock($1) AS got', [LOCK])
    if (!r.rows[0]?.got) return end(c)
  } catch (err) {
    end(c)
    throw err
  }
  client = c
  // Outside the pool, so let go with it (a test's end, a script's), or the process would wait on it.
  if (!hooked) {
    hooked = true
    beforeClose(stopLeading)
  }
}

/**
 * Whether this copy is the one to do the once-only work, asked of the database each time, on the connection
 * that holds the lock. A copy that led a moment ago and has since lost its connection is told no: its lock is
 * gone, and another copy may already hold it. If nobody leads, this copy tries to.
 */
export async function leading(): Promise<boolean> {
  const c = client
  if (c) {
    try {
      const r = await inTurn(() => c.query<{ held: boolean }>(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND objid = $1 AND granted) AS held`, [LOCK]))
      if (r.rows[0]?.held) return true
    } catch { /* the connection is gone; fall through and give it up */ }
    // Another caller asking at the same moment may have given it up already.
    if (client === c) {
      client = undefined
      end(c)
    }
  }
  connecting ??= tryToLead().catch(() => {}).finally(() => { connecting = undefined })
  await connecting
  return !!client
}

/** Gives the lead up at once (a copy that is stopping), so another copy takes it without waiting. */
export async function stopLeading(): Promise<void> {
  const c = client
  client = undefined
  if (!c) return
  await inTurn(() => c.query('SELECT pg_advisory_unlock($1)', [LOCK])).catch(() => {})
  end(c)
}
