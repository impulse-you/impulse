// One copy of the app at a time does the work that must happen once: firing reminders, nudging, checking
// in, the periodic jobs, scaling. With several copies each doing it, people would get everything twice.
//
// The copy that holds a Postgres advisory lock is the one. The lock belongs to a database connection kept
// for nothing else: if that copy dies or loses its connection, Postgres lets the lock go by itself and
// another copy picks it up within seconds. Nothing has to notice the death or time anything out.
import type pg from 'pg'
import { db } from './db/pool.ts'
import { LEADER_LOCK } from './db/locks.ts'

const LOCK = LEADER_LOCK

let client: pg.PoolClient | undefined
let connecting: Promise<void> | undefined

async function tryToLead(): Promise<void> {
  const c = await db().connect()
  try {
    const r = await c.query<{ got: boolean }>('SELECT pg_try_advisory_lock($1) AS got', [LOCK])
    if (!r.rows[0]?.got) return c.release()
  } catch (err) {
    c.release(true)
    throw err
  }
  c.on('error', () => { if (client === c) client = undefined })
  client = c
}

/**
 * Whether this copy is the one to do the once-only work, asked of the database each time, on the connection
 * that holds the lock. A copy that led a moment ago and has since lost its connection is told no: its lock is
 * gone, and another copy may already hold it. If nobody leads, this copy tries to.
 */
export async function leading(): Promise<boolean> {
  if (client) {
    try {
      const r = await client.query<{ held: boolean }>(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND objid = $1 AND granted) AS held`, [LOCK])
      if (r.rows[0]?.held) return true
    } catch { /* the connection is gone; fall through and give it up */ }
    const dead = client
    client = undefined
    try { dead.release(true) } catch { /* already gone */ }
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
  await c.query('SELECT pg_advisory_unlock($1)', [LOCK]).catch(() => {})
  try { c.release() } catch { /* already gone */ }
}
