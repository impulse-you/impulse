// Follow-ups Impulse plans for itself (what comes after a booking, a deadline a mail gave): each is a schedule
// with a key, planned once. The key is what makes a second look at the same booking or the same mail plan nothing.
import { and, eq, inArray, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'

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
}

/** Plans each follow-up once: one already planned (by its key) is left as it is. Returns the ones it planned. */
export async function plan(userId: string, plans: Plan[]): Promise<Plan[]> {
  if (!plans.length) return []
  // The person's own schedules, through their index, then by key.
  const have = new Set((await orm().select({ key: sql<string>`${t.schedules.payload}->>'key'` }).from(t.schedules).where(and(eq(t.schedules.userId, userId), inArray(sql`${t.schedules.payload}->>'key'`, plans.map((p) => p.key))))).map((r) => r.key))
  const fresh = plans.filter((p) => !have.has(p.key))
  if (fresh.length) await orm().insert(t.schedules).values(fresh.map((p) => ({ userId, kind: p.kind, title: p.title.slice(0, 120), nextRunAt: p.at, payload: { instructions: p.instructions, key: p.key, deadline: p.deadline ?? null, ...(p.from ? { from: p.from } : {}) } })))
  return fresh
}
