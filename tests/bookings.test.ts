// Following through after a booking (as Instinct does): a confirmed booking goes into the person's calendar
// without asking, and a flight gets its check-in offer, a note on when to leave and status checks on the day,
// which offer to rebook when the flight is delayed or cancelled. Google is a stand-in; the model is never asked.
import { calls, hasDb, jsonResponse, on, opts, person, reset, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, memory, tasks } from '../src/db/repo.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { bookingTool, eventIdOf, followThrough } from '../src/agent/booked.ts'
import { describeEvent } from '../src/agent/context.ts'
import { fireDue } from '../src/worker.ts'
import { taskTools } from '../src/agent/task.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { anticipate } from '../src/memory/patterns.ts'
import type { BrowserSession } from '../src/agent/browser.ts'
import '../src/routes.ts'

const HOUR = 3600_000

beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  if (hasDb) await closeDb()
})

/** A Google Calendar that keeps the events it is given, and refuses an id it already has, as Google does. */
function calendar() {
  const made = new Map<string, Record<string, any>>()
  on('https://www.googleapis.com/calendar/v3/calendars/primary/events', async (req) => {
    if (req.method !== 'POST') return jsonResponse({ items: [...made.values()] })
    const e = JSON.parse(await req.text())
    if (made.has(e.id)) return jsonResponse({ error: { code: 409, message: 'The requested identifier already exists.' } }, 409)
    made.set(e.id, e)
    return jsonResponse({ ...e, htmlLink: `https://calendar.example/${e.id}` })
  })
  return made
}

const posts = () => calls.filter((c) => c.method === 'POST' && c.url.includes('/calendar/v3/'))

test('a confirmed booking goes into the calendar without asking, once, with its reference and place, and invites no one', opts, async () => {
  const { u } = await person({ timeZone: 'Europe/Paris' })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  const made = calendar()
  const table = { kind: 'restaurant', title: 'Dinner at Septime', start: '2026-12-18T20:00:00+01:00', location: '80 Rue de Charonne, Paris', reference: 'SEP-4471', details: 'Table for 2. Free to cancel until the day before.' }
  const said = String(await bookingTool(u).run(table))
  assert.match(said, /^Added to their Google Calendar, with the reference and the place\. Tell them in one line/)
  const [post] = posts()
  assert.match(post!.url, /\?sendUpdates=none$/, 'no one hears of it from Impulse')
  const e = JSON.parse(post!.body)
  assert.deepEqual({ id: e.id, summary: e.summary, start: e.start, end: e.end, location: e.location, attendees: e.attendees }, {
    id: eventIdOf(u.id, table as never),
    summary: 'Dinner at Septime',
    start: { dateTime: '2026-12-18T19:00:00.000Z', timeZone: 'Europe/Paris' },
    end: { dateTime: '2026-12-18T21:00:00.000Z', timeZone: 'Europe/Paris' },
    location: '80 Rue de Charonne, Paris',
    attendees: undefined,
  })
  assert.match(e.id, /^[a-v0-9]{5,1024}$/, 'an id Google accepts')
  assert.equal(e.description, 'Booking reference SEP-4471\n\nTable for 2. Free to cancel until the day before.\n\nAdded by Impulse when it was booked.')
  // The same booking again (a task resumed, a retry): Google refuses the id, and nothing is added twice.
  assert.match(String(await bookingTool(u).run(table)), /^It is already in their Google Calendar\./)
  assert.equal(made.size, 1)
  assert.deepEqual((await memory.observations(u.id, 10)).map((o) => o.text), ['Booked restaurant Dinner at Septime, 18 Dec 2026, 20:00, reference SEP-4471'], 'kept once among what is coming up')
  // For someone else, the event says so; a stay is a span of days.
  await bookingTool(u).run({ kind: 'hotel', title: 'Hotel Le Bristol', start: '2026-12-20', end: '2026-12-23', for: 'Mum', reference: 'HB-1' })
  const stay = JSON.parse(posts().at(-1)!.body)
  assert.deepEqual([stay.summary, stay.start, stay.end], ['Hotel Le Bristol (for Mum)', { date: '2026-12-20' }, { date: '2026-12-23' }])
})

