// The contacts on a person's phone, once they connect them in the Android app (issue #348). Three things are done
// with them and no others: showing which of them already use Impulse (to add as trusted people), listing the rest
// to invite, and letting the person's own Impulse look a name up ("message Meera").
//
// They are the person's own, and other people's numbers, so:
//  - only a name and a number are kept for each, and there is nowhere to keep more;
//  - a sync replaces the set, so someone taken off the phone is gone at the next one, and rows not refreshed for
//    ninety days are removed (db/retention.ts), so an account gone quiet keeps none;
//  - one account holds only so many, starts only so many syncs a day, and sends only so many numbers a day
//    (counted number by number, whatever a batch says of itself), so nobody can put list after list of numbers to
//    the test to learn who uses Impulse;
//  - someone who turned connecting off, is not in yet, or blocked the person (or was blocked) is never shown as
//    being on Impulse. They look like anyone who is not, and a block is never revealed;
//  - disconnecting deletes every one, and both choices are kept as consents;
//  - they never reach "Help improve Impulse", and no other person is ever shown them.
import { and, asc, eq, gt, lt, or, sql } from 'drizzle-orm'
import { orm, q } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { events, type User } from '../db/repo.ts'
import { ceilings } from '../safety/limits.ts'

/** How many contacts one request may carry. The app sends a long list in batches of this. */
export const BATCH = 500
/** How many of a person's contacts on Impulse are shown. A person knows tens of people here, not thousands. */
const PEOPLE = 500
const NAME_MAX = 100

export interface PhoneContact { name: string; phone: string }
/** Where the person stands with a contact who is on Impulse: nothing yet, asked, or already trusted. */
export type Standing = 'add' | 'asked' | 'trusted'

/** A whole international number, as the app sends it after reading the phone's own format. */
const E164 = /^\+[1-9]\d{6,14}$/

/** One contact as sent, made safe to keep, or nothing when it has no usable number. */
function clean(c: unknown, own: string): PhoneContact | undefined {
  const x = c as { name?: unknown; phone?: unknown } | null
  if (!x || typeof x !== 'object' || typeof x.phone !== 'string' || !E164.test(x.phone) || x.phone === own) return undefined
  // One line of words: a contact's name is shown in lists and given to the agent.
  const name = typeof x.name === 'string' ? x.name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : ''
  return { name: name || x.phone, phone: x.phone }
}

/**
 * Keeps one batch of a sync. `started` is when this sync began (the answer to its first batch): every row sent is
 * stamped now, and when the last batch says so, whatever was not sent since `started` is removed. Rows past the
 * ceiling on how many one account holds are not kept.
 */
export async function syncContacts(u: User, sent: unknown[], o: { started: Date; done: boolean }): Promise<{ total: number }> {
  const seen = new Set<string>()
  const rows = sent.flatMap((c) => {
    const one = clean(c, u.phone)
    if (!one || seen.has(one.phone)) return []
    seen.add(one.phone)
    return [one]
  })
  if (rows.length) {
    // Room is counted against rows this sync has not touched yet being removed at its end: what counts is how many
    // this sync has kept so far, plus these. One statement, so two batches at once cannot both pass the ceiling.
    await q(
      `WITH room AS (SELECT greatest(0, $4::int - (SELECT count(*)::int FROM phone_contacts WHERE user_id = $1 AND synced_at >= $5 AND phone <> ALL($2::text[]))) AS n),
       sent AS (SELECT * FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS s(phone, name, i))
       INSERT INTO phone_contacts (user_id, phone, name, synced_at)
       SELECT $1, phone, name, now() FROM sent WHERE i <= (SELECT n FROM room)
       ON CONFLICT (user_id, phone) DO UPDATE SET name = excluded.name, synced_at = excluded.synced_at`,
      [u.id, rows.map((r) => r.phone), rows.map((r) => r.name), ceilings.contactsPerPerson(), o.started],
    )
  }
  if (o.done) {
    await orm().delete(t.phoneContacts).where(and(eq(t.phoneContacts.userId, u.id), lt(t.phoneContacts.syncedAt, o.started)))
    // Connecting is a choice, kept once: a later sync is the same choice still standing.
    if (!(await consented(u.id))) await events.note(u.id, 'consent', { setting: 'phoneContacts', value: true })
  }
  const [n] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM phone_contacts WHERE user_id = $1`, [u.id])
  return { total: n?.n ?? 0 }
}

/** Whether the person's last word on connecting their contacts was yes. */
async function consented(userId: string): Promise<boolean> {
  const [last] = await q<{ value: boolean }>(`SELECT (payload->>'value')::boolean AS value FROM events WHERE user_id = $1 AND kind = 'consent' AND payload->>'setting' = 'phoneContacts' ORDER BY created_at DESC LIMIT 1`, [userId])
  return last?.value === true
}

/** Deletes every contact of theirs. Answers whether there were any. */
export async function disconnectContacts(userId: string): Promise<boolean> {
  const gone = await orm().delete(t.phoneContacts).where(eq(t.phoneContacts.userId, userId)).returning({ phone: t.phoneContacts.phone })
  if (gone.length || (await consented(userId))) await events.note(userId, 'consent', { setting: 'phoneContacts', value: false })
  return gone.length > 0
}

/**
 * Their contacts who are on Impulse and may be shown as such, by the name on the phone, with where the person
 * stands with each. Each contact's account is found by the unique index on users.phone. Left out: anyone not let
 * in yet or gone, anyone who turned connecting off, and anyone in a block either way.
 */
export async function peopleOnImpulse(u: User): Promise<Array<PhoneContact & { state: Standing; userId: string }>> {
  const rows = await q<{ name: string; phone: string; id: string; mine: string | null; theirs: string | null }>(
    `SELECT c.name, c.phone, o.id,
       (SELECT status FROM connections WHERE from_user_id = $1 AND to_user_id = o.id ORDER BY created_at DESC LIMIT 1) AS mine,
       (SELECT status FROM connections WHERE from_user_id = o.id AND to_user_id = $1 ORDER BY created_at DESC LIMIT 1) AS theirs
     FROM phone_contacts c JOIN users o ON o.phone = c.phone
     WHERE c.user_id = $1 AND o.id <> $1 AND o.status = 'active' AND o.connections_on
     ORDER BY c.name, c.phone LIMIT $2`,
    [u.id, PEOPLE],
  )
  return rows
    .filter((r) => r.mine !== 'blocked' && r.theirs !== 'blocked')
    .map((r) => ({ name: r.name, phone: r.phone, userId: r.id, state: r.mine === 'active' && r.theirs === 'active' ? 'trusted' : r.mine === 'requested' ? 'asked' : 'add' }))
}

/** Whether they have connected their contacts, and how many are kept. */
export async function contactsTotal(userId: string): Promise<number> {
  const [n] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM phone_contacts WHERE user_id = $1`, [userId])
  return n?.n ?? 0
}

