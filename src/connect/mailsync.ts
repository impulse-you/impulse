// Gmail by push (#304, 2C item 3): what is new in a pushed mailbox, read once. The google_mail_sync job asks Gmail for
// the history since its cursor (the history id where the last sync stopped), takes only the mail added to the inbox,
// leaves out Promotions and Social by their labels before anything else, fetches the headers and snippet of the rest,
// keeps a copy of each (google_mail, with any bank code hidden), and has the same model read only that new mail as
// the six-hourly read did (observe.ts distil), with the same writes. Only then does the cursor move on, so a sync that
// fails midway is read again from where it was. A cursor Gmail no longer knows (404) falls back to one read of the
// last 7 days, as before push, and starts again from a fresh one.
//
// Then the Gmail webhook: Pub/Sub delivers each change as a push, signed (pubsub.ts). Every push for a mailbox in
// one half hour is one sync, queued to run when the half hour ends. Mail someone is waiting for (mailwait.ts) is
// looked for at once instead: a sign-in code or an awaited reply cannot wait half an hour.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { config } from '../config.ts'
import { one, q } from '../db/pool.ts'
import { users } from '../db/repo.ts'
import { queueOrRun } from '../runnow.ts'
import { googlePushDropped } from '../metrics.ts'
import { json, refuse } from '../server.ts'
import { aboutPayment, codeIn, hideBankCodes } from './codes.ts'
import { gapi, GMAIL, GoogleError, header, inFlight } from './google.ts'
import { currentAccount } from './oauth.ts'
import { distil } from './observe.ts'
import { verifyPushToken, KeysUnavailable } from './pubsub.ts'
import { connectorById, MAIL_WAITS_NOW, SYNC_MAIL, type Conn } from './push.ts'

type Json = Record<string, any>

/** Labels whose mail never reaches the model or the copy. */
const LEFT_OUT = new Set(['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'SPAM', 'TRASH', 'DRAFT', 'SENT'])
const leftOut = (labels: string[] | undefined) => (labels ?? []).some((l) => LEFT_OUT.has(l))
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

/** A fetched message as its copy: subject and snippet with any bank code hidden, and no snippet at all for a payment's code. */
export function copyOf(m: Json): Copy | undefined {
  const labels = ((m.labelIds ?? []) as string[]).map(String)
  if (leftOut(labels)) return undefined
  const subject = header(m, 'Subject')
  const snippet = String(m.snippet ?? '')
  const all = `${subject} ${snippet}`
  const at = Number(m.internalDate) > 0 ? new Date(Number(m.internalDate)) : new Date(header(m, 'Date'))
  return {
    messageId: String(m.id),
    threadId: String(m.threadId ?? m.id),
    at: Number.isNaN(at.getTime()) ? new Date() : at,
    sender: header(m, 'From'),
    subject: hideBankCodes(subject, snippet),
    snippet: aboutPayment(all) && codeIn(all) ? null : hideBankCodes(snippet, subject),
    labels,
  }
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
 * Syncs one pushed mailbox from its cursor (see the top of this file). Returns what it did, or undefined when the
 * account is gone, broken or has no cursor (no watch was ever started).
 */
export async function syncMail(connectorId: string): Promise<MailSync | undefined> {
  const c = await connectorById(connectorId)
  if (!c || c.brokenAt) return undefined
  const w = await one<{ cursor: string | null }>(`SELECT cursor FROM google_watches WHERE connector_id = $1 AND kind = 'gmail'`, [c.id])
  if (!w?.cursor) return undefined
  const cursor = w.cursor
  return currentAccount.run(c.account || undefined, async () => {
    let found: { ids: string[]; latest: string; more?: boolean }
    let fallback = false
    try {
      const r = await sinceCursor(c, cursor)
      fallback = r === 'too much'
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
    if (fresh.length) {
      await q(`INSERT INTO google_mail (connector_id, user_id, account, message_id, thread_id, at, sender, subject, snippet, labels)
        SELECT $1, $2, $3, m.id, m.thread, m.at, m.sender, m.subject, m.snippet, string_to_array(m.labels, ' ')
        FROM unnest($4::text[], $5::timestamp[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[]) AS m(id, at, sender, subject, snippet, labels, thread)
        WHERE EXISTS (SELECT 1 FROM connectors WHERE id = $1)
        ON CONFLICT (connector_id, message_id) DO NOTHING`,
      [c.id, c.userId, c.account, fresh.map((m) => m.messageId), fresh.map((m) => m.at), fresh.map((m) => m.sender), fresh.map((m) => m.subject), fresh.map((m) => m.snippet), fresh.map((m) => m.labels.join(' ')), fresh.map((m) => m.threadId)])
    }
    const mail = [...have.values(), ...fresh].sort((a, b) => b.at.getTime() - a.at.getTime())
    let distilled = false
    if (mail.length) {
      const user = await users.byId(c.userId)
      if (user && user.status !== 'deleted') {
        const digest = ['Recent email (newest first):', ...mail.map((m) => `- ${m.at.toISOString()} | ${m.sender} | ${m.subject} | ${m.snippet ?? ''}`)].join('\n')
        const out = await distil(user, 'google', digest)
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
    if (found.more) await queueOrRun(SYNC_MAIL, c.userId, { connectorId: c.id }, { id: `gmail:${c.id}:after:${found.latest}` })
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
  const bucket = Math.floor(now / MAIL_BUCKET_MS)
  const soon = Math.floor(now / WAITS_BUCKET_MS)
  for (const c of watched) {
    // Every push in this half hour is covered by this one job, which runs once the half hour has ended.
    await queueOrRun(SYNC_MAIL, c.userId, { connectorId: c.id }, { id: `gmail:${c.id}:${bucket}`, runAt: new Date((bucket + 1) * MAIL_BUCKET_MS) })
    if (c.waiting) await queueOrRun(MAIL_WAITS_NOW, c.userId, { connectorId: c.id }, { id: `gwait:${c.id}:${soon}`, runAt: new Date((soon + 1) * WAITS_BUCKET_MS) })
  }
  json(res, 200, { ok: true })
}
