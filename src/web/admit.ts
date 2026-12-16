// Who gets in. New accounts are closed (the owner's decision, 16 Dec 2026): a number with no account is told so
// and gets no code, and nothing, not even an invite, makes a new account until IMPULSE_NEW_ACCOUNTS=1 opens
// them again. People who already have an account are not touched by it.
// When new accounts are open, sign-up is open: anyone who signs up can use Impulse straight
// away, and an invite is only a way to share it. The waitlist remains for two
// cases: Impulse is at capacity, or IMPULSE_OPEN_SIGNUP=0 turns it back on.
// When a waiting person's spot opens, the agent texts them once, in the chat
// they already use (R1.6).
import { asc, count, eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { users as table } from '../db/schema.ts'
import { events, users } from '../db/repo.ts'
import { allow, used, windows } from '../safety/limits.ts'

/**
 * Whether a new account can be made at all. Closed unless IMPULSE_NEW_ACCOUNTS=1, so the closing holds on
 * every copy without a setting, and opening again is a choice someone makes.
 */
export const newAccountsOpen = () => process.env.IMPULSE_NEW_ACCOUNTS === '1'

/** Sign-up is open to everyone unless IMPULSE_OPEN_SIGNUP=0 brings the waitlist back. */
export const signupOpen = () => process.env.IMPULSE_OPEN_SIGNUP !== '0'

/** A ceiling that is off (no limit) unless its variable is set to a number. */
const optional = (name: string) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : Infinity
}

/** How many more people Impulse has room for. No limit unless IMPULSE_CAPACITY sets one. */
export async function room(): Promise<number> {
  const capacity = optional('IMPULSE_CAPACITY')
  if (!Number.isFinite(capacity)) return Infinity
  const [row] = await orm().select({ n: count() }).from(table).where(eq(table.status, 'active'))
  return Math.max(0, capacity - Number(row?.n ?? 0))
}

/**
 * How many people may be let in per day. No limit unless IMPULSE_ADMIT_PER_DAY sets one: Impulse is meant to
 * take on as many people as come. The switch is for the day it is needed; past it, new people wait a day in
 * the queue and nobody is turned away.
 */
export const admitPerDay = () => optional('IMPULSE_ADMIT_PER_DAY')
const ADMITTED = 'admit:day'

/** How many more people may be let in today. */
export async function roomToday(): Promise<number> {
  if (!Number.isFinite(admitPerDay())) return Infinity
  const n = Math.max(0, admitPerDay() - (await used(ADMITTED)))
  if (n === 0) {
    const { alertOwner } = await import('../safety/alerts.ts')
    void alertOwner('admit:day', `${admitPerDay()} people were let in today, the daily ceiling. New sign-ups wait in the queue until tomorrow (IMPULSE_ADMIT_PER_DAY).`).catch((e) => console.error('[admit] alert', e))
  }
  return n
}

/** Counts one more person let in today. */
export const countAdmission = () => allow(ADMITTED, Number.MAX_SAFE_INTEGER, windows.DAY)

/** Whether someone signing up now gets in straight away, with no invite. Asking does not count anyone. */
export const letsInNow = async () => signupOpen() && (await room()) > 0 && (await roomToday()) > 0

/** While sign-up is open, people still on the waitlist are let in as room, and the day's ceiling, allow (the worker runs this now and then). */
export async function drainWaitlist(max = 50): Promise<number> {
  if (!signupOpen()) return 0
  return admitNext(Math.min(max, await room(), await roomToday()))
}

export async function admit(userId: string): Promise<boolean> {
  const u = await users.byId(userId)
  if (!u || u.status !== 'waitlist') return false
  await users.update(u.id, { status: 'active' })
  await countAdmission()
  await events.add(u.id, 'admitted', {})
  return true
}

/** Admits the longest-waiting people, up to `count` (run by hand or on capacity). */
export async function admitNext(count: number): Promise<number> {
  const waiting = await orm().select({ id: table.id }).from(table).where(eq(table.status, 'waitlist')).orderBy(asc(table.createdAt)).limit(count)
  let n = 0
  for (const w of waiting) if (await admit(w.id)) n++
  return n
}