/** What is typed, as words to find: never a pattern. */
const like = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

/** Where the next page of the list starts: after this name and number. Opaque to the app. */
const cursorOf = (c: PhoneContact) => Buffer.from(JSON.stringify([c.name, c.phone])).toString('base64url')
export function readCursor(s: string): PhoneContact | undefined {
  try {
    const [name, phone] = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as unknown[]
    return typeof name === 'string' && typeof phone === 'string' ? { name, phone } : undefined
  } catch {
    return undefined
  }
}

/**
 * The contacts to invite: all of theirs but the ones shown as on Impulse, by name, a page at a time, optionally
 * only those whose name or number holds what was typed. Read in order through phone_contacts_user_name.
 */
export async function inviteList(u: User, o: { query?: string; after?: PhoneContact; limit: number }): Promise<{ items: PhoneContact[]; more: boolean; next?: string }> {
  const shown = new Set((await peopleOnImpulse(u)).map((p) => p.phone))
  const items: PhoneContact[] = []
  let after = o.after
  // A page may lose a few rows to the people shown above: it is topped up, a bounded number of times.
  for (let round = 0; round < 4 && items.length <= o.limit; round++) {
    const rows = await orm().select({ name: t.phoneContacts.name, phone: t.phoneContacts.phone }).from(t.phoneContacts)
      .where(and(
        eq(t.phoneContacts.userId, u.id),
        after ? or(gt(t.phoneContacts.name, after.name), and(eq(t.phoneContacts.name, after.name), gt(t.phoneContacts.phone, after.phone))) : undefined,
        o.query ? sql`(${t.phoneContacts.name} ilike ${like(o.query)} or ${t.phoneContacts.phone} like ${like(o.query.replace(/[^\d+]/g, '') || o.query)})` : undefined,
      ))
      .orderBy(asc(t.phoneContacts.name), asc(t.phoneContacts.phone)).limit(o.limit + 1)
    for (const r of rows) if (!shown.has(r.phone)) items.push(r)
    if (rows.length <= o.limit) break
    after = rows.at(-1)!
  }
  const page = items.slice(0, o.limit)
  const more = items.length > o.limit
  return { items: page, more, ...(more ? { next: cursorOf(page.at(-1)!) } : {}) }
}

/** One of their contacts by number, if it is one, with whether it is shown as on Impulse. */
export async function contactFor(u: User, phone: string): Promise<(PhoneContact & { state?: Standing }) | undefined> {
  const [c] = await orm().select({ name: t.phoneContacts.name, phone: t.phoneContacts.phone }).from(t.phoneContacts).where(and(eq(t.phoneContacts.userId, u.id), eq(t.phoneContacts.phone, phone)))
  if (!c) return undefined
  const on = (await peopleOnImpulse(u)).find((p) => p.phone === phone)
  return { ...c, ...(on ? { state: on.state } : {}) }
}

/** The person's contacts whose name or number holds what was asked, for their own Impulse to look someone up. */
export async function findInPhonebook(userId: string, text: string, limit = 10): Promise<PhoneContact[]> {
  const words = text.trim()
  if (!words) return []
  const digits = words.replace(/[^\d+]/g, '')
  return orm().select({ name: t.phoneContacts.name, phone: t.phoneContacts.phone }).from(t.phoneContacts)
    .where(and(eq(t.phoneContacts.userId, userId), sql`(${t.phoneContacts.name} ilike ${like(words)}${digits.length >= 3 ? sql` or ${t.phoneContacts.phone} like ${like(digits)}` : sql``})`))
    .orderBy(asc(t.phoneContacts.name), asc(t.phoneContacts.phone)).limit(limit)
}
