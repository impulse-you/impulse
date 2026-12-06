// Mail Impulse is waiting on: a reply to an email it sent for the person, a refund, a booking confirmation, a
// business answering. Gmail is otherwise read every 6 hours, and then only into notes, so such a reply could sit
// unseen for most of a day. While a wait is open its thread or sender is looked for every hour, with no model, and
// the agent is woken only when something new has arrived.
//
// A wait is a schedule row of kind "mail" (no next run, so the schedule runner never fires it): it shows in the
// agent's list of schedules and ends with cancel_schedule, or on its own when it runs out. Replies to what
// gmail_send sends are waited for without the agent asking, since it often forgets to file a wait
// (followthrough.ts).
import { jobsQueued } from '../db/wake.ts'
import { and, eq, sql } from 'drizzle-orm'
import { orm, q } from '../db/pool.ts'
import { drain } from '../passes.ts'
import * as t from '../db/schema.ts'
import { events, TRIES } from '../db/repo.ts'
import { GMAIL, gapi, header } from './google.ts'
import { accountsOf, ConnectorBroken, currentAccount } from './oauth.ts'
import { hideBankCodes } from './codes.ts'

export const MAIL_WAIT_EVERY_MS = 3600_000
const DAY = 86400_000
/** How long the reply to an email Impulse sent is waited for. */
export const SENT_WAIT_DAYS = 7

interface MailWait {
  /** What is being waited for, in a few words. */
  about: string
  thread?: string
  from?: string
  /** The Google account it is in; the main one when there is only one. */
  account?: string
  /** Message ids already seen (and the person's own): only others are new. */
  seen: string[]
  /** When the wait opened: a wait on a sender looks only at mail after it. */
  since: number
  checkedAt: number
  until: number
}

type Found = { id: string; from: string; subject: string; snippet: string }

/**
 * Opens a wait for a thread or a sender. Opening one again for the same thread or sender carries the open one on
 * (it runs to the later end), so a thread is never looked at twice an hour.
 */
export async function openMailWait(userId: string, w: { about: string; thread?: string; from?: string; account?: string; seen?: string[]; days?: number }, now = new Date()): Promise<string> {
  const thread = w.thread?.trim() || undefined
  const from = w.from?.trim().toLowerCase() || undefined
  if (!thread && !from) throw new Error('Give from or thread_id.')
  const account = w.account ?? currentAccount.getStore() ?? (await accountsOf(userId, 'google'))[0]
  const until = now.getTime() + Math.min(30, Math.max(1, w.days ?? 14)) * DAY
  const [open] = await orm().select().from(t.schedules).where(and(eq(t.schedules.userId, userId), eq(t.schedules.kind, 'mail'), eq(t.schedules.active, true), thread ? sql`${t.schedules.payload}->'mail'->>'thread' = ${thread}` : sql`${t.schedules.payload}->'mail'->>'from' = ${from}`))
  if (open) {
    const was = (open.payload as { mail: MailWait }).mail
    await orm().update(t.schedules).set({ payload: { instructions: w.about, mail: { ...was, about: w.about, until: Math.max(was.until, until), seen: [...new Set([...was.seen, ...(w.seen ?? [])])] } } }).where(eq(t.schedules.id, open.id))
    return open.id
  }
  const mail: MailWait = { about: w.about, ...(thread ? { thread } : {}), ...(from ? { from } : {}), ...(account ? { account } : {}), seen: w.seen ?? [], since: now.getTime(), checkedAt: now.getTime(), until }
  const [row] = await orm().insert(t.schedules).values({ userId, kind: 'mail', title: (w.about.charAt(0).toUpperCase() + w.about.slice(1)).slice(0, 160), nextRunAt: null, nextCheckAt: new Date(now.getTime() + MAIL_WAIT_EVERY_MS), payload: { instructions: w.about, mail } }).returning({ id: t.schedules.id })
  return row!.id
}

/**
 * After gmail_send: the reply to what went is waited for in its thread, unless it went only to the person's own
 * addresses. True when a wait is open for it.
 */
