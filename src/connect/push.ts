// Google by push (#304, 2C items 2 and 3). Rather than reading every account on a timer, Impulse asks Google to say
// when something changed: a Calendar channel per account (events.watch, notifying our webhook) and a Gmail watch per
// mailbox (users.watch, publishing to a Pub/Sub topic that pushes to our webhook). Only really active people
// (db/repo.ts) get watches. Each part is off until its settings are set (config.google.push), and an account with no
// live watch is read the old way, so nothing depends on push working.
//
// - A webhook checks who sent it, stores a job, then answers; no Google call is made inside the request (except on
//   a copy that runs the new jobs in place, runnow.ts, which has no workers).
// - The watches pass (leader, every minute) renews watches a day before Google ends them, and once a day per watch
//   stops those whose person is no longer really active and queues a safety resync for the rest (bulk work).
// - Watches start from the observations job of someone really active (observe.ts), and from watchPerson.
//
// The rows are google_watches: one per account and kind, removed with the account.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { config } from '../config.ts'
import { one, q } from '../db/pool.ts'
import { BULK, reallyActive } from '../db/repo.ts'
import { jobsQueued } from '../db/wake.ts'
import { drain } from '../passes.ts'
import { queueOrRun } from '../runnow.ts'
import { googlePushDropped } from '../metrics.ts'
import { json, refuse } from '../server.ts'
import { BODY_UNITS, gapi, GMAIL, GoogleError } from './google.ts'
import { ConnectorBroken, currentAccount } from './oauth.ts'
import { bulkPaused, bulkTurn } from './quota.ts'
import { syncCalendar } from './calsync.ts'

const CAL = 'https://www.googleapis.com/calendar/v3'
const DAY = 86400_000

/** The webhooks' paths. */
export const CALENDAR_HOOK = '/api/webhooks/google/calendar'
export const GMAIL_HOOK = '/api/webhooks/google/gmail'
/** The job kinds this adds, each queued through queueOrRun (runnow.ts) and registered in connect/wire.ts. */
export const SYNC_CALENDAR = 'google_calendar_sync'
export const SYNC_MAIL = 'google_mail_sync'
export const TEND_WATCH = 'google_watch'
export const MAIL_WAITS_NOW = 'google_mail_waits'

export type Kind = 'calendar' | 'gmail'
export const calendarPushOn = () => config.google.push.calendar
export const gmailPushOn = () => !!(config.google.push.topic && config.google.push.audience && config.google.push.serviceAccount)
const pushOn = (k: Kind) => (k === 'calendar' ? calendarPushOn() : gmailPushOn())
const KINDS: Kind[] = ['calendar', 'gmail']

export interface Conn { id: string; userId: string; account: string; brokenAt: Date | null }

export async function connectorById(id: string): Promise<Conn | undefined> {
  return one<Conn>(`SELECT id, user_id AS "userId", account, broken_at AS "brokenAt" FROM connectors WHERE id = $1 AND provider = 'google'`, [id])
}
const asAccount = <T>(c: Conn, f: () => Promise<T>) => currentAccount.run(c.account || undefined, f)
const base = (b?: string) => (b ?? config.publicUrl).replace(/\/$/, '')
/** Google's end of a watch, from its answer (Unix ms, as a string or a number), or `fallback` from now. */
const endOf = (expiration: unknown, fallback: number) => (Number(expiration) > 0 ? new Date(Number(expiration)) : new Date(Date.now() + fallback))

// ---- Calendar -------------------------------------------------------------------------------------------------

/**
 * Starts (or renews) the account's Calendar channel: a new channel with a random id and secret, kept on its row, and
 * the old channel, if any, stopped once the new one is kept. A channel cannot be extended, only replaced.
 */
