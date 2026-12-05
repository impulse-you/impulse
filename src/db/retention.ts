// Retention: rows that only grow are removed once they are past their use (the rules are listed with the schema,
// in schema.ts). One periodic pass on the leading copy does it, a bounded batch at a time: each batch is one
// statement that takes its rows with SKIP LOCKED and removes them, so it never holds a table and never waits on
// work in flight. A pass takes at most `maxBatches` per rule, so a large backlog (the first pass in production)
// is worked off over several passes instead of in one long one. Only one pass runs at a time across every copy:
// it holds an advisory lock on its own connection for as long as it runs, and a pass that cannot take it does
// nothing.
//
// It runs every hour rather than once a night: Impulse's people are spread over every time zone, so there is no
// quiet hour to wait for, and small regular passes are gentler on the database than one large one.
import { db } from './pool.ts'
import { TRIES } from './repo.ts'

/** Days each kind of row is kept. */
export const RETENTION = { jobsDone: 7, seenEvents: 30, initiativeChecks: 90, spendCalls: 30 }
/** The advisory lock a pass holds (any number no other lock uses). */
export const RETENTION_LOCK = 7274002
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
  // Served by seen_events_seen_at.
  seenEvents: `DELETE FROM seen_events WHERE id IN (SELECT id FROM seen_events WHERE seen_at < now() - interval '${RETENTION.seenEvents} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by events_initiative_check_created_at. Only the record of a check-in that was considered; nothing reads
  // these back past a few days (lastInitiative takes the latest).
  initiativeChecks: `DELETE FROM events WHERE id IN (SELECT id FROM events WHERE kind = 'initiative_check' AND created_at < now() - interval '${RETENTION.initiativeChecks} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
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

export type PassResult = Record<keyof typeof RULES, number> & { skipped: boolean }

/** One pass of every rule. */
export async function retentionPass(o: { batch?: number; maxBatches?: number } = {}): Promise<PassResult> {
  const batch = o.batch ?? BATCH()
  const maxBatches = o.maxBatches ?? BATCHES()
  const out: PassResult = { jobs: 0, deadJobs: 0, seenEvents: 0, initiativeChecks: 0, spendRolledUp: 0, skipped: false }
  const c = await db().connect()
  try {
    if (!(await c.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [RETENTION_LOCK])).rows[0]?.ok) return { ...out, skipped: true }
    try {
      for (const [rule, statement] of Object.entries(RULES) as Array<[keyof typeof RULES, string]>) {
        for (let i = 0; i < maxBatches; i++) {
          const r = await c.query<{ n: number }>(statement, [batch])
          // The roll-up says how many calls it took; a delete, how many rows it removed.
          const took = rule === 'spendRolledUp' ? Number(r.rows[0]?.n ?? 0) : r.rowCount ?? 0
          out[rule] += took
          if (took < batch) break
        }
      }
    } finally {
      await c.query('SELECT pg_advisory_unlock($1)', [RETENTION_LOCK])
    }
  } finally {
    c.release()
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
    if (!r.skipped && r.jobs + r.deadJobs + r.seenEvents + r.initiativeChecks + r.spendRolledUp > 0) console.log(`[retention] removed ${r.jobs} done jobs, ${r.deadJobs} jobs out of tries, ${r.seenEvents} webhook ids, ${r.initiativeChecks} check-in records; rolled up ${r.spendRolledUp} model calls`)
  } catch (err) {
    console.error('[retention]', err)
    const { alertOwner } = await import('../safety/alerts.ts')
    await alertOwner('retention:error', `the hourly clean-up of old rows failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`)
  }
}
