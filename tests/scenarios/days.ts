// When a scenario happens: the zone its people live in and the dates its sites show, both taken from the moment the
// run starts. A scenario written with the dates of its own week (a flight on Fri 4 Dec) fails once that week is
// past, because Impulse will not book what has already gone. One whose people are on India's clock fails when run
// after 22:00 there, because what Impulse starts itself waits for their morning (QUIET_FROM in agent/policy.ts).
import { localHour } from '../../src/agent/policy.ts'

// India first: the scenarios are written for someone there (rupees, a Mumbai address). The others are spread so
// that at any moment one of them is in the hours below.
const ZONES = ['Asia/Kolkata', 'Europe/London', 'America/Los_Angeles', 'Pacific/Auckland']

/**
 * A zone where it is between 09:00 and 17:00 now: past the quiet hours and with at least five hours before they
 * come again, more than a full run takes. Each zone covers eight hours and the four overlap right round the day.
 */
export function awakeZone(now = new Date()): string {
  const zone = ZONES.find((z) => {
    const h = localHour(now, z)
    return h >= 9 && h < 17
  })
  if (!zone) throw new Error(`no scenario zone is in its working day at ${now.toISOString()}`)
  return zone
}

/** The zone every scenario person lives in for this run. */
export const ZONE = awakeZone()

export interface Day {
  /** 2026-12-18 */
  iso: string
  /** 18 Dec */
  date: string
  /** Fri 18 Dec */
  short: string
  /** Friday 18 Dec */
  long: string
  /** Friday */
  weekday: string
}

/** The day `offset` days from today (before it when negative), on the calendar of `zone`. */
export function day(offset: number, zone = ZONE, now = new Date()): Day {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-').map(Number)
  // Noon, so no clock change can carry the sum into the day before or after.
  const at = new Date(Date.UTC(y!, m! - 1, d! + offset, 12))
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(at)
  const date = `${part({ day: 'numeric' })} ${part({ month: 'short' })}`
  return { iso: at.toISOString().slice(0, 10), date, short: `${part({ weekday: 'short' })} ${date}`, long: `${part({ weekday: 'long' })} ${date}`, weekday: part({ weekday: 'long' }) }
}

/** `time` (15:00) on the day `iso`, written with the offset `zone` has on that day, as a calendar gives it. */
export function stamp(iso: string, time: string, zone = ZONE): string {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date(`${iso}T12:00:00Z`)).find((p) => p.type === 'timeZoneName')!.value
  return `${iso}T${time}:00${name === 'GMT' ? '+00:00' : name.slice(3)}`
}

/** The first day at least `from` days ahead that falls on `weekday` (Tuesday). */
export function coming(weekday: string, from: number, zone = ZONE, now = new Date()): Day {
  for (let offset = from; offset < from + 7; offset++) {
    const d = day(offset, zone, now)
    if (d.weekday === weekday) return d
  }
  throw new Error(`${weekday} is not a day of the week`)
}
