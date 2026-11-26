// Letting people in from the waitlist (R1.6): their spot opens, and the
// agent texts them once, in the chat they already use.
import { asc, eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { users as table } from '../db/schema.ts'
import { events, users } from '../db/repo.ts'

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
