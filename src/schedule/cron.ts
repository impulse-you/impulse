// Five-field cron ("min hour day-of-month month day-of-week") evaluated in a
// time zone, so "every day at 7:15pm IST" is "15 19 * * *" in Asia/Kolkata.
// Supports *, lists (1,3), ranges (1-5) and steps (*/15, 0-30/10).

function field(spec: string, min: number, max: number): Set<number> {
  const out = new Set<number>()
  for (const part of spec.split(',')) {
    const [range, stepS] = part.split('/')
    const step = stepS ? Number(stepS) : 1
    let lo = min
    let hi = max
    if (range !== '*') {
      const [a, b] = range!.split('-')
      lo = Number(a)
      hi = b !== undefined ? Number(b) : stepS ? max : lo
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || step < 1) throw new Error(`bad cron field "${spec}"`)
    for (let v = lo; v <= hi; v += step) if (v >= min && v <= max) out.add(v)
  }
  return out
}

export function parseCron(expr: string) {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) throw new Error(`cron needs 5 fields, got "${expr}"`)
  const dow = field(parts[4]!.replace(/\b7\b/g, '0'), 0, 6)
  return {
    minute: field(parts[0]!, 0, 59),
    hour: field(parts[1]!, 0, 23),
    dom: field(parts[2]!, 1, 31),
    month: field(parts[3]!, 1, 12),
    dow,
    anyDom: parts[2] === '*',
    anyDow: parts[4] === '*',
  }
}

// Making a formatter costs far more than using one, and finding a next run asks for the local time a few times:
// at the morning peak (hundreds of schedules a second) a new one each time used most of a core.
const formats = new Map<string, Intl.DateTimeFormat>()
const formatIn = (timeZone: string) => {
  let f = formats.get(timeZone)
  if (!f) formats.set(timeZone, (f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })))
  return f
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** How far ahead of UTC the zone's clocks are at instant `t`, in milliseconds (whole minutes). */
function offsetAt(t: number, timeZone: string): number {
  const p = Object.fromEntries(formatIn(timeZone).formatToParts(new Date(t)).map((x) => [x.type, x.value]))
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute)) - Math.floor(t / MINUTE) * MINUTE
}

/**
 * The instant the clocks change between `from` and `to`, where the offsets at the two ends differ: found by
 * halving, to the minute, in about a dozen lookups.
 */
function changeBetween(from: number, to: number, timeZone: string): number {
  const before = offsetAt(from, timeZone)
  while (to - from > MINUTE) {
    const mid = from + Math.floor((to - from) / 2 / MINUTE) * MINUTE
    if (offsetAt(mid, timeZone) === before) from = mid
    else to = mid
  }
  return to
}

/**
 * A search ahead long enough for any date that exists: 29 February can be eight years away (2096 to 2104), so
 * nine years. It walks days, not minutes, and looks up the zone only on days that match, so even a search that
 * finds nothing takes well under a millisecond's worth of lookups per matching day.
 */
const HORIZON_DAYS = 9 * 366

/**
 * The next time after `after` that matches, in `timeZone`, or undefined when none comes within nine years (a
 * cron that can never match: cronProblem refuses those when they are set).
 *
 * When the clocks change, a time of day fires once: a time in the hour that repeats when they go back fires the
 * first time round, and a time the clocks skip when they go forward fires just after the change (02:30 becomes
 * 03:30), as most cron daemons do. Something that runs every hour keeps to real time instead, so the repeated
 * hour has its runs too.
 */
