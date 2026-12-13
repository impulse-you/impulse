// A small copy of each pushed Google calendar (#304, 2C item 2): google_events holds a connected account's events from
// 14 days back to 30 ahead, kept current by Calendar push (push.ts). Google says when something changed; the
// google_calendar_sync job then asks only for what changed since its sync token, and a full read of the window is
// done when there is no token, when Google says the token is too old (410), and once a day as a safety resync.
//
// What reads the calendar on its own (the evening check, the offers planned ahead, the digest of the observations
// pass) reads this copy while the account's watch is live and was synced fully within the last day, and Google
// otherwise, exactly as before. The agent's calendar_events tool always reads Google.
import { orm, q, tx } from '../db/pool.ts'
import type { Querier } from '../db/repo.ts'
import * as t from '../db/schema.ts'
import { and, eq } from 'drizzle-orm'
import { gapi, GoogleError } from './google.ts'
import { currentAccount } from './oauth.ts'

const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const DAY = 86400_000
/** The window the copy holds, around now. */
export const BEHIND_MS = 14 * DAY
export const AHEAD_MS = 30 * DAY
/** How long after its last full sync a copy is still trusted: the daily safety resync, with an hour or two to spare. */
export const FRESH_MS = 26 * 3600_000
/** The most events one page brings (Google's largest page). */
const PAGE = 2500
/** The most pages one sync reads: 25,000 events in the window or changed since the last sync. */
const PAGES = 10

type Json = Record<string, any>
interface Connector { id: string; userId: string; account: string; brokenAt: Date | null }

async function connectorOf(connectorId: string): Promise<Connector | undefined> {
  const [c] = await orm().select({ id: t.connectors.id, userId: t.connectors.userId, account: t.connectors.account, brokenAt: t.connectors.brokenAt })
    .from(t.connectors).where(and(eq(t.connectors.id, connectorId), eq(t.connectors.provider, 'google')))
  return c
}

/** An event as Google gives it, as a row of the copy, or undefined for one cancelled or with no time. */
function rowOf(c: Connector, e: Json): typeof t.googleEvents.$inferInsert | undefined {
  if (e.status === 'cancelled' || !e.id) return undefined
  const allDay = !e.start?.dateTime && !!e.start?.date
  // An all-day event holds its dates as midnight UTC (schema.ts); its end date is the day after its last.
  const at = (x: Json | undefined) => (x?.dateTime ? new Date(x.dateTime) : x?.date ? new Date(`${x.date}T00:00:00Z`) : undefined)
  const starts = at(e.start)
  const ends = at(e.end) ?? starts
  if (!starts || !ends || Number.isNaN(starts.getTime()) || Number.isNaN(ends.getTime())) return undefined
  return {
    connectorId: c.id, userId: c.userId, account: c.account, eventId: String(e.id), starts, ends, allDay,
    title: String(e.summary ?? ''), location: e.location ? String(e.location) : null, status: String(e.status ?? 'confirmed'),
    updated: e.updated ? new Date(e.updated) : new Date(),
  }
}

const inWindow = (r: { starts: Date; ends: Date }, now: number) => r.ends.getTime() > now - BEHIND_MS && r.starts.getTime() < now + AHEAD_MS

/** Every page of a list, and the sync token on its last page (undefined when Google gave none). */
async function pages(userId: string, url: string): Promise<{ items: Json[]; token?: string }> {
  const items: Json[] = []
  let page: string | undefined
  for (let n = 0; n < PAGES; n++) {
    const d = await gapi(userId, `${url}${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`)
    items.push(...((d.items ?? []) as Json[]))
    page = d.nextPageToken ? String(d.nextPageToken) : undefined
    if (!page) return { items, ...(d.nextSyncToken ? { token: String(d.nextSyncToken) } : {}) }
  }
  // More changed than a sync reads: what was read is kept, and the next sync starts afresh with a full read.
  return { items }
}

