// Google's quotas, guarded (#304, 2C item 5). Google limits each project per minute (Gmail in "quota units", each call
// costing so many; Calendar in requests), and a person's own request must never wait behind Impulse's own catching
// up. So:
// - every Gmail and Calendar call is counted, in memory on each copy, and written once a minute into `limits` rows,
//   one per API per minute (and per day for Calendar), never one write per call. The capacity gauges read them.
// - bulk work (version reruns of the first read, safety resyncs, the daily fallback reads) asks a shared per-minute
//   budget first, a share of the project's limit, and is put back when over it. Live work (a person's own turn, a
//   task, awaited mail, a push sync) never asks.
// - any "slow down" from Google opens a 15-minute pause of bulk work, held in `limits` so every copy sees it.
//
// The quota figures are settings (docs/setup.md). Their defaults are the per-project figures Google's quota pages
// gave on 2026-12-06, which a project keeps unless it asked for others (its Quotas page in the Cloud console says).
import { allow, reopensAt, used } from '../safety/limits.ts'

export type Api = 'gmail' | 'calendar'

/** Google saying "slow down" (too many requests, or a per-minute limit used up), as opposed to a real refusal. */
export const slowDown = (status: number, message: string) => status === 429 || (status === 403 && /quota|rate ?limit|too many/i.test(message))

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** The project's Google limits, from the environment. The per-minute defaults are what Google publishes for every project (docs/setup.md). */
export const googleLimits = () => ({
  /** Gmail quota units per minute for the project (Google's published default: 1,200,000). */
  gmailUnitsPerMinute: num('IMPULSE_GOOGLE_GMAIL_UNITS_PER_MINUTE', 1_200_000),
  /** Calendar requests per minute for the project (Google's published default: 10,000). */
  calendarPerMinute: num('IMPULSE_GOOGLE_CALENDAR_PER_MINUTE', 10_000),
  /** Calendar requests per day for the project (Google's page gives none: 1,000,000 is not checked, the console's "Queries per day" says). */
  calendarPerDay: num('IMPULSE_GOOGLE_CALENDAR_PER_DAY', 1_000_000),
  /** The share of each per-minute limit bulk work may use, together, across every copy. */
  bulkShare: Math.min(1, num('IMPULSE_GOOGLE_BULK_SHARE', 0.3)),
})

/**
 * What a Gmail call costs in quota units. The figures Google's quota page gave on 2026-12-06 for the calls Impulse
 * makes most: messages.get 20 (60 for the full or raw message), messages.list 5, history.list 2, watch 100,
 * stop 50, threads.get 40 (120 full). Sending is 100. Anything else is counted as 5.
 */
export function gmailUnits(method: string, path: string, search: URLSearchParams): number {
  const full = /^(full|raw)$/.test(search.get('format') ?? 'full')
  const p = path.replace(/^\/gmail\/v1\/users\/[^/]+/, '')
  if (p === '/watch') return 100
  if (p === '/stop') return 50
  if (p === '/history') return 2
  if (method === 'GET' && p === '/messages') return 5
  if (method === 'GET' && /^\/messages\/[^/]+$/.test(p)) return full ? 60 : 20
  if (method === 'GET' && /^\/threads\/[^/]+$/.test(p)) return full ? 120 : 40
  if (/\/send$/.test(p)) return 100
  if (p === '/messages/batchModify') return 50
  return 5
}

/** Calls counted on this copy since its last flush, by API, in that API's unit. */
const counted: Record<Api, number> = { gmail: 0, calendar: 0 }

/** Counts one call to Google (gapi does, for every call). Other Google APIs are not counted. */
export function countCall(url: string, method = 'GET') {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return
  }
  if (u.hostname === 'gmail.googleapis.com') counted.gmail += gmailUnits(method.toUpperCase(), u.pathname, u.searchParams)
  else if (u.hostname === 'www.googleapis.com' && u.pathname.startsWith('/calendar/')) counted.calendar += 1
}