export async function watchCalendar(c: Conn, o: { baseUrl?: string } = {}): Promise<void> {
  const old = await one<{ channelId: string | null; resourceId: string | null }>(`SELECT channel_id AS "channelId", resource_id AS "resourceId" FROM google_watches WHERE connector_id = $1 AND kind = 'calendar'`, [c.id])
  const id = randomUUID()
  const token = randomBytes(24).toString('base64url')
  // Google's default life for a channel is 7 days; it says when this one ends.
  const r = await asAccount(c, () => gapi(c.userId, `${CAL}/calendars/primary/events/watch`, { method: 'POST', json: { id, type: 'web_hook', address: `${base(o.baseUrl)}${CALENDAR_HOOK}`, token } }))
  await q(`INSERT INTO google_watches (connector_id, kind, channel_id, resource_id, token, expires_at, daily_at) SELECT $1, 'calendar', $2, $3, $4, $5, now() WHERE EXISTS (SELECT 1 FROM connectors WHERE id = $1)
    ON CONFLICT (connector_id, kind) DO UPDATE SET channel_id = $2, resource_id = $3, token = $4, expires_at = $5`, [c.id, id, String(r.resourceId ?? ''), token, endOf(r.expiration, 7 * DAY)])
  if (old?.channelId && old.resourceId) await stopChannel(c, old.channelId, old.resourceId).catch((e) => console.warn('[push] old channel not stopped', String(e).slice(0, 160)))
}

async function stopChannel(c: Conn, id: string, resourceId: string) {
  try {
    await asAccount(c, () => gapi(c.userId, `${CAL}/channels/stop`, { method: 'POST', json: { id, resourceId } }))
  } catch (e) {
    // Already ended at Google: nothing to stop.
    if (!(e instanceof GoogleError && e.status === 404)) throw e
  }
}

// ---- Gmail ----------------------------------------------------------------------------------------------------

/**
 * Starts (or renews, which Google advises daily) the mailbox's Gmail watch on the inbox. A first watch's history id
 * becomes where the sync starts; a renewal never moves the cursor, so nothing between the two is skipped.
 */
export async function watchGmail(c: Conn): Promise<void> {
  const r = await asAccount(c, () => gapi(c.userId, `${GMAIL}/watch`, { method: 'POST', json: { topicName: config.google.push.topic, labelIds: ['INBOX'], labelFilterBehavior: 'include' } }))
  await q(`INSERT INTO google_watches (connector_id, kind, cursor, expires_at, checked_at, daily_at) SELECT $1, 'gmail', $2, $3, $4, $4 WHERE EXISTS (SELECT 1 FROM connectors WHERE id = $1)
    ON CONFLICT (connector_id, kind) DO UPDATE SET expires_at = $3, cursor = coalesce(google_watches.cursor, $2)`, [c.id, String(r.historyId ?? ''), endOf(r.expiration, 7 * DAY), new Date()])
}

/**
 * Stops the mailbox's Gmail watch. Gmail keeps one watch per mailbox for the project, so when another person has
 * connected the same mailbox and still has a live watch, it is left running for them (connectors_google_account).
 */
async function stopGmail(c: Conn) {
  const shared = await one(`SELECT 1 FROM connectors o JOIN google_watches w ON w.connector_id = o.id AND w.kind = 'gmail' AND w.expires_at > now()
    WHERE o.provider = 'google' AND o.account = $1 AND o.id <> $2 AND o.broken_at IS NULL LIMIT 1`, [c.account, c.id])
  if (!shared) await asAccount(c, () => gapi(c.userId, `${GMAIL}/stop`, { method: 'POST' }))
}

// ---- Starting, tending and stopping -------------------------------------------------------------------------

/** Whether the row holds a watch Google is still keeping for at least `ahead` more. */
const liveFor = (w: { expiresAt: Date | null; channelId?: string | null } | undefined, kind: Kind, ahead: number, now: number) =>
  !!w?.expiresAt && w.expiresAt.getTime() > now + ahead && (kind === 'gmail' || !!w.channelId)

