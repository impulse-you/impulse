// Abuse limits. Anything an outsider can trigger that costs money or sends a message is counted here
// and refused past a ceiling: sign-in texts, replies to strangers, wakes from incoming mail, group
// chat turns. Counters live in Postgres so they hold across restarts and several servers. The web
// API also has a per-address limit kept in memory, since it is checked on every request.
import { sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'

const HOUR = 3600_000
const DAY = 24 * HOUR

/**
 * Counts one more of `key` and says whether it is still within `max` for the window.
 * The window starts with the first event and resets once it has passed.
 */
export async function allow(key: string, max: number, windowMs: number): Promise<boolean> {
  if (process.env.IMPULSE_LIMITS === '0') return true
  const rows = await orm().execute(sql`
    INSERT INTO limits (key, count, reset_at) VALUES (${key}, 1, now() + ${`${Math.round(windowMs / 1000)} seconds`}::interval)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN limits.reset_at <= now() THEN 1 ELSE limits.count + 1 END,
      reset_at = CASE WHEN limits.reset_at <= now() THEN now() + ${`${Math.round(windowMs / 1000)} seconds`}::interval ELSE limits.reset_at END
    RETURNING count`)
  const count = Number((rows as unknown as { rows?: Array<{ count: number }> }).rows?.[0]?.count ?? (rows as unknown as Array<{ count: number }>)[0]?.count ?? 0)
  return count <= max
}

/** Removes counters whose window has passed (called now and then by the worker). */
export async function sweepLimits() {
  await orm().execute(sql`DELETE FROM limits WHERE reset_at < now() - interval '1 day'`)
}

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** The ceilings. Each can be changed with an environment variable of the same name. */
export const ceilings = {
  /** Sign-in codes to one phone number per day (each is a paid text). */
  codesPerPhonePerDay: () => num('IMPULSE_CODES_PER_PHONE_PER_DAY', 6),
  /** Sign-in codes asked for from one internet address per hour, and per day. */
  codesPerAddressPerHour: () => num('IMPULSE_CODES_PER_ADDRESS_PER_HOUR', 5),
  codesPerAddressPerDay: () => num('IMPULSE_CODES_PER_ADDRESS_PER_DAY', 15),
  /** Sign-in codes sent in total per day: the ceiling on what a flood of sign-ups can cost. */
  codesPerDay: () => num('IMPULSE_CODES_PER_DAY', 500),
  /** Wrong sign-in codes from one internet address per hour. */
  wrongCodesPerAddressPerHour: () => num('IMPULSE_WRONG_CODES_PER_ADDRESS_PER_HOUR', 20),
  /** Times a day the agent is woken by mail from other people to one person's Impulse address. */
  mailWakesPerDay: () => num('IMPULSE_MAIL_WAKES_PER_DAY', 20),
  /** ...and by mail from one sender. */
  mailWakesPerSenderPerDay: () => num('IMPULSE_MAIL_WAKES_PER_SENDER_PER_DAY', 5),
  /** Group agent turns in one group chat per day. */
  groupTurnsPerDay: () => num('IMPULSE_GROUP_TURNS_PER_DAY', 60),
  /** Largest attachment kept, in megabytes. */
  attachmentMb: () => num('IMPULSE_ATTACHMENT_MB', 25),
  /** Calls Impulse places for one person in a day (to a business, or to the person), and in total. Voice minutes are billed outside the model allowance. */
  callsPerPersonPerDay: () => num('IMPULSE_CALLS_PER_PERSON_PER_DAY', 10),
  callsPerDay: () => num('IMPULSE_CALLS_PER_DAY', 200),
  /** Calls one person may make to Impulse in a day. */
  callsInPerPersonPerDay: () => num('IMPULSE_CALLS_IN_PER_PERSON_PER_DAY', 20),
  /** Minutes of calls one person may have in a day, in and out together. Like the chat allowance, it resets at their midnight. */
  callMinutesPerDay: () => num('IMPULSE_CALL_MINUTES_PER_DAY', 10),
  /** Longest a phone call may run, in minutes (calls are billed by the minute). */
  callMinutes: () => num('IMPULSE_CALL_MINUTES', 15),
  /** Requests a minute to the web API from one internet address. */
  apiPerMinute: () => num('IMPULSE_API_PER_MINUTE', 120),
}

export const windows = { HOUR, DAY }

/**
 * Each sign-in code is a paid text, so asking for them is rationed: by who asks, by number, and in total.
 * Returns why a request is refused, or nothing if a code may be sent.
 */
export async function codeRefused(address: string, phone: string): Promise<{ status: number; message: string } | undefined> {
  const tooMany = { status: 429, message: 'Too many codes requested. Please try again later.' }
  if (address && !(await allow(`code:addr:h:${address}`, ceilings.codesPerAddressPerHour(), HOUR))) return tooMany
  if (address && !(await allow(`code:addr:d:${address}`, ceilings.codesPerAddressPerDay(), DAY))) return tooMany
  if (!(await allow(`code:phone:${phone}`, ceilings.codesPerPhonePerDay(), DAY))) return tooMany
  if (!(await allow('code:all', ceilings.codesPerDay(), DAY))) {
    console.error('[limits] the daily ceiling on sign-in codes was reached; no more are sent today')
    return { status: 503, message: "We can't send codes right now. Please try again tomorrow." }
  }
  return undefined
}

// ---- Per-address limit for the web API (in memory) --------------------------

const hits = new Map<string, { n: number; until: number }>()

/** True if this address is within its per-minute budget for the web API. */
export function apiAllowed(address: string, now = Date.now()): boolean {
  if (process.env.IMPULSE_LIMITS === '0' || !address) return true
  const h = hits.get(address)
  if (!h || h.until <= now) {
    hits.set(address, { n: 1, until: now + 60_000 })
    if (hits.size > 50_000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k)
    return true
  }
  h.n++
  return h.n <= ceilings.apiPerMinute()
}

/**
 * The caller's internet address, as the proxy in front of us reports it. Every limit by address rests on
 * this, so it only reads headers that proxy sets itself.
 *
 * Railway's edge overwrites x-real-ip and x-forwarded-for with what it saw. It passes cf-connecting-ip
 * through untouched, so while Cloudflare is not in front, a visitor can send that header with any value: it
 * was trusted first, and a new made-up address per request walked past every per-address limit (measured on
 * production: 150 requests in a burst, none refused). It is believed only when IMPULSE_BEHIND_CLOUDFLARE=1,
 * which must be set only once Cloudflare proxies the site and nothing else can reach the app.
 */
export function clientAddress(headers: Record<string, string | string[] | undefined>, socketAddress?: string): string {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim()
  const viaCloudflare = process.env.IMPULSE_BEHIND_CLOUDFLARE === '1' ? one(headers['cf-connecting-ip']) : undefined
  return viaCloudflare || one(headers['x-real-ip']) || one(headers['x-forwarded-for']) || socketAddress || ''
}
