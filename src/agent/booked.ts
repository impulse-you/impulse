// Following through on a booking, as Instinct does: once a flight, a train, a hotel, a table or a doctor's visit
// is confirmed, it goes into the person's calendar without asking (it costs nothing and commits them to nothing),
// and a flight gets what a good assistant does next: the check-in offer when check-in opens, a note on when to
// leave, and a look at the flight's status on the day, with an offer to rebook when it is delayed or cancelled.
//
// This is done here in code, not left to the prompt, so a booking is never followed up only when the model
// remembers to. Everything it plans is an ordinary schedule, so a copy that stops loses nothing, and running it
// twice for the same booking adds one event and plans each thing once.
import { createHash } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { identifying } from '../memory/sensitive.ts'
import { memory, type User } from '../db/repo.ts'
import type { Tool } from './claude.ts'
import { localToDate } from './tools.ts'
import { localHour } from './policy.ts'
import { nextMorning } from '../memory/patterns.ts'

export const BOOKING_KINDS = ['flight', 'train', 'bus', 'hotel', 'restaurant', 'doctor', 'appointment', 'event', 'other'] as const
export type BookingKind = (typeof BOOKING_KINDS)[number]

export interface Booking {
  kind: BookingKind
  /** What it is, as the person would say it: "Flight AF 1234 Paris to Nice", "Dr Martin, dermatologist". */
  title: string
  /** When it starts: ISO 8601 with the offset of where it happens, or a date alone for a stay. */
  start: string
  end?: string
  /** The address, or the airport and terminal. */
  location?: string
  /** The booking reference or PNR. */
  reference?: string
  /** What else is worth having beside it: who is going, the seat, what to bring, the cancellation terms. */
  details?: string
  /** Who it is for, when not the person themself ("Mum"). */
  for?: string
  /** For a flight: its number, "AF 1234". */
  flight?: string
  /** For a flight: when web check-in opens, from the airline's site or confirmation. */
  checkin_opens?: string
  /** For a flight: whether it crosses a border (leave earlier, and check-in may open earlier). */
  international?: boolean
}

const HOUR = 3600_000
const CAL = 'https://www.googleapis.com/calendar/v3'

/** How long each kind lasts in the calendar when the end is not known. */
const LASTS: Record<BookingKind, number> = { flight: 2 * HOUR, train: 2 * HOUR, bus: 2 * HOUR, hotel: 24 * HOUR, restaurant: 2 * HOUR, doctor: HOUR, appointment: HOUR, event: 2 * HOUR, other: HOUR }

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/** A time as given: with its own offset, a date alone (a stay), or else in the person's time zone. */
function when(s: string, timeZone: string): Date {
  const d = DATE_ONLY.test(s) ? new Date(`${s}T00:00:00Z`) : /([zZ]|[+-]\d\d:?\d\d)$/.test(s) ? new Date(s) : localToDate(s.replace('T', ' ').replace(/(\d\d:\d\d):\d\d(\.\d+)?$/, '$1'), timeZone)
  if (Number.isNaN(d.getTime())) throw new Error(`"${s}" is not a time: give it as ISO 8601 with its offset (2026-12-12T07:40:00+01:00), or a date for a stay.`)
  return d
}

/**
 * The calendar event's own id, made from the booking, so adding it twice is refused by Google (409) instead of
 * making two. The time is taken as the moment it names, so the same booking written another way is the same
 * event, and a return flight on the same reference is another. Google takes ids of the letters a to v and
 * digits, which a hex digest already is.
 */
export function eventIdOf(userId: string, b: Pick<Booking, 'kind' | 'title' | 'reference'>, start: Date): string {
  const what = b.reference?.trim() ? `ref:${b.reference.trim().toUpperCase()}` : `${b.kind}:${b.title.trim().toLowerCase()}`
  return 'imp' + createHash('sha256').update(`${userId}\n${what}\n${start.toISOString()}`).digest('hex').slice(0, 40)
}

/** A stable slug for a planned follow-up, so the same booking never plans it twice. */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)

/** The last whole quarter hour before `at` that falls in their 8 pm hour: "the evening before" an early start. */
function eveningBefore(at: Date, timeZone: string): Date {
  let x = new Date(Math.floor(at.getTime() / 900_000) * 900_000)
  for (let i = 0; i < 96 && localHour(x, timeZone) !== 20; i++) x = new Date(x.getTime() - 900_000)
  return x
}

