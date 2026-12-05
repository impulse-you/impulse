// Retention: rows that only grow are removed once they are past their use (the rules are listed with the schema,
// in schema.ts). One periodic pass on the leading copy does it, a bounded batch at a time: each batch is one
// statement that takes its rows with SKIP LOCKED and removes them, so it never holds a table and never waits on
// work in flight. A pass takes at most `maxBatches` per rule, so a large backlog (the first pass in production)
// is worked off over several passes instead of in one long one. The worker runs it as one of its periodic passes
// (passes.ts), so only one runs at a time across every copy, as for the others.
//
// It runs every hour rather than once a night: Impulse's people are spread over every time zone, so there is no
// quiet hour to wait for, and small regular passes are gentler on the database than one large one.
import { db } from './pool.ts'
import { TRIES } from './repo.ts'

/** Days each kind of row is kept. */
export const RETENTION = { jobsDone: 7, seenEvents: 30, initiativeChecks: 90, spendCalls: 30, learning: 90 }
const BATCH = () => Number(process.env.IMPULSE_RETENTION_BATCH) || 5_000
const BATCHES = () => Number(process.env.IMPULSE_RETENTION_BATCHES) || 200

/** Each rule: one statement that removes up to $1 rows past their age and says how many it took. */
const RULES = {
  // Served by jobs_done_at_run_at_idx. A job not done is never removed, however old.
  jobs: `DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE done_at < now() - interval '${RETENTION.jobsDone} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // A job that used up its tries is never taken again and never marked done (the person was told, see worker.ts
  // gaveUp), so it would sit among the open jobs every claim walks. Removed a week after it was made, like a done
  // one. Served by jobs_open_run_at, which holds only jobs not done.
  deadJobs: `DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE done_at IS NULL AND locked_at IS NULL AND attempts >= CASE WHEN kind = 'task_run' THEN 1 ELSE ${TRIES} END
      AND created_at < now() - interval '${RETENTION.jobsDone} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // A reply's row is removed when it ends (repo.ts); one left behind (a copy on older code ended the reply, or the
  // person's account was deleted mid-reply) no longer counts once stale, and goes after a day. The table holds a row
  // per reply running now, so this reads it whole.
  staleTurns: `DELETE FROM running_turns WHERE user_id IN (SELECT user_id FROM running_turns WHERE heartbeat_at < now() - interval '1 day' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by seen_events_seen_at.
  seenEvents: `DELETE FROM seen_events WHERE id IN (SELECT id FROM seen_events WHERE seen_at < now() - interval '${RETENTION.seenEvents} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by events_initiative_check_created_at. Only the record of a check-in that was considered; nothing reads
  // these back past a few days (lastInitiative takes the latest).
  initiativeChecks: `DELETE FROM events WHERE id IN (SELECT id FROM events WHERE kind = 'initiative_check' AND created_at < now() - interval '${RETENTION.initiativeChecks} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by learning_cases_created_at. What went wrong is learned from within days; 90 is ample to count people.
  learningCases: `DELETE FROM learning_cases WHERE id IN (SELECT id FROM learning_cases WHERE created_at < now() - interval '${RETENTION.learning} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by task_outcomes_created_at. A lesson's baseline is counted when it starts (improve/lessons.ts).
  taskOutcomes: `DELETE FROM task_outcomes WHERE task_id IN (SELECT task_id FROM task_outcomes WHERE created_at < now() - interval '${RETENTION.learning} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // A small table (a few lessons a site): lessons retired or rejected long ago.
  oldLessons: `DELETE FROM lessons WHERE id IN (SELECT id FROM lessons WHERE status <> 'active' AND coalesce(retired_at, created_at) < now() - interval '${RETENTION.learning} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by spend_created_at_idx. Whole UTC days only, and the removal and the roll-up are one statement, so a
  // reader sees each call either in spend or in spend_days, never in both and never in neither.
  spendRolledUp: `WITH gone AS (
      DELETE FROM spend WHERE id IN (SELECT id FROM spend WHERE created_at < date_trunc('day', now() - interval '${RETENTION.spendCalls} days') LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING user_id, created_at, usd),
    kept AS (
      INSERT INTO spend_days AS d (user_id, day, usd, calls)
      SELECT user_id, created_at::date, sum(usd), count(*)::int FROM gone GROUP BY user_id, created_at::date
      ON CONFLICT (user_id, day) DO UPDATE SET usd = d.usd + excluded.usd, calls = d.calls + excluded.calls)
    SELECT count(*)::int AS n FROM gone`,
} as const

export type PassResult = Record<keyof typeof RULES, number>

/** One pass of every rule. */
export async function retentionPass(o: { batch?: number; maxBatches?: number } = {}): Promise<PassResult> {
  const batch = o.batch ?? BATCH()
  const maxBatches = o.maxBatches ?? BATCHES()
  const out: PassResult = { jobs: 0, deadJobs: 0, staleTurns: 0, seenEvents: 0, initiativeChecks: 0, learningCases: 0, taskOutcomes: 0, oldLessons: 0, spendRolledUp: 0 }
  for (const [rule, statement] of Object.entries(RULES) as Array<[keyof typeof RULES, string]>) {
    for (let i = 0; i < maxBatches; i++) {
      const r = await db().query<{ n: number }>(statement, [batch])
      // The roll-up says how many calls it took; a delete, how many rows it removed.
      const took = rule === 'spendRolledUp' ? Number(r.rows[0]?.n ?? 0) : r.rowCount ?? 0
      out[rule] += took
      if (took < batch) break
    }
  }
  return out
}

/**
 * How many hours the oldest row a rule should have removed is past its age (0 when nothing is): the capacity
 * watch (capacity.ts) reads it and warns the people who run Impulse when the clean-up falls behind. Each part is
 * one read of the start of an index.
 */
export async function backlogHours(): Promise<number> {
  const c = await db().connect()
  try {
    const { rows } = await c.query<{ h: number | null }>(`SELECT greatest(
        (SELECT extract(epoch FROM now() - interval '${RETENTION.jobsDone} days' - min(done_at)) FROM jobs WHERE done_at IS NOT NULL),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.seenEvents} days' - min(seen_at)) FROM seen_events),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.initiativeChecks} days' - min(created_at)) FROM events WHERE kind = 'initiative_check'),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.learning} days' - min(created_at)) FROM learning_cases),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.learning} days' - min(created_at)) FROM task_outcomes),
        (SELECT extract(epoch FROM date_trunc('day', now() - interval '${RETENTION.spendCalls} days') - min(created_at)) FROM spend)
      ) / 3600 AS h`)
    return Math.max(0, Number(rows[0]?.h ?? 0))
  } finally {
    c.release()
  }
}

/** The retention pass as the worker runs it: a line in the log for what it removed, and the owner told if it fails. */
export async function retentionTick(pass: () => Promise<PassResult> = retentionPass): Promise<void> {
  try {
    const r = await pass()
    if (Object.values(r).some((n) => n > 0)) console.log(`[retention] removed ${r.jobs} done jobs, ${r.deadJobs} jobs out of tries, ${r.staleTurns} stale reply rows, ${r.seenEvents} webhook ids, ${r.initiativeChecks} check-in records, ${r.learningCases} learning cases, ${r.taskOutcomes} task outcomes, ${r.oldLessons} old lessons; rolled up ${r.spendRolledUp} model calls`)
  } catch (err) {
    console.error('[retention]', err)
    const { alertOwner } = await import('../safety/alerts.ts')
    await alertOwner('retention:error', `the hourly clean-up of old rows failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`)
  }
}
