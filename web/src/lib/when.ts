// Dates and times in a message, as WhatsApp underlines them (the owner's screenshots, 2026-12-04): "today at 11:00",
// "7 PM", "Sun 6 Dec", "tonight". Read by chrono-node (MIT) relative to when the message was sent, so "tomorrow" is
// the day after it. Only the date or time is marked ("7 PM", not "at 7 PM"); "now" and "in 5 minutes" are not dates
// to keep. A time with no day takes the day, and the morning or evening, of a time before it in the same message:
// "Tomorrow at 8 PM … a cab for about 7:30" is 7:30 tomorrow evening.
import { casual } from 'chrono-node'

export interface When {
  /** Where the phrase starts in the text, and the phrase as written. */
  at: number
  text: string
  start: Date
  end?: Date
  /** A day with no time: an event for the whole day. */
  allDay: boolean
}

const LEAD = /^(?:(?:at|on|by|from|until|till|before|after|around|about)\s+|[(["'])/i
const TRAIL = /[)\].,;:!?"']+$/
/** A word written with full stops inside it ("a.m", "p.m"): its last stop is its own. */
const DOTTED = /\p{L}\.\p{L}$/u
/** A month or weekday with a capital: SHORT ends a word cut short ("Dec", "Thurs"), NAME starts one ("Friday"). */
const NAMES = 'Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun'
const SHORT = new RegExp(`(?:^|\\P{L})(?:${NAMES})\\p{Ll}{0,2}$`, 'u')
const NAME = new RegExp(`^(?:${NAMES})`, 'u')
/**
 * Where a part of a message ends: a sentence's . ! or ? before a capital, or a comma before a weekday with a time of
 * its own ("7 PM, Sunday 10:30"). Written without the i flag, which would let \p{Lu} match small letters too.
 */
const ENDS = /[.!?]\s+(?=\p{Lu})|,\s+(?=(?:[Mm]on|[Tt]ue|[Ww]ed|[Tt]hu|[Ff]ri|[Ss]at|[Ss]un)\p{L}*\.?\s+(?:at\s+)?\d{1,2}(?:[:.]\d\d|\s?[AaPp]\.?[Mm]\b))/gu
/** A length of time ("delayed by 45 minutes"), not a date. */
const DURATION = /^(?:a|an|\d+(?:\.\d+)?)\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)$/i

/**
 * Results kept by text and send time: a chat redraws its messages often (each poll, the keyboard, scrolling past the
 * bottom) and reading dates is the costly part of drawing a message. Oldest dropped first past a few thousand.
 */
const kept = new Map<string, When[]>()
export function findWhens(text: string, sent: Date): When[] {
  const key = `${sent.getTime()}|${text}`
  const hit = kept.get(key)
  if (hit) return hit
  const found = readWhens(text, sent)
  if (kept.size >= 4000) kept.delete(kept.keys().next().value!)
  kept.set(key, found)
  return found
}

function readWhens(text: string, sent: Date): When[] {
  const out: When[] = []
  let day: Date | undefined
  let evening: boolean | undefined
  // A date with its day and month ("Mon 30 Nov") takes the year nearest the message, not the next one: read once more
  // without looking ahead, for those. A bare weekday or time ("Friday", "at 5") still means the next one.
  // Read sentence by sentence: chrono joins a time and a day across a full stop ("8 PM. On Friday at 10:00"), giving the
  // first the second's day (review of PR #243). A sentence ends at . ! or ? before a capital letter, so "Dec. 10" and
  // "8 a.m. on Friday" stay whole. An abbreviation's stop before a month or weekday is no end either: "8 a.m. Friday" is
  // one time, while "8 p.m. On Friday" is still two sentences. chrono also joins a time to a weekday after a comma
  // ("7 PM, Sunday"), which is right for "5 PM, Saturday" but not when that weekday has a time of its own: "Dinner at
  // 7 PM, Sunday 10:30 brunch" is dinner at 7 and brunch on Sunday morning, so the comma ends a part there.
  const parts: Array<[number, string]> = []
  let from = 0
  for (const m of text.matchAll(ENDS)) {
    const before = text.slice(0, m.index)
    if (m[0][0] === '.' && (DOTTED.test(before) || SHORT.test(before)) && NAME.test(text.slice(m.index + m[0].length))) continue
    parts.push([from, text.slice(from, m.index + 1)])
    from = m.index + m[0].length
  }
  parts.push([from, text.slice(from)])
  for (const [off, part] of parts) {
  let near: ReturnType<typeof casual.parse> | undefined
  for (const r of casual.parse(part, sent, { forwardDate: true })) {
    let phrase = r.text
    let at = off + r.index
    for (let m = LEAD.exec(phrase); m; m = LEAD.exec(phrase)) (at += m[0].length), (phrase = phrase.slice(m[0].length))
    // The stop that ends "8 a.m." is the abbreviation's own and is kept; a sentence's own ("at 5 PM.") is not.
    const trail = phrase.match(TRAIL)?.[0] ?? ''
    phrase = phrase.slice(0, phrase.length - trail.length)
    if (trail[0] === '.' && DOTTED.test(phrase)) phrase += '.'
    // Bare numbers ("5", "5 to 6") are left alone, as WhatsApp leaves them: a time needs a colon, AM or PM, or a day.
    if (!phrase || /^(?:now|in\b)/i.test(phrase) || /^\d{1,2}(?:\s*(?:to|-|–|and)\s*\d{1,2})?$/i.test(phrase) || DURATION.test(phrase)) continue
    // Part of a longer word ("today's prices"): not a date to keep, and half a word underlined looks broken.
    if (/^['’]?\p{L}/u.test(text.slice(at + phrase.length))) continue
    const nearest = r.start.isCertain('day') && r.start.isCertain('month') && !r.start.isCertain('year') ? (near ??= casual.parse(part, sent)).find((q) => q.index === r.index) : undefined
    const s = nearest?.start ?? r.start
    const rEnd = nearest ? nearest.end : r.end
    const timed = s.isCertain('hour')
    const dated = s.isCertain('day') || s.isCertain('weekday')
    let start = s.date()
    if (timed && !dated && day) {
      start = new Date(day)
      start.setHours(s.get('hour') ?? 0, s.get('minute') ?? 0, 0, 0)
    }
    // A time written with AM or PM, or as noon, sets the half of the day for the times after it; a 24-hour time
    // ("14:00") does not, and one with a leading zero ("07:30", "0:30") is never moved.
    const written = /\b(?:[ap]\.?\s?m|noon)\b/i.test(phrase)
    const plain = !s.isCertain('meridiem') && !/(?:^|\D)0\d?[:.]\d\d/.test(phrase) && (s.get('hour') ?? 0) < 12
    // By the clock, not by 12 hours of time: on the day the clocks change those differ by one (review of PR #243). Only
    // a time with no day of its own: "Tomorrow at 9:30" after "8 PM tonight" is the morning, and starts a new half-day.
    if (timed && plain && !dated && evening && start.getHours() < 12) (start = new Date(start)).setHours(start.getHours() + 12)
    if (dated) (day = start), (evening = undefined)
    // By the hour, as chrono gives noon no PM: 12 PM and noon are 12, 12 AM is 0.
    if (timed && written) evening = (s.get('hour') ?? 0) >= 12
    // A range's end moves with its start, to the same day and the same half of it ("9:30-11:00" after "6 PM").
    const moved = start.getTime() - s.date().getTime()
    const end = rEnd ? new Date(rEnd.date().getTime() + moved) : undefined
    out.push({ at, text: phrase, start, end, allDay: !timed })
  }
  }
  return out
}
