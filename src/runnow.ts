// The job handlers other modules register (onJob), and queueOrRun, which queues a job of a kind added by #304 or,
// on a copy told to, runs it in place instead.
//
// Why: a preview of a branch runs against the production database while the live copies, on older code, keep
// running its jobs. A live worker that claims a job of a kind its code does not know throws "no handler for job"
// (worker.ts runHeld) and the job fails. So a copy started with IMPULSE_RUN_INLINE=1 and its own workers off
// (IMPULSE_WORKER=0) runs those kinds itself, here and now, and writes nothing to jobs.
//
// Every job kind #304 adds is queued through queueOrRun, never jobs.add: the nightly day job and the profile
// rewrite (memory/), the export (export/), the Google syncs, the awaited-mail check, watch renewals and safety
// resyncs (connect/), and every `then` kind of decideLater (agent/claude.ts). Older kinds keep jobs.add: live
// copies know them.
//
// A job run in place:
// - runs at once, whatever runAt says, and only once: no retry, no backoff.
// - is given a Job of its kind, user and payload, with an id starting "inline:", no holder and no tries.
//   The handler's beat does nothing.
// - given the caller's transaction (`c`), runs once that has committed (never if it rolls back), so it sees what
//   was written with it. Its error is then logged, as no caller is waiting. Without one, it is awaited and its
//   error reaches the caller.
// - with a fixed id (`id`) is run every time it is asked for: nothing is stored to say it already ran.
import { randomUUID } from 'node:crypto'
import { afterCommit } from './db/pool.ts'
import { jobs, type Job, type Querier } from './db/repo.ts'

export type JobHandler = (job: Job, beat: () => Promise<void>) => Promise<void>

/** Job kinds other modules handle (observations, connectors, voice), by kind. */
const handlers = new Map<string, JobHandler>()

/** Registers the handler of a job kind (worker.ts runs it for each job of that kind it claims). */
export function onJob(kind: string, f: JobHandler) {
  handlers.set(kind, f)
}

/** The handler registered for `kind`, if any. */
export const handlerOf = (kind: string): JobHandler | undefined => handlers.get(kind)

/** Whether this copy runs the new job kinds in place: asked to, and running no workers of its own. */
export const runsInline = () => process.env.IMPULSE_RUN_INLINE === '1' && process.env.IMPULSE_WORKER === '0'

/** Runs the handler of `kind` in place, as a job run inline (see above). Throws when no handler is registered. */
export async function runHandler(kind: string, userId: string | null, payload: Record<string, unknown>): Promise<void> {
  const h = handlers.get(kind)
  if (!h) throw new Error(`no handler for job ${kind}`)
  await h({ id: `inline:${randomUUID()}`, kind, userId, payload, attempts: 0 }, async () => {})
}

/** The jobs run in place after a commit that have not finished: no caller awaits them. */
const running = new Set<Promise<void>>()

/**
 * Resolves once every job run in place after a commit has finished, those they started among them. For a script
 * that must not close the database under them, and for a test that reads what they wrote.
 */
export async function inlineIdle(): Promise<void> {
  while (running.size) await Promise.allSettled([...running])
}

export interface QueueOptions {
  /** When it is due (ignored when run in place). */
  runAt?: Date
  /** 0 for what a person waits on, 1 for Impulse's own follow-ups (see jobs.priority). */
  priority?: number
  /** A fixed id: queued once while a job with that id is kept (jobs.addOnce). */
  id?: string
  /** The caller's transaction: queued with it, or run in place once it has committed. */
  c?: Querier
}

/**
 * Queues a job of a kind #304 added, or runs it in place on a copy that runs them inline. Returns the job's id
 * when queued (the fixed id, whether or not this call added it), or undefined when run in place.
 */
export async function queueOrRun(kind: string, userId: string | null, payload: Record<string, unknown>, o: QueueOptions = {}): Promise<string | undefined> {
  if (!runsInline()) {
    if (o.id) {
      await jobs.addOnce(o.id, kind, userId, payload, o.runAt, o.priority, o.c)
      return o.id
    }
    return jobs.add(kind, userId, payload, o.runAt, o.priority, o.c)
  }
  if (!o.c) {
    await runHandler(kind, userId, payload)
    return undefined
  }
  afterCommit(o.c, () => {
    const run = runHandler(kind, userId, payload).catch((err) => console.error(`[inline] ${kind} failed:`, err)).finally(() => running.delete(run))
    running.add(run)
  })
  return undefined
}