/**
 * Stops one watch at Google, when the account still lets Impulse in, and removes its row (and so its cursor). A
 * Google that cannot be told (the account broken or gone, an outage) ends the watch itself within 7 days, and what
 * it sends meanwhile is acknowledged and dropped.
 */
export async function stopWatch(c: Conn, kind: Kind): Promise<void> {
  const w = await one<{ channelId: string | null; resourceId: string | null; expiresAt: Date | null }>(`SELECT channel_id AS "channelId", resource_id AS "resourceId", expires_at AS "expiresAt" FROM google_watches WHERE connector_id = $1 AND kind = $2`, [c.id, kind])
  if (!w) return
  if (!c.brokenAt && w.expiresAt && w.expiresAt.getTime() > Date.now()) {
    try {
      if (kind === 'calendar' && w.channelId && w.resourceId) await stopChannel(c, w.channelId, w.resourceId)
      if (kind === 'gmail') await stopGmail(c)
    } catch (e) {
      if (!(e instanceof ConnectorBroken)) console.warn(`[push] ${kind} watch not stopped at Google:`, String(e).slice(0, 160))
    }
  }
  await q(`DELETE FROM google_watches WHERE connector_id = $1 AND kind = $2`, [c.id, kind])
}

export interface WatchOutcome { account: string; kind: Kind; status: 'started' | 'live' | 'off' | 'failed'; error?: string }

/**
 * Starts whatever watch each working Google account of the person lacks (one ending within a day counts as lacking),
 * for each kind of push that is on. A new Calendar watch is followed at once by a full read of the window, so the
 * copy is ready before anything reads it. Each account and kind fails alone.
 */
export async function ensureWatches(userId: string, o: { baseUrl?: string; now?: Date } = {}): Promise<WatchOutcome[]> {
  const kinds = KINDS.filter(pushOn)
  if (!kinds.length) return []
  const now = (o.now ?? new Date()).getTime()
  const conns = await q<Conn>(`SELECT id, user_id AS "userId", account, broken_at AS "brokenAt" FROM connectors WHERE user_id = $1 AND provider = 'google' AND broken_at IS NULL ORDER BY created_at`, [userId])
  const out: WatchOutcome[] = []
  for (const c of conns) {
    const rows = await q<{ kind: Kind; expiresAt: Date | null; channelId: string | null; cursor: string | null }>(`SELECT kind, expires_at AS "expiresAt", channel_id AS "channelId", cursor FROM google_watches WHERE connector_id = $1`, [c.id])
    for (const kind of kinds) {
      const w = rows.find((r) => r.kind === kind)
      if (liveFor(w, kind, DAY, now)) {
        out.push({ account: c.account, kind, status: 'live' })
        continue
      }
      try {
        if (kind === 'calendar') {
          await watchCalendar(c, o)
          await syncCalendar(c.id, { full: true })
        } else await watchGmail(c)
        out.push({ account: c.account, kind, status: 'started' })
      } catch (e) {
        console.warn(`[push] ${kind} watch not started:`, String(e).slice(0, 160))
        out.push({ account: c.account, kind, status: 'failed', error: String(e instanceof Error ? e.message : e).slice(0, 200) })
      }
    }
  }
  return out
}

/**
 * One watch's turn (the google_watch job): stopped when its person is no longer really active, its account broken
 * or its kind of push turned off; otherwise renewed when it ends within a day. The daily turn (`daily`) is bulk work
 * and also resyncs: the whole calendar window again, or the mail since the cursor, with the Gmail watch renewed daily
 * as Google advises.
 */
