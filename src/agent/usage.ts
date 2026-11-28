// The daily usage allowance (R14.6): each person's model spend per local
// day, reset at their midnight. Past it, replies are not stopped but slowed
// (each waits five minutes) and the person is told once; replies to an
// approval already in flight still go through at once. Calls have their own
// allowance, in minutes, with the same reset (see voice/calls.ts).
//
// The people who run Impulse (IMPULSE_ADMIN_PHONES) have no allowance: they test and demo it all day.
import { and, eq, gte, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { spend } from '../db/schema.ts'
import type { User } from '../db/repo.ts'
import { isAdmin } from '../admins.ts'

export const dailyAllowanceUsd = () => Number(process.env.IMPULSE_DAILY_ALLOWANCE_USD ?? 5)

/** The start of the person's local day, as a UTC instant. */
export function localMidnight(now: Date, timeZone: string): Date {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(now).map((p) => [p.type, p.value]))
  const sinceMidnight = (Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second)) * 1000
  return new Date(Math.floor((now.getTime() - sinceMidnight) / 1000) * 1000)
}

export async function usedToday(user: Pick<User, 'id' | 'timeZone'>, now = new Date()): Promise<number> {
  const [r] = await orm().select({ usd: sql<number>`coalesce(sum(${spend.usd}), 0)` }).from(spend).where(and(eq(spend.userId, user.id), gte(spend.createdAt, localMidnight(now, user.timeZone))))
  return Number(r?.usd ?? 0)
}

export async function usage(user: Pick<User, 'id' | 'timeZone'> & { phone?: string | null }, now = new Date()) {
  const used = await usedToday(user, now)
  const allowance = dailyAllowanceUsd()
  const unlimited = isAdmin(user.phone)
  return { used, allowance, percent: unlimited ? 0 : Math.min(100, Math.round((used / allowance) * 100)), over: !unlimited && used >= allowance, resetsAt: new Date(localMidnight(now, user.timeZone).getTime() + 24 * 3600_000) }
}
