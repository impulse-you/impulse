// Gmail by push (#304, 2C item 3): what is new in a pushed mailbox, read once. The google_mail_sync job asks Gmail for
// the history since its cursor (the history id where the last sync stopped), takes only the mail added to the inbox,
// leaves out Promotions and Social by their labels before anything else, fetches the headers and snippet of the rest,
// keeps a copy of each (google_mail: date, sender and subject only, any bank code hidden; never the snippet, which
// only the model reads, here), and has the same model read only that new mail as
// the six-hourly read did (observe.ts distil), with the same writes. The few mails whose snippet does not say what is
// asked of the person are given to it in full, when it asks, and their text is kept nowhere. Only then does the cursor move on, so a sync that
// fails midway is read again from where it was. A cursor Gmail no longer knows (404) falls back to one read of the
// last 7 days, as before push, and starts again from a fresh one.
//
// Then the Gmail webhook: Pub/Sub delivers each change as a push, signed (pubsub.ts). Every push for a mailbox in
// one half hour is one sync, queued to run when the half hour ends. Mail someone is waiting for (mailwait.ts) is
// looked for at once instead: a sign-in code or an awaited reply cannot wait half an hour.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { config } from '../config.ts'
import { one, q } from '../db/pool.ts'
import { BULK, users } from '../db/repo.ts'
import { queueOrRun } from '../runnow.ts'
import { googlePushDropped } from '../metrics.ts'
import { json, refuse } from '../server.ts'
import { aboutPayment, codeIn, hideBankCodes } from './codes.ts'
import { gapi, GMAIL, GoogleError, header, inFlight } from './google.ts'
import { currentAccount } from './oauth.ts'
import { distil, numbered, type Shown } from './observe.ts'
import { verifyPushToken, KeysUnavailable } from './pubsub.ts'
import { bucketFor, connectorById, MAIL_WAITS_NOW, SYNC_MAIL, type Conn } from './push.ts'

type Json = Record<string, any>