test('with no calendar connected nothing is sent anywhere, and the agent is told to offer it once', opts, async () => {
  const { u } = await person()
  const said = String(await followThrough(u, { kind: 'doctor', title: 'Dr Martin, dermatologist', start: '2026-12-18 10:30' }))
  assert.match(said, /not connected, so it was not added to a calendar\. If they would like bookings to go in by themselves, offer once to connect it\./)
  assert.equal(calls.length, 0)
  assert.match((await memory.observations(u.id, 1))[0]!.text, /^Booked doctor Dr Martin, dermatologist, 18 Dec 2026, 10:30$/, 'a time without an offset is in their time zone')
  await assert.rejects(followThrough(u, { kind: 'doctor', title: 'Dr Martin', start: 'next Tuesday' }), /is not a time/)
  await assert.rejects(followThrough(u, { kind: 'spa' as never, title: 'x', start: '2026-12-18' }), /kind is one of/)
  // A calendar that fails says so, and the rest still happens.
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  on('https://www.googleapis.com/calendar/v3/', () => jsonResponse({ error: { message: 'Calendar usage limits exceeded.' } }, 403))
  assert.match(String(await followThrough(u, { kind: 'train', title: 'Eurostar 9014', start: '2026-12-19T08:01:00+01:00' })), /^It could not be added to their calendar \(Google 403: Calendar usage limits exceeded\.\)/)
})

