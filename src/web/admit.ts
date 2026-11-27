// Who gets in. Sign-up is open: anyone who signs up can use Impulse straight
// away, and an invite is only a way to share it. The waitlist remains for two
// cases: Impulse is at capacity, or IMPULSE_OPEN_SIGNUP=0 turns it back on.
// When a waiting person's spot opens, the agent texts them once, in the chat
// they already use (R1.6).
import { asc, count, eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { users as table } from '../db/schema.ts'
import { events, users } from '../db/repo.ts'

/** Sign-up is open to everyone unless IMPULSE_OPEN_SIGNUP=0 brings the waitlist back. */
export const signupOpen = () => process.env.IMPULSE_OPEN_SIGNUP !== '0'

/** How many more people Impulse has room for (IMPULSE_CAPACITY people with access, default 100,000). */
export async function room(): Promise<number> {
  const [row] = await orm().select({ n: count() }).from(table).where(eq(table.status, 'active'))
  return Math.max(0, Number(process.env.IMPULSE_CAPACITY ?? 100_000) - Number(row?.n ?? 0))
}

/** Whether someone signing up now gets in straight away, with no invite. */
export const letsInNow = async () => signupOpen() && (await room()) > 0

/** While sign-up is open, people still on the waitlist are let in as room allows (the worker runs this now and then). */
export async function drainWaitlist(max = 50): Promise<number> {
  if (!signupOpen()) return 0
  return admitNext(Math.min(max, await room()))
}

export async function admit(userId: string): Promise<boolean> {
  const u = await users.byId(userId)
  if (!u || u.status !== 'waitlist') return false
  await users.update(u.id, { status: 'active' })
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