export async function tendWatch(connectorId: string, kind: Kind, o: { daily?: boolean; now?: Date } = {}): Promise<'stopped' | 'renewed' | 'kept' | 'gone'> {
  const c = await connectorById(connectorId)
  if (!c) return 'gone'
  if (c.brokenAt || !pushOn(kind) || !(await reallyActive(c.userId, o.now))) {
    await stopWatch(c, kind)
    return 'stopped'
  }
  const now = (o.now ?? new Date()).getTime()
  if (o.daily) await bulkTurn(kind === 'gmail' ? 'gmail' : 'calendar', kind === 'gmail' ? 110 + BODY_UNITS : 3, [{ userId: c.userId, account: c.account }])
  const w = await one<{ expiresAt: Date | null; channelId: string | null; cursor: string | null }>(`SELECT expires_at AS "expiresAt", channel_id AS "channelId", cursor FROM google_watches WHERE connector_id = $1 AND kind = $2`, [c.id, kind])
  let renewed = false
  if (kind === 'calendar') {
    if (!liveFor(w, kind, DAY, now)) {
      await watchCalendar(c)
      renewed = true
    }
    if (o.daily || renewed && !w?.cursor) await syncCalendar(c.id, { full: true })
  } else {
    if (o.daily || !liveFor(w, kind, DAY, now)) {
      await watchGmail(c)
      renewed = true
    }
    if (o.daily) {
      const { syncMail } = await import('./mailsync.ts')
      await syncMail(c.id)
      await q(`UPDATE google_watches SET checked_at = now() WHERE connector_id = $1 AND kind = 'gmail'`, [c.id])
    }
  }
  // The daily turn worked: the next is a day on. (The pass marked it to come back in an hour, in case it did not.)
  if (o.daily) await q(`UPDATE google_watches SET daily_at = now() WHERE connector_id = $1 AND kind = $2`, [c.id, kind])
  return renewed ? 'renewed' : 'kept'
}

/** Stops every watch of a person (or of one of their accounts). Returns how many. */
export async function unwatchPerson(userId: string, account?: string): Promise<number> {
  const rows = await q<Conn & { kind: Kind }>(`SELECT c.id, c.user_id AS "userId", c.account, c.broken_at AS "brokenAt", w.kind FROM connectors c JOIN google_watches w ON w.connector_id = c.id
    WHERE c.user_id = $1 AND c.provider = 'google' AND ($2::text IS NULL OR c.account = $2)`, [userId, account?.toLowerCase() ?? null])
  for (const r of rows) await stopWatch(r, r.kind)
  return rows.length
}

/**
 * Stops a person's watches (or one account's) before their accounts are removed: disconnecting, deleting imported
 * data, erasing the account. At most `ms`, and never failing: Google ends a watch it is not told about within 7 days,
 * and what it sends meanwhile is acknowledged and dropped. Nothing is asked of Google when the person has no watch.
 */
export async function stopWatchesFirst(userId: string, account?: string, ms = 5_000): Promise<void> {
  const stop = unwatchPerson(userId, account).catch((e) => console.warn('[push] watches not stopped first', String(e).slice(0, 160)))
  let timer: NodeJS.Timeout | undefined
  await Promise.race([stop, new Promise<void>((r) => (timer = setTimeout(r, ms)))])
  clearTimeout(timer)
}

/**
 * Starts both watches for one person now, pointing at `baseUrl` (a preview's public address, say), whether or not
 * they are really active. For trying push end to end; the watches pass tends them from then on like any other.
 */
export const watchPerson = (userId: string, o: { baseUrl?: string } = {}) => ensureWatches(userId, o)

// ---- The watches pass ------------------------------------------------------------------------------------------

export const WATCHES_PASS_MS = 60_000
export const WATCHES_BATCH = 1_000

/**
 * Watches Google ends within a day, a batch at a time from google_watches_expires, each queued a turn to renew it
 * (or stop it), and marked tried (renew_tried_at) in the same statement. The turn's id names the watch, its end and
 * the hour, so a watch is queued once an hour at most; a watch already past its end is marked dead in the same
 * statement, which takes it out of the index range.
 */
