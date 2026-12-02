// Suggesting, once, that a person bring the people they plan with (R10.22). Trusted people is what lets
// Impulse sort things out with someone else's Impulse directly, and nobody finds it by themselves. Instinct
// tells each person about it once, unasked ("btw, I could be even more useful if you bring the people you plan
// things with most ... Just send them this link"); so does Impulse.
//
// A fixed rule, not a judgement: to someone who has used Impulse for a few days, has asked it to do at least
// one thing, has connections turned on, and has nobody connected or invited yet. And only on a day they have
// written: a message Impulse starts cannot be delivered on WhatsApp more than 24 hours after the person last
// wrote.
//
// Once means once it has reached them. Being woken to say it is not the same as saying it (the day's limit on
// unprompted messages may hold it back), so what counts is a message to them that carries their link: sent
// by this, or because they asked for the link themselves, which makes the suggestion pointless too. Until
// then it is tried again, at most once a day and three times in all.
import { and, count, desc, eq, like, or, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { events, type User } from '../db/repo.ts'
import { connectLink } from './people.ts'

export const PEOPLE_AFTER_MS = 3 * 86400_000
/** They must have written this recently for it to be said (inside WhatsApp's 24 hours, with room to spare). */
export const WROTE_WITHIN_MS = 20 * 3600_000
/** The note that says it reached them. */
export const SAID = 'people_nudge'
export const TRIES = 3
const DAY_MS = 86400_000

/** What to say, if it is time to say it; undefined otherwise. */
export async function peopleNudge(u: User, now = new Date()): Promise<string | undefined> {
  if (!u.connectionsOn || now.getTime() - u.createdAt.getTime() < PEOPLE_AFTER_MS) return undefined
  if (!u.lastUserMsgAt || now.getTime() - u.lastUserMsgAt.getTime() > WROTE_WITHIN_MS) return undefined
  const [said] = await orm().select({ n: count() }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, SAID)))
  if (Number(said?.n ?? 0) > 0) return undefined
  const [asked] = await orm().select({ n: count() }).from(t.tasks).where(eq(t.tasks.userId, u.id))
  if (Number(asked?.n ?? 0) === 0) return undefined
  const [known] = await orm().select({ n: count() }).from(t.connections).where(or(eq(t.connections.fromUserId, u.id), eq(t.connections.toUserId, u.id)))
  if (Number(known?.n ?? 0) > 0) return undefined
  const link = await connectLink(u.id)
  // It has reached them: note it, and never again.
  const [sent] = await orm().select({ n: count() }).from(t.messages).where(and(eq(t.messages.userId, u.id), eq(t.messages.direction, 'out'), like(t.messages.body, `%${link}%`)))
  if (Number(sent?.n ?? 0) > 0) {
    await events.note(u.id, SAID, {}, now)
    return undefined
  }
  const tries = await orm().select({ at: t.events.createdAt }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'initiative'), sql`${t.events.payload}->>'kind' = 'people'`)).orderBy(desc(t.events.createdAt))
  if (tries.length >= TRIES || (tries[0] && now.getTime() - tries[0].at.getTime() < DAY_MS)) return undefined
  return `Tell them, once and lightly (start with "btw"), that you could be even more useful if the people they plan things with most, like family and close friends, were on Impulse and connected with you: then you can work things out with their Impulses directly (find times that work, plan trips, pass details along) without them going back and forth. Ask nothing and promise nothing else. End with their link to send those people, on its own line after a blank line: ${link}`
}
