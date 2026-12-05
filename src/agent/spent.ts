// What has been spent on models today, kept in this copy's memory for a short while (IMPULSE_SPEND_CACHE_MS,
// about a minute). Both totals are read before every model call or turn, and summing the day's spend each time
// is a read that grows with how much is done. So each copy sums once per window and adds what it spends itself
// as it spends it.
//
// What this costs in correctness is bounded by the window: spending on this copy counts at once, and spending on
// another copy counts within one window. A person at their allowance (usage.ts), or Impulse at a day's or
// month's cap (claude.ts), is held to it at once by the copy that spent it and within a minute by every other.
// It is only a cache that may be lost: the spend table stays the record, and a restart just reads it again.

const windowMs = () => {
  const n = Number(process.env.IMPULSE_SPEND_CACHE_MS)
  return Number.isFinite(n) && n >= 0 ? n : 60_000
}

/** People kept at most; the oldest are dropped first, so a copy's memory stays bounded however many people it serves. */
const MAX_PEOPLE = 50_000

interface Kept {
  /** The start of the day (or month) the total counts from. */
  since: number
  usd: number
  /** When it was read from the database. */
  at: number
}

const people = new Map<string, Kept>()
const everyone = new Map<number, Kept>()
/** Reads already under way, so a burst of calls after the window passes sums the table once, not once each. */
const reading = new Map<string, Promise<number>>()

async function kept(map: Map<string, Kept> | Map<number, Kept>, key: string | number, since: Date, load: () => Promise<number>): Promise<number> {
  const k = (map as Map<string | number, Kept>).get(key)
  if (k && k.since === since.getTime() && Date.now() - k.at < windowMs()) return k.usd
  const flight = `${typeof key}:${key}:${since.getTime()}`
  const running = reading.get(flight)
  if (running) return running
  const p = (async () => {
    const at = Date.now()
    const usd = await load()
    ;(map as Map<string | number, Kept>).delete(key) // re-inserted last, so the map stays in order of use
    ;(map as Map<string | number, Kept>).set(key, { since: since.getTime(), usd, at })
    if (map.size > MAX_PEOPLE) (map as Map<string | number, Kept>).delete((map as Map<string | number, Kept>).keys().next().value!)
    return usd
  })().finally(() => reading.delete(flight))
  reading.set(flight, p)
  return p
}

/** What one person has spent since `since` (their local midnight), read from `load` at most once per window. */
export const personSince = (userId: string, since: Date, load: () => Promise<number>) => kept(people, userId, since, load)

/** What everyone has spent since `since` (a UTC day or month start), read from `load` at most once per window. */
export const everyoneSince = (since: Date, load: () => Promise<number>) => kept(everyone, since.getTime(), since, load)

/** Spending on this copy: added to what is kept at once, so this copy never waits a window to see its own. */
export function noteSpent(userId: string | null, usd: number) {
  if (!(usd > 0)) return
  if (userId) {
    const k = people.get(userId)
    if (k) k.usd += usd
  }
  for (const k of everyone.values()) k.usd += usd
}

/** Forgets everything kept, for when the table was emptied under it (tests wipe the database between cases). */
export function forgetSpent() {
  people.clear()
  everyone.clear()
}
