// Birthdays and anniversaries of the people close to the person, from their Google contacts (connect/read.ts): one
// yearly reminder each, the day before at 10 in the morning their time, through the ordinary schedules. It only asks
// whether they would like to send wishes. Nothing is sent to anyone without their yes, which the tools that send
// (gmail_send and the rest) check in code as always.
import { and, eq, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { nextRun } from '../schedule/cron.ts'
import { BIRTHDAY } from '../schedule/list.ts'
import { mayRaise, prefsOf } from '../agent/pace.ts'

/** The most reminders planned from one account: the closest people first. */
export const MOST_BIRTHDAYS = 25

export interface Occasion {
  /** Stable for the contact: Google's id for them. */
  contact: string
  name: string
  what: 'birthday' | 'anniversary'
  month: number
  day: number
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const dayAndMonth = (month: number, day: number) => `${day} ${MONTHS[month - 1]}`

/** "0 10 13 3 *": 10:00 on the day before. A year that is not a leap year decides, so 1 March is asked on 28 February. */
export function dayBefore(month: number, day: number): string {
  const d = new Date(Date.UTC(2027, month - 1, day) - 86400_000)
  return `0 10 ${d.getUTCDate()} ${d.getUTCMonth() + 1} *`
}

/**
 * Makes the person's reminders from one account (`source`) match `occasions`: new ones added, changed ones moved,
 * ones no longer there removed. One they stopped stays stopped, and is never planned again. Returns how many are set.
 */
export async function planOccasions(user: { id: string; timeZone: string; proactive?: unknown }, source: string, occasions: Occasion[], now = new Date()): Promise<number> {
  // A note the day before about tomorrow: someone who chose to hear less, or turned the nightly notes off, is not
  // asked, and what was planned from this account before goes.
  if (!mayRaise('night_before', prefsOf(user))) occasions = []
  const kept = await orm().select({ id: t.schedules.id, active: t.schedules.active, cron: t.schedules.cron, payload: t.schedules.payload }).from(t.schedules)
    .where(and(eq(t.schedules.userId, user.id), eq(t.schedules.kind, BIRTHDAY), sql`${t.schedules.payload}->>'source' = ${source}`))
  const byKey = new Map(kept.map((s) => [String((s.payload as { key?: string } | null)?.key ?? ''), s]))
  const wanted = new Set<string>()
  let set = 0
  for (const o of occasions.slice(0, MOST_BIRTHDAYS)) {
    const key = `${o.what}:${o.contact}`
    if (wanted.has(key)) continue
    wanted.add(key)
    const cron = dayBefore(o.month, o.day)
    const title = `${o.name}'s ${o.what} is tomorrow`
    const instructions = `Tomorrow (${dayAndMonth(o.month, o.day)}) is ${o.name}'s ${o.what}, from their Google contacts. Ask them in one short message whether they would like to send ${o.name} wishes, and offer to write them. Send nothing to anyone and arrange nothing unless they say yes to it.`
    const old = byKey.get(key)
    if (old && !old.active) continue
    const next = nextRun(cron, user.timeZone, now)
    if (!next) continue
    set++
    const payload = { instructions, key, source }
    if (!old) await orm().insert(t.schedules).values({ userId: user.id, kind: BIRTHDAY, title, cron, nextRunAt: next, payload })
    else if (old.cron !== cron || JSON.stringify(old.payload) !== JSON.stringify(payload)) await orm().update(t.schedules).set({ title, cron, nextRunAt: next, payload }).where(eq(t.schedules.id, old.id))
  }
  const gone = kept.filter((s) => s.active && !wanted.has(String((s.payload as { key?: string } | null)?.key ?? '')))
  for (const s of gone) await orm().delete(t.schedules).where(eq(t.schedules.id, s.id))
  return set
}
