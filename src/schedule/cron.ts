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

// Making a formatter costs far more than using one, and finding a next run asks for the local time dozens of
// times: at the morning peak (hundreds of schedules a second) a new one each time used most of a core.
const formats = new Map<string, Intl.DateTimeFormat>()
const formatIn = (timeZone: string) => {
  let f = formats.get(timeZone)
  if (!f) formats.set(timeZone, (f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' })))
  return f
}

function localParts(d: Date, timeZone: string) {
  const p = Object.fromEntries(
    formatIn(timeZone)
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  )
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday!)
  return { minute: Number(p.minute), hour: Number(p.hour), dom: Number(p.day), month: Number(p.month), dow }
}

/** The next time after `after` that matches, in `timeZone`. Searches up to a year ahead. */
export function nextRun(expr: string, timeZone: string, after: Date = new Date()): Date | undefined {
  const c = parseCron(expr)
  const t = new Date(Math.floor(after.getTime() / 60_000) * 60_000 + 60_000)
  for (let i = 0; i < 366 * 24 * 60; i++) {
    const p = localParts(t, timeZone)
    const dayOk = c.anyDom && c.anyDow ? true : c.anyDom ? c.dow.has(p.dow) : c.anyDow ? c.dom.has(p.dom) : c.dom.has(p.dom) || c.dow.has(p.dow)
    if (c.month.has(p.month) && dayOk && c.hour.has(p.hour) && c.minute.has(p.minute)) return new Date(t)
    // Skip whole hours when the hour cannot match, to keep the search short.
    if (!c.hour.has(p.hour)) t.setTime(t.getTime() + (60 - p.minute) * 60_000)
    else t.setTime(t.getTime() + 60_000)
  }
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
