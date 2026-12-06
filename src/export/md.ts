// How the export writes what it holds: Markdown that reads well as plain text in any editor and renders safely in
// a Markdown viewer, CSV that a spreadsheet opens without running anything, and dates in the person's own time.
//
// Every value from the database is data. Someone's message can hold "# Heading", "---", a table, raw HTML or a
// formula, and none of it may change the structure of the file it is written into: a heading must stay inside
// its message, and a "<script>" must show as text. Lists in what someone wrote are left alone; they render as
// the person meant and cannot leave their section.
//
// The separator between the parts of a line is " · ", never a colon or a dash, as the Words rules in AGENTS.md ask.

/** One value on a line (a title, a name, a field): Markdown's own characters are escaped and it stays on one line. */
export function inline(v: unknown): string {
  return String(v ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\`*[\]<>|#~]/g, '\\$&')
    // An underscore inside a word ("18_7" in a user agent) is plain text in Markdown; one at a word's edge could
    // start emphasis, so only that one is escaped.
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .trim()
}

/**
 * Text of several lines (a message, a transcript, a note): line breaks are kept, and anything that would make a
 * heading, a rule, a quote, a code fence, a table row or HTML is escaped. Lists are kept.
 */
export function block(v: unknown): string {
  return String(v ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      let l = line.replace(/[\\<>`|]/g, '\\$&')
      // A line of only -, = or * (with spaces) is a rule, or turns the line above into a heading.
      if (/^\s*([-=*_])(\s*\1){2,}\s*$/.test(l) || /^\s*=+\s*$/.test(l)) l = `\\${l.trimStart()}`
      // A heading, an ordered list that would renumber, a fence of tildes.
      else if (/^\s*(#|~~~)/.test(l)) l = `\\${l.trimStart()}`
      return l
    })
    .join('\n')
    .trim()
}

/** A link to a file in the export, by its path (folders and names are made safe by zip.ts entryName). */
export const fileLink = (text: string, path: string) => `[${inline(text)}](<${path.replace(/</g, '%3C').replace(/>/g, '%3E')}>)`

/** One CSV cell, escaped (RFC 4180). A value starting with =, +, -, @ or a tab could run as a formula when opened. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v)
  // A phone number or a plain number ("+12025550100", "-5") is read as a number, never run: it keeps its sign.
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d[\d ]*$/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export const csvRow = (cells: unknown[]) => cells.map(csvCell).join(',')

/**
 * A whole CSV file: a header row and its rows. UTF-8 with a byte order mark and CRLF line ends: Excel reads the
 * text as UTF-8 only with the mark, and Numbers and Google Sheets open it either way.
 */
export const csv = (header: string[], rows: unknown[][]) => '\ufeff' + [csvRow(header), ...rows.map(csvRow)].join('\r\n') + '\r\n'

/** Dates and times in one time zone, written as a person reads them ("Nov 22, 2026 at 2:46 PM"). */
export function clock(timeZone: string) {
  const zone = (() => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone })
      return timeZone
    } catch {
      return 'UTC'
    }
  })()
  const dayF = new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric', year: 'numeric' })
  const timeF = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' })
  const longF = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })
  const fullDayF = new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'long', day: 'numeric', year: 'numeric' })
  const zoneF = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
  const partsF = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const ymd = (d: Date) => partsF.format(d)
  const hmF = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return {
    /** "2026-12-07 14:30", a time in a table: one fixed form a spreadsheet reads, in the person's own zone. */
    cell: (d: Date | null | undefined) => (d ? `${ymd(d)} ${hmF.format(d)}` : ''),
    zone,
    /** "Nov 22, 2026" */
    day: (d: Date) => dayF.format(d),
    /** "2:46 PM" */
    time: (d: Date) => timeF.format(d),
    /** "Nov 22, 2026 at 2:46 PM" */
    at: (d: Date) => `${dayF.format(d)} at ${timeF.format(d)}`,
    /** "Nov 22, 2026, 2:46 PM", the conversation's stamp. */
    stamp: (d: Date) => `${dayF.format(d)}, ${timeF.format(d)}`,
    /** "2026-11-22", the local day. */
    ymd,
    /** "2026-11", the local month. */
    month: (d: Date) => ymd(d).slice(0, 7),
    /** "December 6, 2026 at 1:22 PM IST", with the zone's short name, as the README's first line. */
    long: (d: Date) => `${fullDayF.format(d)} at ${timeF.format(d)} ${zoneF.formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? zone}`,
    /** "Monday, Nov 30, 2026", for a day already in local terms ("2026-11-30"). */
    longDay: (day: string) => longF.format(new Date(`${day}T12:00:00Z`)),
  }
}
export type Clock = ReturnType<typeof clock>

/** "1 note", "3 notes". */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** A size in bytes as a person reads it. */
export function bytes(n: number): string {
  if (n < 1024) return `${n} bytes`
  const units = ['KB', 'MB', 'GB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

/** A slug for a [[link]] between entries ("Priya (wife)" is "priya-wife"). */
export const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'entry'