export function nextRun(expr: string, timeZone: string, after: Date = new Date()): Date | undefined {
  const c = parseCron(expr)
  const hours = [...c.hour].sort((a, b) => a - b)
  const minutes = [...c.minute].sort((a, b) => a - b)
  const hourly = c.hour.size === 24
  // A field left with no values (an hour of 25) matches nothing.
  if (!hours.length || !minutes.length || !c.month.size) return undefined
  const from = after.getTime()
  // Local days are walked as UTC dates, which have no clock changes: the zone is applied only to turn a matching
  // day's times into instants. Start the day before, so a time the clocks moved across midnight is not missed.
  const today = from + offsetAt(from, timeZone)
  let day = Math.floor(today / DAY) * DAY - DAY
  for (let n = 0; n < HORIZON_DAYS; n++, day += DAY) {
    const d = new Date(day)
    if (!c.month.has(d.getUTCMonth() + 1)) {
      // Straight to the first of the next month.
      day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - DAY
      continue
    }
    const dom = c.dom.has(d.getUTCDate())
    const dow = c.dow.has(d.getUTCDay())
    if (!(c.anyDom && c.anyDow ? true : c.anyDom ? dow : c.anyDow ? dom : dom || dow)) continue
    // The offsets either side of this local day: any time of it, in any zone, falls between these instants.
    const early = offsetAt(day - 15 * HOUR, timeZone)
    const late = offsetAt(day + 37 * HOUR, timeZone)
    let best: number | undefined
    const consider = (t: number) => {
      if (t > from && (best === undefined || t < best)) best = t
    }
    if (early === late) {
      // No change of clocks near this day: times run in order, so the first one still to come is the answer.
      for (const h of hours) {
        for (const m of minutes) {
          const t = day + h * HOUR + m * MINUTE - early
          if (t > from) return new Date(t)
        }
      }
    } else {
      const change = changeBetween(day - 15 * HOUR, day + 37 * HOUR, timeZone)
      for (const h of hours) {
        for (const m of minutes) {
          const wall = day + h * HOUR + m * MINUTE
          const first = wall - early
          const second = wall - late
          const firstOk = first < change
          const secondOk = second >= change
          // Skipped by the clocks going forward: just after the change, by as much as they moved.
          if (!firstOk && !secondOk) consider(first)
          if (firstOk) consider(first)
          // Repeated by the clocks going back: the second time round only for what runs every hour.
          if (secondOk && (!firstOk || hourly)) consider(second)
        }
      }
    }
    if (best !== undefined) return new Date(best)
  }
  return undefined
}

/**
 * Why a cron cannot be used for a schedule, in a sentence for the agent to act on, or undefined when it can.
 * One that never comes (30 February, an hour of 25) is refused when it is set, rather than accepted and then
 * quietly switched off at its first run.
 */
export function cronProblem(expr: string): string | undefined {
  try {
    parseCron(expr)
  } catch (err) {
    return /5 fields/.test(String(err)) ? `A repeating time needs 5 fields (minute hour day month weekday), and "${expr}" has not.` : `"${expr}" is not a valid repeating time. Use 5 fields such as "30 7 * * 1-5".`
  }
  // Leap years included: a search this long from any date reaches every date that exists.
  if (!nextRun(expr, 'UTC', new Date(Date.UTC(2026, 0, 1)))) return `"${expr}" never comes: no month has that day, or a field is out of range. Ask which date they meant.`
  return undefined
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const two = (n: number) => String(n).padStart(2, '0')
const and = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] ?? '')
const nth = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`

/**
 * How often a cron repeats, in words a person reads: "Every weekday at 07:30", "Every 30 minutes". The common
 * shapes only; anything else is "Repeats on a set schedule" rather than a guess, since a wrong "every day" on a
 * routine that runs monthly is worse than a vague one. Undefined when the cron itself does not parse.
 */
export function describeCron(expr: string): string | undefined {
  let c: ReturnType<typeof parseCron>
  try {
    c = parseCron(expr)
  } catch {
    return undefined
  }
  const [m, h, dom, mon] = expr.trim().split(/\s+/) as [string, string, string, string, string]
  const step = (f: string) => f.match(/^(?:\*|0)\/(\d+)$/)?.[1]
  const fixed = (s: Set<number>) => [...s].sort((a, b) => a - b)
  const everyDay = c.anyDom && c.anyDow && mon === '*'
  // Every few minutes or hours, all day, every day: what a watch on a price or a table usually is.
  if (everyDay && step(m) && h === '*') return `Every ${step(m)} minutes`
  if (everyDay && /^\d+$/.test(m) && step(h)) return Number(step(h)) === 1 ? 'Every hour' : `Every ${step(h)} hours`
  if (everyDay && /^\d+$/.test(m) && h === '*') return 'Every hour'
  if (!/^\d+$/.test(m) || !/^[\d,]+$/.test(h)) return 'Repeats on a set schedule'
  const at = `at ${and(fixed(c.hour).map((x) => `${two(x)}:${two(Number(m))}`))}`
  if (everyDay) return `Every day ${at}`
  if (c.anyDom && mon === '*') {
    const days = fixed(c.dow)
    if (days.join() === '1,2,3,4,5') return `Every weekday ${at}`
    if (days.join() === '0,6') return `Every Saturday and Sunday ${at}`
    return `Every ${and(days.map((d) => DAYS[d]!))} ${at}`
  }
  if (c.anyDow && /^\d+$/.test(dom)) {
    if (mon === '*') return `On the ${nth(Number(dom))} of every month ${at}`
    if (/^\d+$/.test(mon)) return `Every year on ${Number(dom)} ${MONTHS[Number(mon) - 1]} ${at}`
  }
  return 'Repeats on a set schedule'
}
