// Running the periodic passes: firing schedules, the check-ins, habits, reading mail. Each pass only claims a
// bounded batch of what is due and queues jobs for it, which workers on every copy then run. Two rules keep a
// pass cheap however many people there are:
//
// - It never overlaps itself. A flag stops a second run on this copy, and a lease row in Postgres stops it on
//   another copy: when the lead moves while a slow pass is still running, the new leader waits for it rather
//   than claiming and paying for the same work a second time.
// - It never walks everyone. Each statement takes at most a batch, and a pass stops after a time budget. What is
//   left is taken by the next pass, seconds later.
import { q } from './db/pool.ts'
import { REPLICA } from './replica.ts'

/** How long a pass's hold lasts without being renewed. A copy that dies mid-pass holds it this long at most. */
export const LEASE_MS = 60_000
/** How long a pass keeps claiming batches before it leaves the rest to the next pass. */
export const BUDGET_MS = 10_000

const running = new Set<string>()

/**
 * Runs `fn` as the pass `name`, unless that pass is already running on this copy or on another. Returns false
 * when it was skipped. While it runs, the hold is renewed, so a pass that takes longer than the lease still
 * keeps it; if this copy dies, the hold lapses within the lease and another copy can run the pass.
 */
export async function runPass(name: string, fn: () => Promise<unknown>, holder = REPLICA, leaseMs = LEASE_MS): Promise<boolean> {
  const key = `${holder}\u0000${name}`
  if (running.has(key)) return false
  running.add(key)
  try {
    const got = await q(`INSERT INTO pass_leases (name, holder, until) VALUES ($1, $2, now() + $3 * interval '1 millisecond')
      ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, until = excluded.until WHERE pass_leases.until <= now()
      RETURNING name`, [name, holder, leaseMs])
    if (!got.length) return false
    const renew = setInterval(() => {
      void q(`UPDATE pass_leases SET until = now() + $3 * interval '1 millisecond' WHERE name = $1 AND holder = $2`, [name, holder, leaseMs])
        .catch((e) => console.error(`[pass] ${name}: lease not renewed:`, String(e).slice(0, 160)))
    }, Math.max(1000, leaseMs / 3))
    try {
      await fn()
    } finally {
      clearInterval(renew)
      await q(`UPDATE pass_leases SET until = now() WHERE name = $1 AND holder = $2`, [name, holder])
        .catch((e) => console.error(`[pass] ${name}: lease not released:`, String(e).slice(0, 160)))
    }
    return true
  } finally {
    running.delete(key)
  }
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