async function addToCalendar(user: User, b: Booking, start: Date, end: Date): Promise<string> {
  const { connected } = await import('../connect/oauth.ts')
  if (!(await connected(user.id, 'google'))) return 'Their Google Calendar is not connected, so it was not added to a calendar. If they would like bookings to go in by themselves, offer once to connect it.'
  const { gapi, GoogleError } = await import('../connect/google.ts')
  const allDay = DATE_ONLY.test(b.start)
  const summary = b.for && !b.title.toLowerCase().includes(b.for.toLowerCase()) ? `${b.title} (for ${b.for})` : b.title
  const description = [b.reference && `Booking reference ${b.reference}`, b.details, 'Added by Impulse when it was booked.'].filter(Boolean).join('\n\n')
  const at = (d: Date, s: string | undefined) => (allDay ? { date: (s && DATE_ONLY.test(s) ? s : d.toISOString().slice(0, 10)) } : { dateTime: d.toISOString(), timeZone: user.timeZone })
  try {
    // No invitations: the event is theirs alone, and no one else hears of it from Impulse.
    await gapi(user.id, `${CAL}/calendars/primary/events?sendUpdates=none`, {
      method: 'POST',
      json: { id: eventIdOf(user.id, b, start), summary, start: at(start, b.start), end: at(end, b.end), ...(b.location ? { location: b.location } : {}), description },
    })
    return 'Added to their Google Calendar, with the reference and the place.'
  } catch (e) {
    if (e instanceof GoogleError && e.status === 409) return 'It is already in their Google Calendar.'
    return `It could not be added to their calendar (${String(e instanceof Error ? e.message : e).slice(0, 120)}).`
  }
}

interface Plan {
  key: string
  kind: 'anticipate' | 'reminder' | 'watch'
  title: string
  at: Date
  instructions: string
}