/** Labels whose mail never reaches the model or the copy. */
const LEFT_OUT = new Set(['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'SPAM', 'TRASH', 'DRAFT', 'SENT'])
export const leftOut = (labels: string[] | undefined) => (labels ?? []).some((l) => LEFT_OUT.has(l))
/** The most history pages one sync reads (500 records each); more than that is read as a fallback instead. */
const PAGES = 10
/**
 * The most new messages one sync fetches and reads, the oldest first. When more came, the cursor stops at the last
 * one read and another sync is queued at once for the rest, so none is skipped.
 */
export const MOST = 100
/** At most this many fetched at once (google.ts: Gmail refuses many at once). */
const AT_ONCE = 5

interface Copy { messageId: string; threadId: string; at: Date; sender: string; subject: string; snippet: string | null; labels: string[] }

/**
 * A message as its copy, by the one set of rules every read that keeps copies follows (the push sync, the read of the
 * last week without push, the daily safety read): headers only; Promotions, Social, spam, drafts and sent mail never
 * kept; subject and snippet with any bank code hidden; and no snippet at all for a mail that carries a payment's code.
 */
export function copyFrom(h: { id: string; threadId?: string; labels: string[]; internalDate?: string; date?: string; from: string; subject: string; snippet: string }): Copy | undefined {
  if (leftOut(h.labels)) return undefined
  const all = `${h.subject} ${h.snippet}`
  const at = Number(h.internalDate) > 0 ? new Date(Number(h.internalDate)) : new Date(h.date ?? '')
  return {
    messageId: h.id,
    threadId: h.threadId || h.id,
    at: Number.isNaN(at.getTime()) ? new Date() : at,
    sender: h.from,
    subject: hideBankCodes(h.subject, h.snippet),
    snippet: aboutPayment(all) && codeIn(all) ? null : hideBankCodes(h.snippet, h.subject),
    labels: h.labels,
  }
}

/** A message as Gmail gives it (format=metadata), as its copy (copyFrom). */
export const copyOf = (m: Json): Copy | undefined =>
  copyFrom({ id: String(m.id), threadId: m.threadId ? String(m.threadId) : undefined, labels: ((m.labelIds ?? []) as unknown[]).map(String), internalDate: m.internalDate ? String(m.internalDate) : undefined, date: header(m, 'Date'), from: header(m, 'From'), subject: header(m, 'Subject'), snippet: String(m.snippet ?? '') })

/**
 * Keeps copies of an account's mail, once each: a copy already kept is left as it is. Only the date, the sender and the
 * subject are kept, never the snippet: that is all the copies are for (the export's mail index, what Impulse holds),
 * and it is what the Google verification declared beyond doubt. The snippet is read only in this sync, by the model,
 * and so is the text of the few mails it asks for in full (observe.ts distil, the owner's decision of 2026-12-09).
 */
export async function keepCopies(c: { id: string; userId: string; account: string }, copies: Copy[]): Promise<void> {
  if (!copies.length) return
  await q(`INSERT INTO google_mail (connector_id, user_id, account, message_id, thread_id, at, sender, subject, snippet, labels)
    SELECT $1, $2, $3, m.id, m.thread, m.at, m.sender, m.subject, NULL, string_to_array(m.labels, ' ')
    FROM unnest($4::text[], $5::timestamp[], $6::text[], $7::text[], $8::text[], $9::text[]) AS m(id, at, sender, subject, labels, thread)
    WHERE EXISTS (SELECT 1 FROM connectors WHERE id = $1)
    ON CONFLICT (connector_id, message_id) DO NOTHING`,
  [c.id, c.userId, c.account, copies.map((m) => m.messageId), copies.map((m) => m.at), copies.map((m) => m.sender), copies.map((m) => m.subject), copies.map((m) => m.labels.join(' ')), copies.map((m) => m.threadId)])
}

/**
 * Keeps copies of mail an account's read found without push (observe.ts: the six-hourly or daily read, or the safety
 * read beside push), by the same rules as the push sync. The account is the one the read is acting on.
 */
export async function keepReadMail(userId: string, account: string | undefined, heads: Parameters<typeof copyFrom>[0][]): Promise<void> {
  const c = await one<{ id: string; userId: string; account: string }>(`SELECT id, user_id AS "userId", account FROM connectors WHERE user_id = $1 AND provider = 'google' ${account ? 'AND account = $2' : ''} ORDER BY created_at LIMIT 1`, account ? [userId, account.toLowerCase()] : [userId])
  if (c) await keepCopies(c, heads.map(copyFrom).filter((m): m is Copy => !!m))
}

/**
 * Which of the mails a read without push found may be given to the model in full (observe.ts distil): one a copy
 * is kept of (so never a promotion), that carries no code for a payment, and that has no copy yet. A copy is kept once
 * a mail has been read, so each is read in full at most once however often the same week of mail is looked at.
 */
export async function mayBeReadInFull(userId: string, account: string | undefined, heads: Parameters<typeof copyFrom>[0][]): Promise<Set<string>> {
  const fit = heads.filter((h) => copyFrom(h)?.snippet != null).map((h) => h.id)
  if (!fit.length) return new Set()
  const kept = new Set((await q<{ id: string }>(`SELECT m.message_id AS id FROM google_mail m WHERE m.message_id = ANY($2::text[]) AND m.connector_id = (
    SELECT id FROM connectors WHERE user_id = $1 AND provider = 'google' ${account ? 'AND account = $3' : ''} ORDER BY created_at LIMIT 1)`, account ? [userId, fit, account.toLowerCase()] : [userId, fit])).map((r) => r.id))
  return new Set(fit.filter((id) => !kept.has(id)))
}

/** The inbox mail added since `cursor`, oldest first, and where Gmail's history now stands. Throws 404 as Google does. */
async function sinceCursor(c: Conn, cursor: string): Promise<{ ids: string[]; latest: string; more?: boolean } | 'too much'> {
  // Each message with the history record that added it, so the cursor can stop after any one of them.
  const added: Array<{ id: string; at: string }> = []
  const seen = new Set<string>()
  let page: string | undefined
  let latest = cursor
  for (let n = 0; n < PAGES; n++) {
    const d = await gapi(c.userId, `${GMAIL}/history?startHistoryId=${encodeURIComponent(cursor)}&historyTypes=messageAdded&labelId=INBOX&maxResults=500${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`)
    for (const h of (d.history ?? []) as Json[]) {
      for (const a of (h.messagesAdded ?? []) as Json[]) {
        // Promotions and Social are left out here, by label, before a single message is fetched.
        const id = a.message?.id ? String(a.message.id) : ''
        if (id && !leftOut(a.message.labelIds) && !seen.has(id)) {
          seen.add(id)
          added.push({ id, at: String(h.id) })
        }
      }
    }
    if (d.historyId) latest = String(d.historyId)
    page = d.nextPageToken ? String(d.nextPageToken) : undefined
    if (!page) {
      if (added.length <= MOST) return { ids: added.map((x) => x.id), latest }
      // Cut after a whole history record: the cursor names a record, and the next sync starts after it.
      let n = MOST
      while (n < added.length && added[n]!.at === added[MOST - 1]!.at) n++
      if (n === added.length) return { ids: added.map((x) => x.id), latest }
      return { ids: added.slice(0, n).map((x) => x.id), latest: added[n - 1]!.at, more: true }
    }
  }
  return 'too much'
}

/** The fallback: the last 7 days of inbox mail, as the read before push took it, and the mailbox's history id now. */
async function lastWeek(c: Conn): Promise<{ ids: string[]; latest: string }> {
  // The history id is taken first, so nothing that lands during the read is missed by the next sync.
  const latest = String((await gapi(c.userId, `${GMAIL}/profile`)).historyId ?? '')
  const list = await gapi(c.userId, `${GMAIL}/messages?q=${encodeURIComponent('in:inbox newer_than:7d -category:promotions -category:social')}&maxResults=60`)
  return { ids: ((list.messages ?? []) as Json[]).map((m) => String(m.id)).reverse(), latest }
}

export interface MailSync { read: number; stored: number; distilled: boolean; fallback: boolean; more?: boolean }

/**
 * Syncs one pushed mailbox from its cursor (see the top of this file). An account with no cursor (no watch was ever
 * started) has the last week's mail kept as copies, and nothing more. Returns what it did, or undefined when the
 * account is gone or broken.
 */
export async function syncMail(connectorId: string): Promise<MailSync | undefined> {
  const c = await connectorById(connectorId)
  if (!c || c.brokenAt) return undefined
  const w = await one<{ cursor: string | null }>(`SELECT cursor FROM google_watches WHERE connector_id = $1 AND kind = 'gmail'`, [c.id])
  const cursor = w?.cursor ?? undefined
  return currentAccount.run(c.account || undefined, async () => {
    let found: { ids: string[]; latest: string; more?: boolean }
    let fallback = false
    try {
      // No cursor (no watch was ever started): the last week, for its copies.
      const r = cursor ? await sinceCursor(c, cursor) : 'too much'
      if (!cursor) fallback = true
      fallback ||= r === 'too much'
      found = r === 'too much' ? await lastWeek(c) : r
    } catch (e) {
      // Gmail no longer keeps history that far back.
      if (!(e instanceof GoogleError && e.status === 404)) throw e
      fallback = true
      found = await lastWeek(c)
    }
    // The fallback reads at most 60, the newest; a sync since the cursor at most MOST, the oldest (sinceCursor).
    const ids = found.more ? found.ids : found.ids.slice(-MOST)
    // A message stored by a sync that failed later is not fetched again, but is read again with the rest.
    const have = new Map((await q<Copy & { messageId: string }>(`SELECT message_id AS "messageId", thread_id AS "threadId", at, sender, subject, snippet, labels FROM google_mail WHERE connector_id = $1 AND message_id = ANY($2::text[])`, [c.id, ids])).map((r) => [r.messageId, r]))
    const fetched = await inFlight(ids.filter((id) => !have.has(id)), AT_ONCE, async (id) => {
      try {
        return copyOf(await gapi(c.userId, `${GMAIL}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`))
      } catch (e) {
        // Deleted since it came: nothing to read.
        if (e instanceof GoogleError && e.status === 404) return undefined
        throw e
      }
    })
    const fresh = fetched.filter((m): m is Copy => !!m)
    await keepCopies(c, fresh)
    // An account with no Gmail watch (syncMailNow, to fill its copies): only the copies, which the six-hourly read
    // already distils.
    if (!cursor) return { read: ids.length, stored: fresh.length, distilled: false, fallback: true }
    const mail = [...have.values(), ...fresh].sort((a, b) => b.at.getTime() - a.at.getTime())
    let distilled = false
    if (mail.length) {
      const user = await users.byId(c.userId)
      if (user && user.status !== 'deleted') {
        // Everything here is new since the cursor, so any of it may be read in full, except a mail that carries a
        // code (it has no snippet). One kept by a sync that failed later has no snippet to go by either way: its text
        // is still given with any bank code hidden (observe.ts inFull), which is all its line would have had hidden.
        const shown: Shown[] = mail.map((m) => ({ id: m.messageId, account: c.account || undefined, at: m.at, from: m.sender, subject: m.subject, readable: have.has(m.messageId) || m.snippet !== null }))
        const digest = ['Recent email (newest first):', ...mail.map((m, i) => `- ${m.at.toISOString()} | ${m.sender} | ${m.subject} | ${m.snippet ?? ''} | ${numbered(i + 1, shown[i]!.readable)}`)].join('\n')
        const out = await distil(user, 'google', digest, shown)
        distilled = true
        // Something worth raising now: the check-in pass looks at them at its next minute rather than hours on,
        // under its own rules (their daytime, a quiet spell, their pace).
        if (out.highlight.trim()) await q(`UPDATE users SET next_initiative_at = least(next_initiative_at, $2) WHERE id = $1`, [c.userId, new Date()])
      }
    }
    // Only now, with the copies kept and read, does the cursor move on; never backwards (two syncs at once).
    if (found.latest) {
      await q(`UPDATE google_watches SET cursor = $2 WHERE connector_id = $1 AND kind = 'gmail' AND (cursor IS NULL OR $2::numeric > cursor::numeric OR $3)`, [c.id, found.latest, fallback])
    }
    // More came than one sync reads: the rest straight after, from where this one stopped.
    if (found.more) await queueOrRun(SYNC_MAIL, c.userId, { connectorId: c.id }, { id: `gmail:${c.id}:after:${found.latest}`, priority: BULK })
    return { read: ids.length, stored: fresh.length, distilled, fallback, ...(found.more ? { more: true } : {}) }
  })
}

/** Syncs one mailbox now, in this process (scripts and the preview). */
export const syncMailNow = (connectorId: string) => syncMail(connectorId)

// ---- The Gmail webhook ----------------------------------------------------------------------------------------

/** Pushes within this long of each other are one sync, run when the stretch ends. */
export const MAIL_BUCKET_MS = 30 * 60_000
/** Awaited mail is looked for after pushes this close together are folded into one look. */
export const WAITS_BUCKET_MS = 10_000

/** The mailbox and history id a push carries, or undefined when it cannot be read. */
export function pushOf(raw: string): { email: string; historyId: string } | undefined {
  try {
    const body = JSON.parse(raw) as { message?: { data?: string } }
    const d = JSON.parse(Buffer.from(String(body.message?.data ?? ''), 'base64').toString('utf8')) as { emailAddress?: unknown; historyId?: unknown }
    if (typeof d.emailAddress !== 'string' || !d.emailAddress.includes('@') || d.historyId === undefined) return undefined
    return { email: d.emailAddress.trim().toLowerCase(), historyId: String(d.historyId) }
  } catch {
    return undefined
  }
}

/**
 * A Gmail push from Pub/Sub. Its signed token is checked (pubsub.ts); a push that fails the check is refused, and one
 * that cannot be checked because Google's keys could not be read is answered 503, so Pub/Sub sends it again. Then
 * each account of that mailbox (more than one person may have connected it; connectors_google_account) with a live
 * watch gets its half hour's sync, and, if its person is waiting for mail, a look at once. A push for a mailbox no
 * longer watched is acknowledged and dropped. Every answer but a refusal is an acknowledgement, so it is not resent.
 */
export async function gmailHook(req: IncomingMessage, res: ServerResponse, raw: string, now = Date.now()): Promise<void> {
  const p = config.google.push
  if (!p.audience || !p.serviceAccount) return refuse(req, res)
  let ok: boolean
  try {
    ok = await verifyPushToken(req.headers.authorization, { audience: p.audience, email: p.serviceAccount, now })
  } catch (e) {
    if (!(e instanceof KeysUnavailable)) throw e
    console.warn('[push] gmail push not checked:', e.message)
    return json(res, 503, { error: 'try again' })
  }
  if (!ok) return refuse(req, res)
  const push = pushOf(raw)
  if (!push) {
    googlePushDropped.inc({ kind: 'gmail', why: 'unreadable' })
    return json(res, 200, { ok: true })
  }
  const watched = await q<{ id: string; userId: string; waiting: boolean }>(`SELECT c.id, c.user_id AS "userId",
      EXISTS (SELECT 1 FROM schedules s WHERE s.user_id = c.user_id AND s.kind = 'mail' AND s.active) AS waiting
    FROM connectors c JOIN google_watches w ON w.connector_id = c.id AND w.kind = 'gmail' AND w.cursor IS NOT NULL
    WHERE c.provider = 'google' AND c.account = $1 AND c.broken_at IS NULL`, [push.email])
  if (!watched.length) googlePushDropped.inc({ kind: 'gmail', why: 'unknown mailbox' })
  const soon = Math.floor(now / WAITS_BUCKET_MS)
  for (const c of watched) {
    // Every push in this account's half hour is covered by this one job, which runs once the half hour has ended, at
    // bulk priority: a person waiting on a reply is never queued behind a sync. The half hours of each account start
    // at a moment of their own (bucketFor), so the syncs of many accounts are spread over the half hour.
    const b = bucketFor(c.id, now, MAIL_BUCKET_MS)
    await queueOrRun(SYNC_MAIL, c.userId, { connectorId: c.id }, { id: `gmail:${c.id}:${b.n}`, runAt: b.end, priority: BULK })
    // Mail someone is waiting for is looked for at once, as a reply would be.
    if (c.waiting) await queueOrRun(MAIL_WAITS_NOW, c.userId, { connectorId: c.id }, { id: `gwait:${c.id}:${soon}`, runAt: new Date((soon + 1) * WAITS_BUCKET_MS) })
  }
  json(res, 200, { ok: true })
}