async function claimRenewals(now: Date, limit: number): Promise<{ taken: number; queued: number }> {
  // Each watch taken is marked tried (renew_tried_at) in the same statement, and not taken again for an hour, so a
  // renewal that keeps failing never holds the front of google_watches_expires: the pass moves on to the watches
  // behind it, and the hour in the job's id lets a later pass queue the failed one again.
  const [r] = await q<{ taken: number; queued: number }>(`WITH due AS (
      SELECT connector_id, kind, expires_at FROM google_watches WHERE expires_at < $1::timestamp + interval '1 day'
        AND (expires_at <= $1 OR coalesce(renew_tried_at, '-infinity'::timestamp) <= $1::timestamp - interval '1 hour')
      ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED),
    marked AS (UPDATE google_watches w SET renew_tried_at = $1,
        expires_at = CASE WHEN due.expires_at <= $1 THEN NULL ELSE w.expires_at END,
        channel_id = CASE WHEN due.expires_at <= $1 THEN NULL ELSE w.channel_id END,
        resource_id = CASE WHEN due.expires_at <= $1 THEN NULL ELSE w.resource_id END,
        token = CASE WHEN due.expires_at <= $1 THEN NULL ELSE w.token END
      FROM due WHERE w.connector_id = due.connector_id AND w.kind = due.kind RETURNING 1),
    queued AS (INSERT INTO jobs (id, kind, user_id, payload, priority)
      SELECT 'gwatch:' || due.connector_id || ':' || due.kind || ':' || floor(extract(epoch FROM due.expires_at))::bigint || ':' || floor(extract(epoch FROM $1::timestamp) / 3600)::bigint, $3, c.user_id,
        jsonb_build_object('connectorId', due.connector_id, 'kind', due.kind), $4
      FROM due JOIN connectors c ON c.id = due.connector_id WHERE due.expires_at > $1
      ORDER BY 1 ON CONFLICT (id) DO NOTHING RETURNING 1)
    SELECT (SELECT count(*) FROM due)::int AS taken, (SELECT count(*) FROM queued)::int AS queued`, [now, limit, TEND_WATCH, BULK])
  if (r?.queued) jobsQueued()
  return r ?? { taken: 0, queued: 0 }
}

/**
 * Watches whose daily turn has come, longest ago first (google_watches_daily), each moved on in the same statement
 * to an hour from now by its own marker, daily_at: the turn's success marks it a day on (tendWatch), and a turn that
 * failed is taken again an hour later. It never touches checked_at, which only a full read that worked writes, so a
 * copy whose reads keep failing stops being trusted (calsync.ts). The job's id names the watch and the hour.
 */
async function claimDaily(now: Date, limit: number): Promise<{ taken: number; queued: number }> {
  const [r] = await q<{ taken: number; queued: number }>(`WITH due AS (
      SELECT connector_id, kind FROM google_watches WHERE coalesce(daily_at, '-infinity'::timestamp) < $1::timestamp - interval '1 day'
      ORDER BY coalesce(daily_at, '-infinity'::timestamp) LIMIT $2 FOR UPDATE SKIP LOCKED),
    taken AS (UPDATE google_watches w SET daily_at = $1::timestamp - interval '23 hours' FROM due
      WHERE w.connector_id = due.connector_id AND w.kind = due.kind RETURNING w.connector_id, w.kind),
    queued AS (INSERT INTO jobs (id, kind, user_id, payload, priority)
      SELECT 'gdaily:' || t.connector_id || ':' || t.kind || ':' || floor(extract(epoch FROM $1::timestamp) / 3600)::bigint, $3, c.user_id,
        jsonb_build_object('connectorId', t.connector_id, 'kind', t.kind, 'daily', true), $4
      FROM taken t JOIN connectors c ON c.id = t.connector_id
      ORDER BY 1 ON CONFLICT (id) DO NOTHING RETURNING 1)
    SELECT (SELECT count(*) FROM taken)::int AS taken, (SELECT count(*) FROM queued)::int AS queued`, [now, limit, TEND_WATCH, BULK])
  if (r?.queued) jobsQueued()
  return r ?? { taken: 0, queued: 0 }
}

