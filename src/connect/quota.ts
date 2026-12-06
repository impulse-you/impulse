// Google's quotas, guarded (#304, 2C item 5). Google limits each project per minute (Gmail in "quota units", each call
// costing so many; Calendar in requests), and a person's own request must never wait behind Impulse's own catching
// up. So:
// - every Gmail and Calendar call is counted, in memory on each copy, and written once a minute into `limits` rows,
//   one per API per minute, never one write per call. The capacity gauges read them.
// - bulk work (safety resyncs, the daily fallback reads) asks a shared per-minute
//   budget first, a share of the project's limit, and is put back when over it. Live work (a person's own turn, a
//   task, awaited mail, a push sync) never asks.
// - any "slow down" from Google opens a 15-minute pause of bulk work, held in `limits` so every copy sees it: for
//   everyone when it is the project's limit, for that one account when it is the person's own (personsOwnLimit).
//
// The quota figures are settings (docs/setup.md). Their defaults were read from the project's own Quotas on 2026-12-07
// and match Google's published defaults: Gmail 1,200,000 units and Calendar 10,000 queries a minute for the project.
// Calendar has no daily limit. Each person's own limits (6,000 Gmail units and 600 Calendar queries a minute) are
// enforced by Google with a slow-down answer, which pauses Impulse's own catching up (below).
import { allow, reopensAt, used } from '../safety/limits.ts'

export type Api = 'gmail' | 'calendar'

/** Google saying "slow down" (too many requests, or a per-minute limit used up), as opposed to a real refusal. */
export const slowDown = (status: number, message: string) => status === 429 || (status === 403 && /quota|rate ?limit|too many/i.test(message))

/**
 * Whether a slow-down is one person's own limit rather than the project's, from Google's error body. Gmail's and
 * Calendar's error pages (read 2026-12-07):
 * - `userRateLimitExceeded` is "the per-user limit".
 * - Gmail's per-user 429s ("Too many concurrent requests for user", "User-rate limit exceeded", "Quota exceeded for
 *   quota metric 'Queries' and limit 'Queries per minute per user'") carry reason `rateLimitExceeded`, the same reason
 *   a project's limit gives, so the reason alone cannot tell: a limit named per user, in an ErrorInfo's metadata or in
 *   the message, is checked first and decides.
 * - Calendar's `quotaExceeded` "Calendar usage limits exceeded" guards Google against one user's abuse, its page says:
 *   the person's own.
 * - Anything else (`rateLimitExceeded`, `quotaExceeded`, `dailyLimitExceeded` naming no user, a 429 that says nothing)
 *   is taken as the project's: when the answer cannot tell, pausing everyone's catching up is the cautious reading.
 */
export function personsOwnLimit(body: unknown): boolean {
  const e = (body as { error?: { message?: unknown; errors?: Array<{ reason?: unknown; message?: unknown }>; details?: Array<{ metadata?: Record<string, unknown> }> } } | undefined)?.error
  if (!e) return false
  if ((e.errors ?? []).some((x) => x.reason === 'userRateLimitExceeded')) return true
  if ((e.details ?? []).some((d) => Object.values(d.metadata ?? {}).some((v) => /per ?user/i.test(String(v))))) return true
  const words = [e.message, ...(e.errors ?? []).map((x) => x.message)].map((m) => String(m ?? '')).join(' ')
  return /for user\b|per user\b|user-rate limit|user rate limit|calendar usage limits exceeded/i.test(words)
}

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** The project's Google limits, from the environment. The defaults are the project's own, read on 2026-12-07 (docs/setup.md). */
export const googleLimits = () => ({
  /** Gmail quota units per minute for the project (Google's published default: 1,200,000). */
  gmailUnitsPerMinute: num('IMPULSE_GOOGLE_GMAIL_UNITS_PER_MINUTE', 1_200_000),
  /** Calendar requests per minute for the project (Google's published default: 10,000). */
  calendarPerMinute: num('IMPULSE_GOOGLE_CALENDAR_PER_MINUTE', 10_000),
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
/** The `limits` row holding the calls of one API in one minute. */
export const callsKey = (api: Api, t: number) => `google:calls:${api}:m${minuteOf(t)}`
const NO_CEILING = Number.MAX_SAFE_INTEGER

/**
 * Writes what this copy counted into the shared rows: one statement per API with calls, about once a minute
 * (a copy tick, see connect/wire.ts). Each minute's row is kept for two minutes.
 */
export async function flushCalls(now = Date.now()): Promise<void> {
  const take = { ...counted }
  counted.gmail = 0
  counted.calendar = 0
  try {
    if (take.gmail) await allow(callsKey('gmail', now), NO_CEILING, 120_000, take.gmail)
    if (take.calendar) {
      await allow(callsKey('calendar', now), NO_CEILING, 120_000, take.calendar)
    }
  } catch (err) {
    // Not written: counted again with the next flush rather than lost.
    counted.gmail += take.gmail
    counted.calendar += take.calendar
    throw err
  }
}

/** What every copy counted for an API in the last whole minute. */
export const callsIn = (api: Api, now = Date.now()) => used(callsKey(api, now - 60_000))

// ---- Bulk work ----------------------------------------------------------------------------------------------

/** The `limits` row that holds the pause of bulk work for everyone after Google said slow down for the project. */
export const PAUSE_KEY = 'google:bulk:pause'
export const PAUSE_MS = 15 * 60_000
/** One connected Google account: whose, and which. */
export interface Account { userId: string; account: string }
/** The `limits` row that holds the pause of one account's bulk work after Google said slow down for that person. */
export const accountPauseKey = (a: Account) => `${PAUSE_KEY}:${a.userId}:${a.account.toLowerCase()}`
/** When this copy last wrote each pause, so it writes each at most once a minute however many answers say so. */
const opened = new Map<string, number>()

/**
 * Google said slow down: bulk work pauses for 15 minutes on every copy, for everyone, or with `who`, for that account
 * only. A pause already open is not lengthened.
 */
export async function openPause(now = Date.now(), who?: Account): Promise<void> {
  const key = who ? accountPauseKey(who) : PAUSE_KEY
  if (now - (opened.get(key) ?? 0) < 60_000) return
  if (opened.size > 10_000) for (const [k, t] of opened) if (now - t >= 60_000) opened.delete(k)
  opened.set(key, now)
  await allow(key, NO_CEILING, PAUSE_MS)
}

/** When the pause of bulk work ends (for everyone, or for one account), or undefined when none is open. */
export const pausedUntil = (who?: Account) => reopensAt(who ? accountPauseKey(who) : PAUSE_KEY)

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
 * respects the pauses), for the accounts it will read. Throws BulkWait while bulk work is paused for everyone or for
 * one of those accounts, or this minute's bulk budget is spent.
 */
export async function bulkTurn(api: Api | null, amount = 1, accounts: Account[] = [], now = Date.now()): Promise<void> {
  for (const who of [undefined, ...accounts]) {
    const until = await pausedUntil(who)
    if (until) throw new BulkWait(who ? `Google asked ${who.account} to slow down` : 'Google asked to slow down', jitter(until.getTime() - now))
  }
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