export async function waitForReply(userId: string, sent: { id: string; threadId: string; account?: string; to: string[]; subject: string }): Promise<boolean> {
  const own = new Set((await accountsOf(userId, 'google')).map((a) => a.toLowerCase()))
  const to = sent.to.flatMap((a) => a.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []).map((a) => a.toLowerCase())
  if (to.length && to.every((a) => own.has(a))) return false
  await openMailWait(userId, { about: `a reply to "${sent.subject || 'the email sent'}"${to.length ? ` from ${to.join(', ')}` : ''}`, thread: sent.threadId, ...(sent.account ? { account: sent.account } : {}), seen: [sent.id], days: SENT_WAIT_DAYS })
  return true
}

/** What is new for one wait: one request when nothing is, and the person's own mail is never new. */
async function newMail(userId: string, w: MailWait): Promise<Found[]> {
  const seen = new Set(w.seen)
  if (w.thread) {
    const th = await gapi(userId, `${GMAIL}/threads/${encodeURIComponent(w.thread)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`)
    // Only mail that came after the wait opened: a reply into a thread already holds what it answers.
    return ((th.messages ?? []) as Array<Record<string, any>>)
      .filter((m) => !seen.has(m.id) && !(m.labelIds ?? []).some((l: string) => l === 'SENT' || l === 'DRAFT') && (m.internalDate === undefined || Number(m.internalDate) > w.since))
      .map((m) => ({ id: String(m.id), from: header(m, 'From'), subject: header(m, 'Subject'), snippet: String(m.snippet ?? '') }))
  }
  const q = `from:(${w.from}) -from:me after:${Math.floor(w.since / 1000)}`
  const list = await gapi(userId, `${GMAIL}/messages?q=${encodeURIComponent(q)}&maxResults=10`)
  const fresh = ((list.messages ?? []) as Array<{ id: string }>).filter((m) => !seen.has(m.id)).slice(0, 5)
  return Promise.all(fresh.map(async ({ id }) => {
    const m = await gapi(userId, `${GMAIL}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`)
    return { id, from: header(m, 'From'), subject: header(m, 'Subject'), snippet: String(m.snippet ?? '') }
  }))
}

/**
 * The account is no longer connected: nothing to wait on any more. A 401 from Gmail is not this. Access just removed
 * answers 401 until the token runs out, and then the refresh is refused and the account marked broken, which pauses
 * the wait until it is connected again (ConnectorBroken below).
 */
const gone = (err: unknown) => /not connected|not one of their connected|connect again|invalid_grant/i.test(String(err))

/**
 * Looks at each of a person's open waits that is due (an hour since the last look). Wakes the agent once for each
 * wait with something new, and ends a wait that has run out or whose account is gone, quietly. Returns how many
 * woke the agent.
 */
