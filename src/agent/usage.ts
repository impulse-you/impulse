// The daily usage allowance (R14.5): each person's model spend per local
// day, reset at their midnight. It has two points. Past the first, replies
// are slowed (each waits two minutes), though replies to an approval already
// in flight still go through at once. Past the second, what the person
// writes is not answered until the reset: it is kept and answered then.
// What Impulse sends of itself (a reminder, a check-in, the result of work)
// still goes. The person is told once at each point. Calls have their own allowance, in
// minutes, with the same reset (see voice/calls.ts).
//
// The people who run Impulse (IMPULSE_ADMIN_PHONES) have no allowance: they test and demo it all day.
import { and, eq, gte, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { spend } from '../db/schema.ts'
import type { User } from '../db/repo.ts'
import { isAdmin } from '../admins.ts'
import { personSince } from './spent.ts'

/** Where replies slow down. */
export const dailyAllowanceUsd = () => Number(process.env.IMPULSE_DAILY_ALLOWANCE_USD ?? 2)

/** Where replies stop for the day. Never below the slowing point: set under it, replies stop where they would have slowed. */
export const dailyStopUsd = () => Math.max(dailyAllowanceUsd(), Number(process.env.IMPULSE_DAILY_STOP_USD ?? 4))

/** How long a reply waits once the person is past today's allowance. */
export const slowReplyMs = () => Number(process.env.IMPULSE_SLOW_REPLY_SECONDS ?? 120) * 1000

/** The start of the person's local day, as a UTC instant. */
export function localMidnight(now: Date, timeZone: string): Date {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(now).map((p) => [p.type, p.value]))
  const sinceMidnight = (Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second)) * 1000
  return new Date(Math.floor((now.getTime() - sinceMidnight) / 1000) * 1000)
}

/**
 * What the person has spent since their midnight. Read on every turn, so it is kept for about a minute on each
 * copy (spent.ts): past the allowance, replies slow at once on the copy that spent it and within that minute on
 * any other. Served by spend_user_id_created_at.
 */
export async function usedToday(user: Pick<User, 'id' | 'timeZone'>, now = new Date()): Promise<number> {
  const since = localMidnight(now, user.timeZone)
  return personSince(user.id, since, async () => {
    const [r] = await orm().select({ usd: sql<number>`coalesce(sum(${spend.usd}), 0)` }).from(spend).where(and(eq(spend.userId, user.id), gte(spend.createdAt, since)))
    return Number(r?.usd ?? 0)
  })
}

export interface Usage {
  used: number
  /** Where replies slow down, in US dollars. */
  allowance: number
  /** Where replies stop, in US dollars: the whole of the day's allowance as the person sees it. */
  stop: number
  /** The share of the whole day's allowance used. It reads 100 only once replies have stopped. */
  percent: number
  /** The share at which replies slow down. */
  slowPercent: number
  /** Past the slowing point. */
  over: boolean
  /** Past the stop: what they write is not answered until the reset. */
  stopped: boolean
  resetsAt: Date
  /** Has no allowance at all (runs Impulse). */
  unlimited: boolean
  /** How long each reply waits once past the allowance, so Settings says what really happens. */
  slowSeconds: number
}

export async function usage(user: Pick<User, 'id' | 'timeZone'> & { phone?: string | null }, now = new Date()): Promise<Usage> {
  const used = await usedToday(user, now)
  const allowance = dailyAllowanceUsd()
  const stop = dailyStopUsd()
  const unlimited = isAdmin(user.phone)
  return { used, allowance, stop, percent: unlimited ? 0 : Math.min(100, Math.floor((used / stop) * 100)), slowPercent: Math.round((allowance / stop) * 100), over: !unlimited && used >= allowance, stopped: !unlimited && used >= stop, resetsAt: new Date(localMidnight(now, user.timeZone).getTime() + 24 * 3600_000), unlimited, slowSeconds: Math.round(slowReplyMs() / 1000) }
}

/** "midnight", or the local time it resets when that is not midnight (the day a clock changes). */
export function resetWords(at: Date, timeZone: string): string {
  const t = at.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return t === '00:00' ? 'midnight' : t
}

const span = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/**
 * Today's usage for the agent, so "how much have I used?" gets a true answer: the share of the allowance used,
 * when it resets, and what happens as it is used (replies slow down, then stop). A share, never dollars: the
 * allowance is not something they buy. Calls have their own minutes and are added when given.
 */
export function usageLine(u: Usage, timeZone: string, now: Date, calls?: { used: number; allowance: number }): string {
  const callsLine = calls ? ` Calls: ${Math.round(calls.used)} of ${calls.allowance} minutes used today, reset at the same time.` : ''
  if (u.unlimited) return `Today's usage: no daily allowance (they help run Impulse), so their replies are never slowed or stopped.${callsLine}`
  const wait = u.slowSeconds >= 90 ? `${Math.round(u.slowSeconds / 60)} minutes` : u.slowSeconds >= 60 ? 'a minute' : `${u.slowSeconds} seconds`
  const slow = u.slowPercent < 100 ? ` Past ${u.slowPercent}% each reply waits about ${wait} before it starts, though answers to approvals, their own reminders and results of work already under way still go at once.` : ''
  return `Today's usage: ${u.percent}% of their daily allowance used. It resets at ${resetWords(u.resetsAt, timeZone)} their time (in ${span(u.resetsAt.getTime() - now.getTime())}).${slow} At 100% what they write is not answered until the reset (it is kept and answered then), though reminders, check-ins and results of work under way still reach them.${u.stopped ? ' They are at 100% now. This wake is only for what you are sending them yourself, so do not answer anything they have written since their messages stopped being answered. It is answered after the reset.' : u.over ? ` They are past ${u.slowPercent}% now, so your replies are being slowed.` : ''}${callsLine} If they ask how much they have used, give the percent and when it resets.`
}