test('a booked flight plans the check-in offer, when to leave and status checks on the day, each once', opts, async () => {
  const { u } = await person({ timeZone: 'Europe/Paris' })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  calendar()
  const now = new Date('2026-12-08T10:00:00+01:00')
  const flight = { kind: 'flight' as const, title: 'Flight AF 1234 Paris to Nice', flight: 'AF 1234', start: '2026-12-12T07:40:00+01:00', location: 'Paris Orly, terminal 2', reference: 'X7QK2P' }
  const said = await followThrough(u, flight, now)
  assert.match(said, /^Added to their Google Calendar, with the reference and the place\. Planned for this flight: the check-in offer when it opens \(Fri 11 Dec, 08:30\), a note on when to leave \(Fri 11 Dec, 20:45\), a look at its status at Sat 12 Dec, 01:40 and Sat 12 Dec, 05:10\. Tell them in one line that it is in their calendar and that you will watch the flight on the day\.$/)
  const planned = await q<{ kind: string; title: string; next_run_at: Date; payload: { key: string; instructions: string } }>(`SELECT kind, title, next_run_at, payload FROM schedules WHERE user_id = $1 ORDER BY next_run_at`, [u.id])
  assert.deepEqual(planned.map((s) => [s.kind, s.title, s.next_run_at.toISOString()]), [
    // Check-in opens at 07:40 the day before, in the night, so the offer waits for the morning.
    ['anticipate', 'Check in for AF 1234', '2026-12-11T07:30:00.000Z'],
    // Leaving four hours before a 07:40 flight is the middle of the night, so they hear the evening before.
    ['reminder', 'When to leave for AF 1234', '2026-12-11T19:45:00.000Z'],
    ['watch', 'Status of AF 1234', '2026-12-12T00:40:00.000Z'],
    ['watch', 'Status of AF 1234', '2026-12-12T04:10:00.000Z'],
  ])
  assert.match(planned[0]!.payload.instructions, /^Web check-in has opened for Flight AF 1234 Paris to Nice \(PNR X7QK2P\), departing Sat 12 Dec, 07:40 their time from Paris Orly, terminal 2\. Offer .* choosing the seat their travel profile in the vault prefers .* Ask; don't act until they say yes\./)
  assert.match(planned[1]!.payload.instructions, /two hours before departure/)
  // The habit planner sees the check-in as planned, so it does not offer it a second time.
  const model = new ScriptedModel([], [{ offers: [] }]).install()
  await anticipate(u.id, now)
  model.done()
  assert.match(String(model.decisions[0]!.messages[0]!.content), new RegExp(`Already planned offers: ${planned[0]!.payload.key}`))
  // Told twice of the same flight, nothing more is planned.
  await followThrough(u, flight, now)
  assert.equal((await q(`SELECT 1 FROM schedules WHERE user_id = $1`, [u.id])).length, 4)
})

test('a flight booked inside its check-in window is offered check-in at once; an international one leaves earlier', opts, async () => {
  const { u } = await person({ timeZone: 'Asia/Kolkata' })
  const now = new Date('2026-12-08T10:00:00+05:30')
  const said = await followThrough(u, { kind: 'flight', title: 'Flight AI 101 Delhi to New York', flight: 'AI 101', start: '2026-12-09T09:00:00+05:30', checkin_opens: '2026-12-07T09:00:00+05:30', international: true }, now)
  assert.match(said, /Web check-in is already open: offer to check them in now, with the seat their travel profile prefers\./)
  const planned = await q<{ kind: string; next_run_at: Date; payload: { instructions: string } }>(`SELECT kind, next_run_at, payload FROM schedules WHERE user_id = $1 ORDER BY next_run_at`, [u.id])
  // Five hours before a 09:00 flight is 04:00, so the note comes at 20:45 the evening before.
  assert.deepEqual(planned.map((s) => [s.kind, s.next_run_at.toISOString()]), [['reminder', '2026-12-08T15:15:00.000Z'], ['watch', '2026-12-08T21:30:00.000Z'], ['watch', '2026-12-09T01:00:00.000Z']])
  assert.match(planned.find((s) => s.kind === 'reminder')!.payload.instructions, /three hours before departure/)
})

test('a delay found on the day is told at once with an offer to rebook, and a call when it is close', opts, async () => {
  const { u } = await person({ timeZone: 'Europe/Paris' })
  const now = new Date('2026-12-08T10:00:00+01:00')
  await followThrough(u, { kind: 'flight', title: 'Flight AF 1234 Paris to Nice', flight: 'AF 1234', start: '2026-12-12T07:40:00+01:00', reference: 'X7QK2P' }, now)
  const [watch] = await q<{ id: string; next_run_at: Date }>(`SELECT id, next_run_at FROM schedules WHERE user_id = $1 AND kind = 'watch' ORDER BY next_run_at LIMIT 1`, [u.id])
  assert.equal(await fireDue([watch!.id], new Date(watch!.next_run_at.getTime() + 1000)), 1)
  const [due] = (await events.take(u.id)).filter((e) => e.kind === 'timer')
  const shown = describeEvent(due!, 'Europe/Paris')
  assert.match(shown, /Scheduled watch "Status of AF 1234" is due/)
  assert.match(shown, /Look at the live status of Flight AF 1234 Paris to Nice \(PNR X7QK2P\), departing Sat 12 Dec, 07:40 their time/)
  assert.match(shown, /If it is on time, send nothing and end_turn\./, 'silent when nothing changed')
  assert.match(shown, /delayed by 30 minutes or more, cancelled, or its terminal or gate changed, tell them now/)
  assert.match(shown, /offer to rebook \(the airline's free change or the next good flight\) and ask for their yes/)
  assert.match(shown, /leaves within 3 hours, call them \(call_person\)/)
  assert.match(shown, /Never rebook or pay without their yes\./)
})

test('tasks and the agent both have the tool, so a booking made by phone is followed through too', opts, async () => {
  const { u } = await person()
  const task = await tasks.create(u.id, 'Book a table', null, 'whatsapp', 'x')
  const session = { page: async () => { throw new Error('no page') }, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: false } as unknown as BrowserSession
  const names = (await taskTools(u, task, session, { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false } as never)).map((t) => t.name)
  assert.ok(names.includes('booking_confirmed'))
  const { mainToolsFor } = await import('../src/agent/turn.ts')
  assert.ok((await mainToolsFor(u, { ended: false, channel: 'whatsapp', origin: 'reply', sent: 0 } as never)).tools.some((t) => t.name === 'booking_confirmed'))
})
