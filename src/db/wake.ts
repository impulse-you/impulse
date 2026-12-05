// Waking idle workers when a job is queued, instead of each copy asking the database for work four times a second
// whether there is any or not. At one copy with nothing to do that was a steady four claims a second for nothing,
// and every copy added four more.
//
// Queuing a job says so with NOTIFY on the channel below, after the write has committed, so a worker that wakes can
// see the job. Each copy hears it on its one listening connection (db/listen.ts) and wakes its idle workers. The
// payload is when the job is due: empty for now, else the moment in milliseconds, so a copy also wakes when a job
// queued for later comes due. Like Chat's changes (db/changes.ts), wakes are gathered for one turn of the event loop
// and sent in one statement of their own, never inside the writer's transaction: a NOTIFY holds a lock across the
// whole database while its transaction commits.
//
// A wake can be lost (the listening connection was down, a copy was starting). Nothing depends on it alone: each
// copy still asks every few seconds (worker.ts), and at once when its listening connection comes back.
import { afterCommit, beforeClose, q } from './pool.ts'

export const JOBS_CHANNEL = 'jobs_ready'

/** Future moments closer together than this are one wake. */
const GRAIN_MS = 100
/** How many future moments a copy keeps a timer for; past that, the next ask finds the job. */
const KEEP = 1000

/** A copy's idle workers, waiting to be woken. */
export type Waker = ReturnType<typeof createWaker>

export function createWaker() {
  let generation = 0
  let woken: (() => void) | undefined
  /** Moments jobs are known to come due, soonest first. */
  const times: number[] = []
  let timer: NodeJS.Timeout | undefined
  let timerAt: number | undefined

  function wake() {
    generation++
    const w = woken
    woken = undefined
    w?.()
  }

  function arm() {
    const next = times[0]
    if (next === timerAt) return
    clearTimeout(timer)
    timer = undefined
    timerAt = next
    if (next === undefined) return
    // A timer is armed at most an hour ahead and armed again then (a timer longer than about 24 days fires at once).
    timer = setTimeout(() => {
      timerAt = undefined
      const now = Date.now()
      while (times.length && times[0]! <= now) times.shift()
      if (Date.now() >= next) wake()
      arm()
    }, Math.min(3600_000, Math.max(0, next - Date.now())))
    timer.unref?.()
  }

  /** Wakes the workers when a job comes due at `ms` (now when it already has). */
  function at(ms: number) {
    if (ms <= Date.now()) return wake()
    const t = Math.ceil(ms / GRAIN_MS) * GRAIN_MS
    let i = 0
    while (i < times.length && times[i]! < t) i++
    if (times[i] === t) return
    if (i >= KEEP) return
    times.splice(i, 0, t)
    if (times.length > KEEP) times.pop()
    arm()
  }

  return {
    wake,
    at,
    /** A notification heard on the jobs channel. */
    heard(payload: string) {
      const ms = Number(payload)
      at(payload && Number.isFinite(ms) ? ms : 0)
    },
    /** Counts the wakes so far: a worker that asked for work and found none asks again if this moved meanwhile. */
    generation: () => generation,
    /** Waits `ms`, or less when woken. */
    sleep(ms: number): Promise<void> {
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(t)
          if (woken === done) woken = undefined
          resolve()
        }
        const t = setTimeout(done, ms)
        woken = done
      })
    },
    /** The moments known, soonest first (tests). */
    pending: () => [...times],
    stop() {
      clearTimeout(timer)
      timer = undefined
      timerAt = undefined
      times.length = 0
      wake()
    },
  }
}

/** This copy's workers. */
export const waker = createWaker()

const queued = new Set<string>()
let flushing: Promise<void> | undefined
let hooked = false

async function flush(): Promise<void> {
  const list = [...queued]
  queued.clear()
  if (!list.length) return
  try {
    await q(`SELECT pg_notify($1, p) FROM unnest($2::text[]) AS p`, [JOBS_CHANNEL, list])
  } catch (err) {
    // Lost, the other copies find the job when they next ask, within seconds.
    console.warn('[wake] not sent:', String((err as Error)?.message ?? err).slice(0, 160))
  }
}

function schedule() {
  if (flushing) return
  flushing = new Promise<void>((resolve) => setImmediate(resolve)).then(flush).finally(() => {
    flushing = undefined
    if (queued.size) schedule()
  })
}

/**
 * Says jobs were queued, due at `runAt` (now when not given). In a transaction (`c`), said once it commits, and not
 * at all if it rolls back. This copy's workers are woken at once; the others by NOTIFY.
 */
export function jobsQueued(runAt?: Date | number, c?: unknown): void {
  const ms = runAt === undefined ? 0 : +runAt
  afterCommit(c, () => {
    waker.at(ms)
    queued.add(ms > Date.now() ? String(Math.ceil(ms / GRAIN_MS) * GRAIN_MS) : '')
    if (!hooked) {
      hooked = true
      beforeClose(sentWakes)
    }
    schedule()
  })
}

/** Resolves once every wake queued so far has been sent (tests, and before the pool closes). */
export async function sentWakes(): Promise<void> {
  while (flushing) await flushing
}