/** Stores where the sync reached, on the account's calendar watch row, made if it has none (a cursor with no watch). */
async function keepCursor(db: Querier, c: Connector, cursor: string | null, full: boolean, now: Date) {
  await db.query(`INSERT INTO google_watches (connector_id, kind, cursor, checked_at) SELECT $1, 'calendar', $2, CASE WHEN $3 THEN $4::timestamp END
      WHERE EXISTS (SELECT 1 FROM connectors WHERE id = $1)
    ON CONFLICT (connector_id, kind) DO UPDATE SET cursor = $2, checked_at = CASE WHEN $3 THEN $4::timestamp ELSE google_watches.checked_at END`, [c.id, cursor, full, now])
}

export interface SyncOutcome { full: boolean; changed: number }

/**
 * Brings one account's copy up to date: what changed since its sync token, or the whole window when it has none,
 * when Google says the token is too old (410) or when `full` is asked (the daily safety resync). A full sync replaces
 * the copy in one transaction. Safe to run twice: rows are keyed by event, and the token is stored after them.
 */
export async function syncCalendar(connectorId: string, o: { full?: boolean; now?: Date } = {}): Promise<SyncOutcome | undefined> {
  const c = await connectorOf(connectorId)
  if (!c || c.brokenAt) return undefined
  const now = o.now ?? new Date()
  const [w] = await q<{ cursor: string | null }>(`SELECT cursor FROM google_watches WHERE connector_id = $1 AND kind = 'calendar'`, [c.id])
  return currentAccount.run(c.account || undefined, async () => {
    if (!o.full && w?.cursor) {
      try {
        // Only these may go with a sync token; the rest must match the full read's (singleEvents).
        const { items, token } = await pages(c.userId, `${CAL}?syncToken=${encodeURIComponent(w.cursor)}&singleEvents=true&maxResults=${PAGE}`)
        // Events a doc of theirs was made for, as they stood before this change (pages_user_id_source_ref): one read,
        // and none at all when no changed event has a doc.
        const before = await docEventsBefore(c, items.map((e) => String(e.id ?? '')).filter(Boolean))
        await tx(async (db) => {
          for (const e of items) {
            const r = rowOf(c, e)
            // Cancelled, or moved out of the window: not in the copy.
            if (!r || !inWindow(r, now.getTime())) await db.query(`DELETE FROM google_events WHERE connector_id = $1 AND event_id = $2`, [c.id, String(e.id)])
            else await db.query(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, all_day, title, location, status, updated)
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
              ON CONFLICT (connector_id, event_id) DO UPDATE SET starts = $5, ends = $6, all_day = $7, title = $8, location = $9, status = $10, updated = $11`,
            [r.connectorId, r.userId, r.account, r.eventId, r.starts, r.ends, r.allDay, r.title, r.location, r.status, r.updated])
          }
          await keepCursor(db, c, token ?? null, false, now)
        })
        if (before.size) await raiseChanges(c, items, before, now)
        return { full: false, changed: items.length }
      } catch (e) {
        // The token is too old: Google says to clear the copy and read it all again.
        if (!(e instanceof GoogleError && e.status === 410)) throw e
      }
    }
    // No orderBy: it may not go with the sync token this read gives.
    const { items, token } = await pages(c.userId, `${CAL}?singleEvents=true&maxResults=${PAGE}&timeMin=${new Date(now.getTime() - BEHIND_MS).toISOString()}&timeMax=${new Date(now.getTime() + AHEAD_MS).toISOString()}`)
    const rows = items.map((e) => rowOf(c, e)).filter((r): r is NonNullable<typeof r> => !!r && inWindow(r, now.getTime()))
    await tx(async (db) => {
      await db.query(`DELETE FROM google_events WHERE connector_id = $1`, [c.id])
      for (let i = 0; i < rows.length; i += 500) {
        const part = rows.slice(i, i + 500)
        await db.query(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, all_day, title, location, status, updated)
          SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::timestamp[], $6::timestamp[], $7::boolean[], $8::text[], $9::text[], $10::text[], $11::timestamp[])
          ON CONFLICT (connector_id, event_id) DO NOTHING`,
        [part.map((r) => r.connectorId), part.map((r) => r.userId), part.map((r) => r.account), part.map((r) => r.eventId), part.map((r) => r.starts), part.map((r) => r.ends), part.map((r) => r.allDay), part.map((r) => r.title), part.map((r) => r.location), part.map((r) => r.status), part.map((r) => r.updated)])
      }
      await keepCursor(db, c, token ?? null, true, now)
    })
    return { full: true, changed: rows.length }
  })
}

// ---- When something a doc rests on changes ---------------------------------------------------------------------

/** The events among `ids` that a doc of this person's was made for, with their start as the copy holds it now. */
async function docEventsBefore(c: Connector, ids: string[]): Promise<Map<string, { starts: Date; title: string; docId: string; docTitle: string }>> {
  if (!ids.length) return new Map()
  const rows = await q<{ event_id: string; starts: Date; title: string; doc_id: string; doc_title: string }>(
    `SELECT e.event_id, e.starts, e.title, p.id AS doc_id, p.title AS doc_title FROM pages p
     JOIN google_events e ON e.connector_id = $2 AND e.event_id = p.source_ref
     WHERE p.user_id = $1 AND p.kind = 'doc' AND p.source_ref = ANY($3) AND p.opened_at IS NOT NULL`, [c.userId, c.id, ids])
  return new Map(rows.map((r) => [r.event_id, { starts: r.starts, title: r.title, docId: r.doc_id, docTitle: r.doc_title }]))
}

/**
 * An event a doc was made for moved or was cancelled (R9.24): Instinct's "Your Prateek chat moved to tomorrow at
 * 4:30 PM ... this morning's prep doc still fits tomorrow's chat". Impulse is woken once for each, to bring the doc up
 * to date and say so; in the person's night it waits for their 08:00. Only while it is still ahead, only at a pace
 * that has prep docs, and only for a doc they opened: a message about a doc they never read is noise.
 */
async function raiseChanges(c: Connector, items: Json[], before: Map<string, { starts: Date; title: string; docId: string; docTitle: string }>, now: Date) {
  const { users, events } = await import('../db/repo.ts')
  const { mayRaise, prefsOf } = await import('../agent/pace.ts')
  const { quietAt } = await import('../agent/policy.ts')
  const { nextRun } = await import('../schedule/cron.ts')
  const u = await users.byId(c.userId)
  if (!u || !mayRaise('prep', prefsOf(u))) return
  for (const e of items) {
    const was = before.get(String(e.id ?? ''))
    if (!was || was.starts.getTime() < now.getTime() - 3600_000) continue
    const r = rowOf(c, e)
    if (r && r.starts && r.starts.getTime() === was.starts.getTime()) continue
    const at = quietAt(now, u.timeZone) ? nextRun('0 8 * * *', u.timeZone, now) : undefined
    await events.add(u.id, 'initiative', { kind: 'changed', eventId: String(e.id), title: r?.title || was.title, was: was.starts.toISOString(), ...(r?.starts ? { now: r.starts.toISOString() } : { cancelled: true }), docId: was.docId, docTitle: was.docTitle }, at ? { at, hold: true } : {})
  }
}

// ---- Reading the calendar -----------------------------------------------------------------------------------

/** An event as the background readers print it. `start` is Google's: a date-time with its offset, or a date. */
/** One event as the readers see it. `id` is Google's event id, so a doc made for it can name it (pages.sourceRef). */
export interface CalEvent { id?: string; start: string; title: string; location?: string; attendees?: number; repeats?: boolean }

/** A moment as a date-time in a zone, with that zone's offset ("2026-12-07T09:30:00+05:30"). */
export function isoIn(d: Date, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((p) => [p.type, p.value]))
  const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second))
  const off = Math.round((local - Math.floor(d.getTime() / 1000) * 1000) / 60_000)
  const sign = off < 0 ? '-' : '+'
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')
  const mm = String(Math.abs(off) % 60).padStart(2, '0')
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${sign}${hh}:${mm}`
}

/** One instance of a repeating event: Google's id for it is the series' id, "_", and when it starts. */
const REPEATING = /_\d{8}(T\d{6}Z?)?$/

/**
 * The account's connector when its copy can be trusted: a live watch with a sync token, fully synced within FRESH_MS.
 * Served by connectors_user_provider_account_key and google_watches_pkey.
 */
async function trustedCopy(userId: string, account: string | undefined, now: Date): Promise<string | undefined> {
  const [r] = await q<{ id: string }>(`SELECT c.id FROM connectors c JOIN google_watches w ON w.connector_id = c.id AND w.kind = 'calendar'
    WHERE c.user_id = $1 AND c.provider = 'google' AND c.broken_at IS NULL AND ($2::text IS NULL OR c.account = $2)
      AND w.channel_id IS NOT NULL AND w.expires_at > $3 AND w.cursor IS NOT NULL AND w.checked_at > $3::timestamp - $4 * interval '1 millisecond'
    ORDER BY c.created_at LIMIT 1`, [userId, account ?? null, now, FRESH_MS])
  if (!r) return undefined
  // With no account named, the main one is read (the first connected), as Google is: only its copy will do.
  if (!account) {
    const [main] = await q<{ id: string }>(`SELECT id FROM connectors WHERE user_id = $1 AND provider = 'google' ORDER BY created_at LIMIT 1`, [userId])
    if (main?.id !== r.id) return undefined
  }
  return r.id
}

/**
 * The events of one Google account between two moments, soonest first, at most `max`: the account named, or the one
 * the call is acting on (currentAccount), or the main one. From the copy when it can be trusted, otherwise from Google
 * exactly as the readers did before. Times from the copy are given in `timeZone`.
 */
export async function upcomingEvents(userId: string, from: Date, to: Date, o: { max: number; account?: string; timeZone?: string; now?: Date; copyOnly?: boolean }): Promise<CalEvent[]> {
  const account = (o.account ?? currentAccount.getStore())?.toLowerCase()
  const copy = await trustedCopy(userId, account, o.now ?? new Date())
  // A read made on every wake or check asks Google nothing: with no live copy it finds nothing (AGENTS: Google is
  // read by push, and the copy is live for everyone really active).
  if (!copy && o.copyOnly) return []
  if (copy) {
    // An all-day event holds its dates as midnight UTC (schema.ts), and lasts from the start of its first day to the
    // start of the day after its last in the person's own zone, as Google reads it in the calendar's: compared as
    // moments at UTC midnight, Los Angeles would lose today's all-day event at 16:00 and Sydney one two days ahead.
    // Served by google_events_user_starts (the day either side covers every zone).
    const rows = await q<{ eventId: string; starts: Date; allDay: boolean; title: string; location: string | null }>(`SELECT e.event_id AS "eventId", e.starts, e.all_day AS "allDay", e.title, e.location
      FROM google_events e JOIN users u ON u.id = e.user_id
      WHERE e.user_id = $1 AND e.connector_id = $2 AND e.starts < $4::timestamp + interval '1 day' AND e.ends > $3::timestamp - interval '1 day'
        AND CASE WHEN e.all_day THEN (e.starts AT TIME ZONE u.time_zone) < ($4::timestamp AT TIME ZONE 'UTC') AND (e.ends AT TIME ZONE u.time_zone) > ($3::timestamp AT TIME ZONE 'UTC')
          ELSE e.starts < $4 AND e.ends > $3 END
      ORDER BY e.starts, e.event_id LIMIT $5`, [userId, copy, from, to, o.max])
    return rows.map((r) => ({
      id: r.eventId,
      start: r.allDay ? r.starts.toISOString().slice(0, 10) : isoIn(r.starts, o.timeZone ?? 'UTC'),
      title: r.title,
      ...(r.location ? { location: r.location } : {}),
      ...(REPEATING.test(r.eventId) ? { repeats: true } : {}),
    }))
  }
  const read = () => gapi(userId, `${CAL}?singleEvents=true&orderBy=startTime&maxResults=${o.max}&timeMin=${from.toISOString()}&timeMax=${to.toISOString()}`)
  const d = o.account ? await currentAccount.run(o.account, read) : await read()
  return ((d.items ?? []) as Json[]).map((e) => ({
    ...(e.id ? { id: String(e.id) } : {}),
    start: String(e.start?.dateTime ?? e.start?.date),
    title: String(e.summary ?? ''),
    ...(e.location ? { location: String(e.location) } : {}),
    ...(e.attendees?.length ? { attendees: Number(e.attendees.length) } : {}),
    ...(e.recurringEventId ? { repeats: true } : {}),
  }))
}
