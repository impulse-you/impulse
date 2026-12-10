// Follow-ups Impulse plans for itself (what comes after a booking, a deadline a mail gave): each is a schedule
// with a key, planned once. The key is what makes a second look at the same booking or the same mail plan nothing.
import type pg from 'pg'
import { PLAN_LOCKS } from '../db/locks.ts'
import { tx } from '../db/pool.ts'

export interface Plan {
  key: string
  kind: 'anticipate' | 'reminder' | 'watch'
  title: string
  at: Date
  instructions: string
  /** When it would be too late (ISO), for an offer that has such a moment. */
  deadline?: string | null
  /** Where it was learned, when that was a connected account: "Delete imported data" removes those (web/account.ts). */
  from?: 'mail'
  /** For one learned from mail: the host of the address it came from. A task begun for it is kept to the sign-ins saved for that site (agent/kept.ts). */
  site?: string
}

/** Holds one person's planning until the transaction `c` is in ends, so two plans for them never cross. */
export const planLock = (c: pg.PoolClient, userId: string) => c.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [PLAN_LOCKS, userId])

/**
 * Plans each follow-up once: one already planned (by its key) is left as it is, whether it is still to come, has
 * gone off or was stopped, so a matter they closed is never brought back. Returns the ones it planned.
 *
 * Looked up and written under the person's lock, in one transaction (`c`, or one of its own): two reads of the same
 * mail at once (the push sync and the regular look) would otherwise both find nothing planned and both plan it, and
 * the person would be told twice.
 */
export async function plan(userId: string, plans: Plan[], c?: pg.PoolClient): Promise<Plan[]> {
  if (!plans.length) return []
  const run = async (c: pg.PoolClient) => {
    await planLock(c, userId)
    // The person's own schedules, through their index, then by key.
    const have = new Set((await c.query<{ key: string }>(`SELECT payload->>'key' AS key FROM schedules WHERE user_id = $1 AND payload->>'key' = ANY($2::text[])`, [userId, plans.map((p) => p.key)])).rows.map((r) => r.key))
    const fresh = plans.filter((p, i) => !have.has(p.key) && plans.findIndex((x) => x.key === p.key) === i)
    for (const p of fresh) {
      await c.query(`INSERT INTO schedules (id, user_id, kind, title, next_run_at, payload) VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5::jsonb)`,
        [userId, p.kind, p.title.slice(0, 120), p.at, JSON.stringify({ instructions: p.instructions, key: p.key, deadline: p.deadline ?? null, ...(p.from ? { from: p.from } : {}), ...(p.site ? { site: p.site } : {}) })])
    }
    return fresh
  }
  return c ? run(c) : tx(run)
}
