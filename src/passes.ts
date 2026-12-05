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
import { need } from './config.ts'

/** How long a pass keeps claiming batches before it leaves the rest to the next pass. */
export const BUDGET_MS = 10_000
/** The first half of every pass's advisory lock; the second is the pass's name, hashed by Postgres. */
export const PASS_LOCKS = 7274003

const running = new Set<string>()

// The passes' locks live on one connection of their own, outside the pool: a pass holds its lock for as long as
// it runs, and holding a pooled connection that long could leave the pass's own queries none to run on. It is a
// different connection from the one that holds the lead (leader.ts), so a copy that loses the lead with a pass
// still running keeps that pass's lock until it finishes.
let locks: Promise<pg.Client> | undefined
function lockConnection(): Promise<pg.Client> {
  locks ??= (async () => {
    const c = new pg.Client({ connectionString: need('DATABASE_URL') })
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

/**
 * Runs `fn` as the pass `name`, unless that pass is already running on this copy or on another. Returns false
 * when it was skipped.
 */
export async function runPass(name: string, fn: () => Promise<unknown>): Promise<boolean> {
  if (running.has(name)) return false
  running.add(name)
  try {
    const c = await lockConnection()
    if (!(await c.query<{ got: boolean }>('SELECT pg_try_advisory_lock($1, hashtext($2)) AS got', [PASS_LOCKS, name])).rows[0]?.got) return false
    try {
      await fn()
    } finally {
      await c.query('SELECT pg_advisory_unlock($1, hashtext($2))', [PASS_LOCKS, name]).catch((e) => console.error(`[pass] ${name}: lock not let go:`, String(e).slice(0, 160)))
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
