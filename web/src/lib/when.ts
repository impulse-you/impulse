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
  for (const r of casual.parse(text, sent, { forwardDate: true })) {
    let phrase = r.text
    let at = r.index
    for (let m = LEAD.exec(phrase); m; m = LEAD.exec(phrase)) (at += m[0].length), (phrase = phrase.slice(m[0].length))
    phrase = phrase.replace(TRAIL, '')
    // Bare numbers ("5", "5 to 6") are left alone, as WhatsApp leaves them: a time needs a colon, AM or PM, or a day.
    if (!phrase || /^(?:now|in\b)/i.test(phrase) || /^\d{1,2}(?:\s*(?:to|-|–|and)\s*\d{1,2})?$/i.test(phrase) || DURATION.test(phrase)) continue
    // Part of a longer word ("today's prices"): not a date to keep, and half a word underlined looks broken.
    if (/^['’]?\p{L}/u.test(text.slice(at + phrase.length))) continue
    const s = r.start
    const timed = s.isCertain('hour')
    const dated = s.isCertain('day') || s.isCertain('weekday')
    let start = s.date()
    if (timed && !dated && day) {
      start = new Date(day)
      start.setHours(s.get('hour') ?? 0, s.get('minute') ?? 0, 0, 0)
    }
    if (timed && !s.isCertain('meridiem') && evening && start.getHours() < 12) start = new Date(start.getTime() + 12 * 3600e3)
    if (dated) day = start
    if (timed && s.isCertain('meridiem')) evening = s.get('meridiem') === 1
    // A range's end moves with its start, to the same day and the same half of it ("9:30-11:00" after "6 PM").
    const moved = start.getTime() - s.date().getTime()
    const end = r.end ? new Date(r.end.date().getTime() + moved) : undefined
    out.push({ at, text: phrase, start, end, allDay: !timed })
  }
  return out
}
