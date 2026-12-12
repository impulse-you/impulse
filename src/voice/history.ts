// What was said on recent phone calls with a person. A call's transcript was saved but nothing read it, so
// chat did not know what had been said on a call, and neither did the next call. Calls Impulse made to a
// business are not here: their outcome already reaches chat as a finished task.
import { and, desc, eq, gte, isNotNull, isNull } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { calls } from '../db/schema.ts'

export interface PastCall {
  at: Date
  medium: string
  /** True when the person rang Impulse; false when Impulse rang them. */
  theyCalled: boolean
  transcript: string
}

/** The latest calls with the person that have a transcript, newest first, from the last `days` days. */
export async function recentCalls(userId: string, limit = 3, days = 14, now = new Date()): Promise<PastCall[]> {
  const rows = await orm()
    .select({ at: calls.startedAt, medium: calls.medium, direction: calls.direction, summary: calls.summary })
    .from(calls)
    // A call to someone else's Impulse was not a call with this one, so it is not among what it was told.
    .where(and(eq(calls.userId, userId), isNull(calls.calleeId), eq(calls.status, 'ended'), isNotNull(calls.summary), gte(calls.startedAt, new Date(now.getTime() - days * 86400_000))))
    .orderBy(desc(calls.startedAt))
    .limit(limit)
  return rows.filter((r) => (r.summary ?? '').trim()).map((r) => ({ at: r.at, medium: r.medium === 'whatsapp' ? 'WhatsApp' : r.medium === 'app' ? 'Impulse app' : 'phone', theyCalled: r.direction === 'in', transcript: (r.summary ?? '').trim() }))
}

/** A call as text for a prompt: when, who rang whom, and what was said, cut to `max` characters from the end. */
export function callText(c: PastCall, when: string, max: number): string {
  const said = c.transcript.length > max ? `…${c.transcript.slice(-max)}` : c.transcript
  return `[${when}] ${c.medium} call, ${c.theyCalled ? 'they rang you' : 'you rang them'}:\n${said}`
}