export async function checkMailWaits(userId: string, now = new Date(), o: { pushed?: string } = {}): Promise<number> {
  const rows = await orm().select().from(t.schedules).where(and(eq(t.schedules.userId, userId), eq(t.schedules.kind, 'mail'), eq(t.schedules.active, true)))
  // A push from Gmail says mail just came to this account: its waits are looked at now, whenever they last were.
  const main = o.pushed !== undefined ? (await accountsOf(userId, 'google'))[0] : undefined
  const pushedTo = (w: MailWait) => o.pushed !== undefined && (w.account ?? main) === o.pushed
  let woke = 0
  for (const r of rows) {
    const w = (r.payload as { mail?: MailWait } | null)?.mail
    const end = () => orm().update(t.schedules).set({ active: false }).where(eq(t.schedules.id, r.id))
    if (!w || now.getTime() >= w.until) {
      await end()
      continue
    }
    if (o.pushed !== undefined && !pushedTo(w)) continue
    if (!pushedTo(w) && now.getTime() - w.checkedAt < MAIL_WAIT_EVERY_MS) {
      // Not yet: the pass comes back for it an hour after its last look.
      await orm().update(t.schedules).set({ nextCheckAt: new Date(w.checkedAt + MAIL_WAIT_EVERY_MS) }).where(eq(t.schedules.id, r.id))
      continue
    }
    let fresh: Found[]
    try {
      fresh = await currentAccount.run(w.account, () => newMail(userId, w))
    } catch (err) {
      // The account no longer lets Impulse in: the wait is kept and looked at again each hour, which asks Google
      // nothing until the person connects it again, and then finds what came meanwhile.
      if (err instanceof ConnectorBroken) fresh = []
      else if (gone(err)) {
        await end()
        continue
      } else {
        // Anything else (Gmail busy, a network fault) is tried again at the next hour.
        console.warn(`[mailwait] ${r.id.slice(0, 8)}:`, String(err).slice(0, 160))
        fresh = []
      }
    }
    const seen = [...w.seen, ...fresh.map((f) => f.id)].slice(-60)
    // Recorded only if nobody else recorded a look since this one began: two looks at once (a job run twice, or
    // two queued for the person while the lead moved) find the same mail, and only one of them tells the agent.
    const mine = await orm().update(t.schedules).set({ lastRunAt: now, nextCheckAt: new Date(now.getTime() + MAIL_WAIT_EVERY_MS), payload: { instructions: w.about, mail: { ...w, seen, checkedAt: now.getTime() } } })
      .where(and(eq(t.schedules.id, r.id), sql`(${t.schedules.payload}->'mail'->>'checkedAt')::bigint = ${w.checkedAt}`)).returning({ id: t.schedules.id })
    if (!mine.length || !fresh.length) continue
    // What reaches the agent is mail: a bank's code in it is the person's to give, never read out (codes.ts).
    const mail = fresh.map((f) => ({ ...f, subject: hideBankCodes(f.subject, f.snippet), snippet: hideBankCodes(f.snippet, f.subject) }))
    await events.add(userId, 'mail_reply', { scheduleId: r.id, about: w.about, until: new Date(w.until).toISOString(), ...(w.account ? { account: w.account } : {}), mail })
    woke++
  }
  return woke
}

/**
 * The mail-waits pass. Each open wait is looked at hourly; at a million people with a wait or two each, about
 * 300 to 600 a second. The leader takes 5,000 waits at a time every minute (one batch alone is 83 a second),
 * more while batches come back full for up to 10 s, which is well over that. One statement moves each wait it
 * takes on by an hour and queues a job for each person with no look already waiting, so two copies never take
 * the same wait and a pass never reads them all. A look needs no model: one Gmail request when nothing is new.
 */
export const MAIL_WAITS_PASS_MS = 60_000
export const MAIL_WAITS_BATCH = 5_000

/** Takes up to `limit` waits due a look and queues their people's looks. `taken` counts waits, `queued` looks. */
async function claimMailWaits(now: Date, limit: number): Promise<{ taken: number; queued: number }> {
  const [r] = await q<{ taken: number; queued: number }>(`WITH taken AS (
      UPDATE schedules s SET next_check_at = $1::timestamp + $3 * interval '1 millisecond' WHERE s.id IN (
        SELECT id FROM schedules WHERE kind = 'mail' AND active AND next_check_at <= $1
        ORDER BY next_check_at LIMIT $2 FOR UPDATE SKIP LOCKED)
      RETURNING s.user_id),
    who AS (SELECT DISTINCT user_id FROM taken t WHERE NOT EXISTS (
      -- A look that failed five times never runs again, so it does not hold up the next.
      SELECT 1 FROM jobs j WHERE j.user_id = t.user_id AND j.kind = 'mail_wait' AND j.done_at IS NULL AND j.attempts < $4)),
    queued AS (INSERT INTO jobs (id, kind, user_id, payload, priority)
      SELECT gen_random_uuid()::text, 'mail_wait', user_id, '{}', 1 FROM who RETURNING 1)
    SELECT (SELECT count(*) FROM taken)::int AS taken, (SELECT count(*) FROM queued)::int AS queued`, [now, limit, MAIL_WAIT_EVERY_MS, TRIES])
  if (r?.queued) jobsQueued()
  return r ?? { taken: 0, queued: 0 }
}

/**
 * Queues a look for each person with a wait due. Returns how many looks it queued. Batches are counted in waits,
 * so a full one means more may be due.
 */
export async function queueMailWaits(now = new Date(), batch = MAIL_WAITS_BATCH): Promise<number> {
  return (await drain('mail-waits', (limit) => claimMailWaits(now, limit), batch)).queued
}