/** What follows a flight: check-in when it opens, when to leave, and its status on the day. */
function flightPlans(user: User, b: Booking, start: Date, now: Date): { plans: Plan[]; said: string[]; open: boolean } {
  const tz = user.timeZone
  const fmt = (d: Date) => d.toLocaleString('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const name = b.flight?.trim() || b.title
  const id = slug(`${name}-${start.toISOString().slice(0, 10)}`)
  const what = `${b.title}${b.for ? ` for ${b.for}` : ''}${b.reference ? ` (PNR ${b.reference})` : ''}, departing ${fmt(start)} their time${b.location ? ` from ${b.location}` : ''}`
  const plans: Plan[] = []
  const said: string[] = []
  // Web check-in: when it opens, in their daytime unless that would be too late to be useful.
  const opens = b.checkin_opens ? when(b.checkin_opens, tz) : new Date(start.getTime() - 24 * HOUR)
  const open = opens.getTime() <= now.getTime()
  if (!open) {
    const morning = nextMorning(opens, tz)
    const at = morning && morning.getTime() < start.getTime() - 4 * HOUR ? morning : opens
    plans.push({
      key: `checkin-${id}`,
      kind: 'anticipate',
      title: `Check in for ${name}`,
      at,
      instructions: `Web check-in has opened for ${what}. Offer in one short message to check ${b.for ? `${b.for} in` : 'them in'} and send the boarding pass, choosing the seat their travel profile in the vault prefers (a free seat unless they say otherwise). Ask; don't act until they say yes. If they were already checked in, say nothing.`,
    })
    said.push(`the check-in offer when it opens (${fmt(at)})`)
  }
  // When to leave: early enough to plan the ride, and never in the night (an early flight is the evening before).
  const lead = b.international ? 5 : 4
  let leave = new Date(start.getTime() - lead * HOUR)
  if (nextMorning(leave, tz)) leave = eveningBefore(leave, tz)
  if (leave.getTime() > now.getTime()) {
    plans.push({
      key: `leave-${id}`,
      kind: 'reminder',
      title: `When to leave for ${name}`,
      at: leave,
      instructions: `${what}. Work out when ${b.for ? `${b.for} should` : 'they should'} leave to reach the airport ${b.international ? 'three hours' : 'two hours'} before departure, from where they will be (home in what you remember, unless you know otherwise), with the traffic expected at that hour (web_search), and tell them in one short line when to leave, offering to book their usual ride. If a ride is already booked, or you told them today, say nothing.`,
    })
    said.push(`a note on when to leave (${fmt(leave)})`)
  }
  // The flight's status on the day: early, and again close to leaving.
  const looks = [6, 2.5].map((h) => new Date(start.getTime() - h * HOUR)).filter((d) => d.getTime() > now.getTime())
  for (const at of looks) {
    plans.push({
      key: `status-${id}-${at.toISOString()}`,
      kind: 'watch',
      title: `Status of ${name}`,
      at,
      instructions: `Look at the live status of ${what} (web_search "${name} flight status" for today, or a task on the airline's or a flight status site when the search does not say). If it is on time, send nothing and end_turn. If it is delayed by 30 minutes or more, cancelled, or its terminal or gate changed, tell them now in one or two short lines: what changed and the new time. For a cancellation, or a delay that makes them miss a connection or the plans after it, offer to rebook (the airline's free change or the next good flight) and ask for their yes. If it is cancelled, or delayed by over an hour, and it leaves within 3 hours, call them (call_person) as well. Never rebook or pay without their yes. If they already know and it is in hand, say nothing.`,
    })
  }
  if (looks.length) said.push(`a look at its status at ${looks.map(fmt).join(' and ')}`)
  return { plans, said, open }
}

/** Plans each follow-up once: one already planned for this booking (by its key) is left as it is. */
async function plan(userId: string, plans: Plan[]): Promise<void> {
  if (!plans.length) return
  // The person's own schedules, through their index, then by key.
  const have = new Set((await orm().select({ key: sql<string>`${t.schedules.payload}->>'key'` }).from(t.schedules).where(and(eq(t.schedules.userId, userId), inArray(sql`${t.schedules.payload}->>'key'`, plans.map((p) => p.key))))).map((r) => r.key))
  const fresh = plans.filter((p) => !have.has(p.key))
  if (fresh.length) await orm().insert(t.schedules).values(fresh.map((p) => ({ userId, kind: p.kind, title: p.title.slice(0, 120), nextRunAt: p.at, payload: { instructions: p.instructions, key: p.key, deadline: null } })))
}

/** Puts a confirmed booking in the calendar and plans what follows it. Returns what was done, for the agent. */
export async function followThrough(user: User, b: Booking, now = new Date()): Promise<string> {
  if (!BOOKING_KINDS.includes(b.kind)) throw new Error(`kind is one of ${BOOKING_KINDS.join(', ')}.`)
  if (!b.title?.trim()) throw new Error('Give the booking a title.')
  const start = when(b.start, user.timeZone)
  const end = b.end ? when(b.end, user.timeZone) : new Date(start.getTime() + LASTS[b.kind])
  const calendar = await addToCalendar(user, b, start, end.getTime() > start.getTime() ? end : new Date(start.getTime() + LASTS[b.kind]))
  // Kept among what is coming up, so the evening note, the check-ins and the habit planner know of it too.
  const local = start.toLocaleString('en-GB', { timeZone: user.timeZone, dateStyle: 'medium', ...(DATE_ONLY.test(b.start) ? {} : { timeStyle: 'short' }) })
  // Kept with its reference, unless that, or the booking itself, holds a number that identifies someone (a passport
  // number given as a reference): never kept as a note (memory/sensitive.ts).
  const booked = `Booked ${b.kind === 'other' ? '' : `${b.kind} `}${b.title}${b.for ? ` for ${b.for}` : ''}, ${local}`
  const note = b.reference && !identifying(`${booked}, reference ${b.reference}`) ? `${booked}, reference ${b.reference}` : booked
  if (!identifying(note)) await memory.keep(user.id, 'observation', note, 'booking')
  if (b.kind !== 'flight') return `${calendar} Tell them in one line where you say it is booked.`
  const { plans, said, open } = flightPlans(user, b, start, now)
  await plan(user.id, plans)
  return [
    calendar,
    said.length ? `Planned for this flight: ${said.join(', ')}.` : '',
    open ? 'Web check-in is already open: offer to check them in now, with the seat their travel profile prefers.' : '',
    'Tell them in one line that it is in their calendar and that you will watch the flight on the day.',
  ].filter(Boolean).join(' ')
}

/** The tool a task (or the agent, after a booking by phone) calls once a booking is confirmed. */
export function bookingTool(user: User): Tool {
  return {
    name: 'booking_confirmed',
    description: 'Call once a booking is confirmed (the confirmation page or email shows it, or a call confirmed it): a flight, train, bus, hotel, table, doctor\'s visit or other appointment. It puts it in their calendar (no one is invited) and, for a flight, plans the check-in offer, a note on when to leave and status checks on the day. Once per booking, before you finish; calling it again changes nothing.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: [...BOOKING_KINDS] },
        title: { type: 'string', description: 'As they would say it: "Flight AF 1234 Paris to Nice", "Dr Martin, dermatologist", "Dinner at Septime".' },
        start: { type: 'string', description: 'ISO 8601 with the offset of where it happens (2026-12-12T07:40:00+01:00). For a stay, the check-in date (YYYY-MM-DD).' },
        end: { type: 'string', description: 'When it ends, the same way (a stay: the check-out date). Leave out when not known.' },
        location: { type: 'string', description: 'The address, or the airport and terminal.' },
        reference: { type: 'string', description: 'The booking reference or PNR.' },
        details: { type: 'string', description: 'What is worth having beside it: who is going, the seat, what to bring, the cancellation terms. No card or ID numbers.' },
        for: { type: 'string', description: 'Who it is for, when not the person themself (Mum).' },
        flight: { type: 'string', description: 'For a flight, its number ("AF 1234").' },
        checkin_opens: { type: 'string', description: 'For a flight, when web check-in opens (ISO 8601 with offset), from the airline\'s site or confirmation. Most open 24 hours before, Indian domestic flights 48. Leave out when not known.' },
        international: { type: 'boolean' },
      },
      required: ['kind', 'title', 'start'],
      additionalProperties: false,
    },
    run: (i) => followThrough(user, i as unknown as Booking),
  }
}
