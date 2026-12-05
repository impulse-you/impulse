// Runs the jobs a pass queued, the way workers on several copies would: `width` at a time, each taken with the
// same row lock a worker uses, and through the worker's own runJob. Only jobs of the kind asked for, so the
// agent turns those jobs start are left alone.
import { q } from '../../src/db/pool.ts'
import type { Job } from '../../src/db/repo.ts'

export async function runQueued(kind: string, width = 16): Promise<number> {
  const { runJob } = await import('../../src/worker.ts')
  let ran = 0
  const one = async () => {
    for (;;) {
      // Held as a worker holds a job (jobs.claim): its end counts only from this claim.
      const [job] = await q<Job>(`UPDATE jobs SET locked_at = now(), heartbeat_at = now(), locked_by = 'test/' || gen_random_uuid(), attempts = attempts + 1
        WHERE id = (SELECT id FROM jobs WHERE kind = $1 AND done_at IS NULL AND locked_at IS NULL AND run_at <= now() ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, kind, user_id AS "userId", payload, attempts, locked_by AS holder`, [kind])
      if (!job) return
      await runJob(job)
      ran++
    }
  }
  await Promise.all(Array.from({ length: width }, one))
  return ran
}

/** How many jobs of `kind` are waiting. */
export async function waiting(kind: string): Promise<number> {
  return Number((await q<{ n: string }>(`SELECT count(*) AS n FROM jobs WHERE kind = $1 AND done_at IS NULL`, [kind]))[0]!.n)
}