/** The watches pass: renewals, then (unless Google asked bulk work to pause) the daily turns. */
export async function queueWatchWork(now = new Date(), batch = WATCHES_BATCH): Promise<{ renewals: number; daily: number }> {
  const renewals = (await drain('google-watch-renewals', (limit) => claimRenewals(now, limit), batch, 0)).queued
  const daily = (await bulkPaused()) ? 0 : (await drain('google-watch-daily', (limit) => claimDaily(now, limit), batch, 0)).queued
  return { renewals, daily }
}

// ---- The Calendar webhook -------------------------------------------------------------------------------------

/**
 * Each account's stretches start at a moment of its own, fixed by its id, so the same account always lands on the
 * same moment and many accounts never come due together (every pushed mailbox due on the hour and the half hour,
 * each sync waiting on a model, would hold up the queue in one wave). `n` names the stretch `now` falls in, and `end`
 * is when it ends: a job queued under `n` to run at `end` covers every push in it.
 */
export function bucketFor(id: string, now: number, ms: number): { n: number; end: Date } {
  const phase = createHash('sha256').update(id).digest().readUInt32BE(0) % ms
  const n = Math.floor((now - phase) / ms)
  return { n, end: new Date((n + 1) * ms + phase) }
}

/** Notifications within this long of each other are one sync, run when the stretch ends. */
export const CALENDAR_BUCKET_MS = 30_000

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name]
  return (Array.isArray(v) ? v[0] : v) ?? ''
}
/** Two secrets compared in constant time. Lengths are compared in bytes, as timingSafeEqual throws on buffers of different length. */
export const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/**
 * A Calendar notification: no body, only headers naming the channel and carrying the secret it was made with. The
 * channel is looked up by id (google_watches_channel) and the secret compared; a known channel with a wrong or missing
 * secret is refused. A channel no longer kept (one replaced at renewal, or an account removed before Google could be
 * told) is acknowledged and dropped: refusing what Google really sent would count Google's own address as forging.
 * The first message of a channel ("sync") says only that it started. Otherwise one sync job is queued per account
 * per stretch of CALENDAR_BUCKET_MS, to run when the stretch ends, so a burst of changes is read once.
 */
export async function calendarHook(req: IncomingMessage, res: ServerResponse, now = Date.now()): Promise<void> {
  const channel = header(req, 'x-goog-channel-id')
  const token = header(req, 'x-goog-channel-token')
  if (!channel || !token) return refuse(req, res)
  const w = await one<{ connectorId: string; userId: string; token: string | null }>(`SELECT w.connector_id AS "connectorId", c.user_id AS "userId", w.token FROM google_watches w JOIN connectors c ON c.id = w.connector_id WHERE w.channel_id = $1 AND w.kind = 'calendar'`, [channel])
  if (!w) {
    googlePushDropped.inc({ kind: 'calendar', why: 'unknown channel' })
    return json(res, 200, { ok: true })
  }
  if (!w.token || !sameSecret(w.token, token)) return refuse(req, res)
  if (header(req, 'x-goog-resource-state') === 'sync') return json(res, 200, { ok: true })
  const b = bucketFor(w.connectorId, now, CALENDAR_BUCKET_MS)
  await queueOrRun(SYNC_CALENDAR, w.userId, { connectorId: w.connectorId }, { id: `gcal:${w.connectorId}:${b.n}`, runAt: b.end, priority: BULK })
  json(res, 200, { ok: true })
}

/** Reads one account's calendar into its copy now, in this process (scripts and the preview). */
export const syncCalendarNow = (connectorId: string, o: { full?: boolean } = {}) => syncCalendar(connectorId, o)
