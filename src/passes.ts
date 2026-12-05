// Running the periodic passes: firing schedules, the check-ins, habits, reading mail. Each pass only claims a
// bounded batch of what is due and queues jobs for it, which workers on every copy then run. Three rules keep a
// pass cheap however many people there are, and as cheap as can be when there are few:
//
// - It never overlaps itself. A flag stops a second run on this copy, and an advisory lock stops it on another:
//   when the lead moves while a slow pass is still running, the new leader cannot take the lock until the old
//   pass is done, rather than claiming and paying for the same work a second time. A lock is held by a
//   connection, not written anywhere, so taking it costs no write, and a copy that dies lets go of it at once.
// - It never walks everyone. Each statement takes at most a batch, and a pass stops after a time budget. What is
//   left is taken by the next pass, seconds later.
// - With nothing due, a pass is one read of the start of an index.
import pg from 'pg'
import { databaseUrls } from './config.ts'
import { PASS_LOCKS } from './db/locks.ts'
import { oneAtATime } from './db/serial.ts'

export { PASS_LOCKS }

/** How long a pass keeps claiming batches before it leaves the rest to the next pass. */
export const BUDGET_MS = 10_000

const running = new Set<string>()

// The passes' locks live on one connection of their own, outside the pool: a pass holds its lock for as long as
// it runs, and holding a pooled connection that long could leave the pass's own queries none to run on. It is on
// the database's own address, never through a pooler, which would hand the lock's connection to others. It is a
// different connection from the one that holds the lead (leader.ts), so a copy that loses the lead with a pass
// still running keeps that pass's lock until it finishes.
let locks: Promise<pg.Client> | undefined
/** Passes start and end in the same moment (runDue starts every due one at once): their locks go one at a time. */
const inTurn = oneAtATime()
function lockConnection(): Promise<pg.Client> {
  locks ??= (async () => {
    // Probed when idle and limited per query, like the pool's: a connection that died without a word must not
    // hold a pass's turn for ever.
    const c = new pg.Client({ connectionString: databaseUrls().direct, keepAlive: true, keepAliveInitialDelayMillis: 30_000, connectionTimeoutMillis: 10_000, query_timeout: 15_000, options: '-c statement_timeout=10000 -c lock_timeout=5000' })
    c.on('error', () => { locks = undefined })
    c.on('end', () => { locks = undefined })
    await c.connect()
    return c
  })().catch((err) => {
    locks = undefined
    throw err
  })
  return locks
}

/** How long a pass may run before it is taken as stuck, by how often it runs: four turns, from 2 to 30 minutes. */
export const deadlineFor = (everyMs: number) => Math.min(30 * 60_000, Math.max(2 * 60_000, 4 * everyMs))

/** When each pass last ended on this copy, or was found running on another (what /health reads, liveness.ts). */
export const passEnded = new Map<string, number>()

/**
 * Runs `fn` as the pass `name`, unless that pass is already running on this copy or on another. Returns false
 * when it was skipped.
 *
 * A pass that has not ended by `deadlineMs` is taken as stuck (a call that never returns): the owner is told, and
 * its turn and its lock are let go so the next pass runs. Without this one hung call stopped that pass for good,
 * with nothing said. The stuck call is left to end by itself; every query has its own time limit (db/pool.ts), so
 * it cannot hold the database for long.
 */
export async function runPass(name: string, fn: () => Promise<unknown>, deadlineMs = deadlineFor(60_000)): Promise<boolean> {
  if (running.has(name)) return false
  running.add(name)
  try {
    const c = await lockConnection()
    if (!(await inTurn(() => c.query<{ got: boolean }>('SELECT pg_try_advisory_lock($1, hashtext($2)) AS got', [PASS_LOCKS, name]))).rows[0]?.got) {
      passEnded.set(name, Date.now())
      return false
    }
    let timer: NodeJS.Timeout | undefined
    const stuck = new Promise<'stuck'>((r) => (timer = setTimeout(() => r('stuck'), deadlineMs)))
    const work = fn()
    let ended = true
    try {
      if ((await Promise.race([work, stuck])) === 'stuck') {
        // Not an end: /health goes on reporting a pass that hangs every time it runs (liveness.ts).
        ended = false
        // What it does when it does end is logged, never thrown at no one.
        work.catch((e) => console.error(`[pass] ${name} ended in error after its deadline:`, String(e).slice(0, 160)))
        console.error(`[pass] ${name} has run for ${Math.round(deadlineMs / 1000)} s without ending; letting it go so the next one runs`)
        const { alertOwner } = await import('./safety/alerts.ts')
        await alertOwner(`pass-stuck:${name}`, `The ${name} pass ran for ${Math.round(deadlineMs / 60_000)} min without ending and was let go so the next one runs. Something it calls is hanging.`, 3600_000)
      }
    } finally {
      clearTimeout(timer)
      if (ended) passEnded.set(name, Date.now())
      await inTurn(() => c.query('SELECT pg_advisory_unlock($1, hashtext($2))', [PASS_LOCKS, name])).catch((e) => console.error(`[pass] ${name}: lock not let go:`, String(e).slice(0, 160)))
    }
    return true
  } finally {
    running.delete(name)
  }
}

/** Closes the passes' lock connection (a copy that is stopping, and tests). */
export async function closePassLocks(): Promise<void> {
  const c = locks
  locks = undefined
  if (c) await (await c).end().catch(() => {})
}

export interface Drained {
  /** Rows the pass took (and moved on), whether or not each became a job. */
  taken: number
  /** Jobs it queued. */
  queued: number
  /** True when it stopped on its budget with full batches still coming: more was due than it took. */
  behind: boolean
}

/**
 * Claims batch after batch with `claim` (one bounded statement that marks what it took and queues its jobs)
 * until one comes back short or the budget is spent. A budget of 0 takes one batch. A falling-behind pass says so in the log and to the owner,
 * once a day, so a backlog is seen before people notice it.
 */
export async function drain(name: string, claim: (limit: number) => Promise<{ taken: number; queued: number }>, batch: number, budgetMs = BUDGET_MS): Promise<Drained> {
  const started = Date.now()
  const out: Drained = { taken: 0, queued: 0, behind: false }
  for (;;) {
    const r = await claim(batch)
    out.taken += r.taken
    out.queued += r.queued
    if (r.taken < batch) break
    if (Date.now() - started >= budgetMs) {
      out.behind = true
      break
    }
  }
  if (out.behind) {
    console.warn(`[pass] ${name} is behind: took ${out.taken} in ${Date.now() - started} ms and more is due`)
    const { alertOwner } = await import('./safety/alerts.ts')
    await alertOwner(`pass-behind:${name}`, `The ${name} pass is falling behind: it took ${out.taken} in its ${Math.round(budgetMs / 1000)} s budget and more was still due. Raise its batch or run it more often.`)
  }
  return out
}

/**
 * Runs `f` over `items`, `width` at a time. For the passes run to the end in one process (scripts and tests):
 * in the app their jobs are spread over every copy's workers instead.
 */
export async function inParallel<T>(items: T[], width: number, f: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const one = async () => {
    while (next < items.length) await f(items[next++]!)
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, one))
}