const minuteOf = (t: number) => Math.floor(t / 60_000)
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10)
/** The `limits` row holding the calls of one API in one minute (or, for Calendar, one UTC day). */
export const callsKey = (api: Api, per: 'minute' | 'day', t: number) => `google:calls:${api}:${per === 'minute' ? `m${minuteOf(t)}` : `d${dayOf(t)}`}`
const NO_CEILING = Number.MAX_SAFE_INTEGER

/**
 * Writes what this copy counted into the shared rows: one statement per API with calls, about once a minute
 * (a copy tick, see connect/wire.ts). The minute's row is kept for two minutes and the day's for two days.
 */
export async function flushCalls(now = Date.now()): Promise<void> {
  const take = { ...counted }
  counted.gmail = 0
  counted.calendar = 0
  try {
    if (take.gmail) await allow(callsKey('gmail', 'minute', now), NO_CEILING, 120_000, take.gmail)
    if (take.calendar) {
      await allow(callsKey('calendar', 'minute', now), NO_CEILING, 120_000, take.calendar)
      await allow(callsKey('calendar', 'day', now), NO_CEILING, 2 * 86400_000, take.calendar)
    }
  } catch (err) {
    // Not written: counted again with the next flush rather than lost.
    counted.gmail += take.gmail
    counted.calendar += take.calendar
    throw err
  }
}

/** What every copy counted for an API in the last whole minute, or so far today. */
export const callsIn = (api: Api, per: 'minute' | 'day', now = Date.now()) => used(callsKey(api, per, per === 'minute' ? now - 60_000 : now))

// ---- Bulk work ----------------------------------------------------------------------------------------------

/** The `limits` row that holds the pause of bulk work after Google said slow down. */
export const PAUSE_KEY = 'google:bulk:pause'
export const PAUSE_MS = 15 * 60_000
let pauseOpened = 0

/**
 * Google said slow down: bulk work pauses for 15 minutes on every copy. A pause already open is not lengthened. Each
 * copy writes at most once a minute, however many answers say so.
 */
export async function openPause(now = Date.now()): Promise<void> {
  if (now - pauseOpened < 60_000) return
  pauseOpened = now
  await allow(PAUSE_KEY, NO_CEILING, PAUSE_MS)
}

/** When the pause of bulk work ends, or undefined when none is open. */
export const pausedUntil = () => reopensAt(PAUSE_KEY)

/** Bulk work told to wait: worker.ts busyFor puts its job back for `waitMs` without counting a try. */
export class BulkWait extends Error {
  readonly waitMs: number
  constructor(why: string, waitMs: number) {
    super(`Google bulk work waits: ${why}`)
    this.waitMs = Math.max(5_000, Math.round(waitMs))
  }
}

const jitter = (ms: number) => ms * (1 + Math.random() * 0.5)

/**
 * Bulk work asks before it calls Google: `amount` of an API's unit (none for work on other APIs, which only
 * respects the pause). Throws BulkWait while bulk work is paused or this minute's bulk budget is spent.
 */
export async function bulkTurn(api: Api | null, amount = 1, now = Date.now()): Promise<void> {
  const until = await pausedUntil()
  if (until) throw new BulkWait('Google asked to slow down', jitter(until.getTime() - now))
  if (!api) return
  const l = googleLimits()
  const budget = Math.floor((api === 'gmail' ? l.gmailUnitsPerMinute : l.calendarPerMinute) * l.bulkShare)
  const key = `google:bulk:${api}`
  if (await allow(key, budget, 60_000, amount)) return
  const reopens = await reopensAt(key)
  throw new BulkWait(`this minute's ${api} budget is spent`, jitter(reopens ? reopens.getTime() - now : 60_000))
}

/** Whether bulk work is paused now: the bulk claims look before they take anything. */
export const bulkPaused = async () => !!(await pausedUntil())
