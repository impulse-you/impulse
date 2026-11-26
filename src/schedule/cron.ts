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

function localParts(d: Date, timeZone: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' })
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
