// Following through after a booking (as Instinct does): a confirmed booking goes into the person's calendar
// without asking, and a flight gets its check-in offer, a note on when to leave and status checks on the day,
// which offer to rebook when the flight is delayed or cancelled. Google is a stand-in; the model is never asked.
import { calls, hasDb, jsonResponse, on, opts, person, reset, stray, wa, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, memory, questions, tasks, users } from '../src/db/repo.ts'
import { vault } from '../src/vault/vault.ts'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { saveTokens } from '../src/connect/oauth.ts'
import { bookingTool, eventIdOf, followThrough } from '../src/agent/booked.ts'
import { describeEvent } from '../src/agent/context.ts'
import { fireDue } from '../src/worker.ts'
import { PAY_BUTTON, commits, taskInput, taskTools } from '../src/agent/task.ts'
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
    id: eventIdOf(u.id, table as never, new Date('2026-12-18T19:00:00Z')),
    summary: 'Dinner at Septime',
    start: { dateTime: '2026-12-18T19:00:00.000Z', timeZone: 'Europe/Paris' },
    end: { dateTime: '2026-12-18T21:00:00.000Z', timeZone: 'Europe/Paris' },
    location: '80 Rue de Charonne, Paris',
    attendees: undefined,
  })
  assert.match(e.id, /^[a-v0-9]{5,1024}$/, 'an id Google accepts')
  assert.equal(e.description, 'Booking reference SEP-4471\n\nTable for 2. Free to cancel until the day before.\n\nAdded by Impulse when it was booked.')
  // The same booking again (a task resumed, a retry), its time written another way: Google refuses the id, and
  // nothing is added twice.
  assert.match(String(await bookingTool(u).run({ ...table, start: '2026-12-18T19:00:00Z' })), /^It is already in their Google Calendar\./)
  assert.notEqual(eventIdOf(u.id, table as never, new Date('2026-12-21T19:00:00Z')), e.id, 'the return leg on the same reference is its own event')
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
  // A look in the night may still tell them: a delay at 01:40 for a 07:40 flight cannot wait for the morning.
  const { originOf } = await import('../src/agent/turn.ts')
  assert.deepEqual(originOf([due!]), { origin: 'reminder', userScheduled: true })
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

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p))
const browserOpts = { skip: !hasDb ? 'TEST_DATABASE_URL not set' : exe ? false : 'no local Chromium' }

test('a button that books an appointment needs a recorded yes, but the link into the booking pages does not', browserOpts, async () => {
  for (const b of ['Confirm appointment', 'Confirm your visit', 'Confirm the appointment']) assert.ok(PAY_BUTTON.test(b), b)
  for (const b of ['Book an appointment', 'Schedule an appointment', 'Request appointment', 'Find an appointment', 'Appointment details']) assert.ok(!PAY_BUTTON.test(b), b)
  const browser = await chromium.launch({ executablePath: exe!, headless: true })
  try {
    const page = await browser.newPage()
    // A clinic's home page: the way in to its booking pages, with no form to commit.
    await page.setContent('<a href="#book" id="in">Book an appointment</a> <button id="sched">Schedule an appointment</button> <a id="req">Request appointment</a>')
    for (const id of ['#in', '#sched', '#req']) assert.equal(await commits((await page.locator(id).innerText()).trim(), page.locator(id)), false, id)
    // The last step: the patient's contact details are asked, so the same words book.
    await page.setContent('<form><input type="email" name="email"><button id="sched">Schedule an appointment</button><button id="req">Request appointment</button><button id="book">Book this visit</button></form>')
    for (const id of ['#sched', '#req', '#book']) assert.equal(await commits((await page.locator(id).innerText()).trim(), page.locator(id)), true, id)
  } finally {
    await browser.close()
  }
})

test("a doctor's visit for Mum uses her details and insurance from the vault, asks before booking, and goes in the calendar", browserOpts, async () => {
  const { u: who } = await person({ timeZone: 'America/New_York' })
  await identities.upsert(who.id, 'whatsapp', who.phone)
  // They wrote a moment ago, so WhatsApp lets Impulse answer.
  await q(`UPDATE users SET last_user_msg_at = now() WHERE id = $1`, [who.id])
  const u = (await users.byId(who.id))!
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  const made = calendar()
  const mum = await vault.add(u.id, 'personal', 'Mum', { name: 'Asha Rao', date_of_birth: '1958-03-02' })
  const cover = await vault.add(u.id, 'insurance', 'Mum', { provider: 'Aetna', plan: 'Choice POS II', member_id: 'W123456789', group_number: 'G-77' })
  const task = await tasks.create(u.id, 'Book a dermatologist for Mum', 'in-1', 'whatsapp', 'Book Mum the earliest in-network dermatologist at Lakeside Health.')
  const browser = await chromium.launch({ executablePath: exe!, headless: true })
  try {
    const page = await browser.newPage()
    await page.setContent(`<html><head><title>Book Dr Elena Rossi</title></head><body><form onsubmit="event.preventDefault(); document.title='BOOKED'">
      <p>Dr Elena Rossi, dermatologist. In network for Aetna and Cigna. No charge to book.</p>
      <label>Patient's full name <input id="patient"></label><label>Date of birth <input id="dob"></label>
      <label>Insurer <select id="insurer"><option>Choose</option><option>Aetna</option><option>Cigna</option></select></label>
      <label>Member ID <input id="member"></label><label>Group number <input id="group"></label>
      <button id="confirm">Confirm appointment</button></form></body></html>`)
    const session = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true } as unknown as BrowserSession
    const state = { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false }
    const tools = Object.fromEntries((await taskTools(u, task, session, state as never)).map((t) => [t.name, t]))
    const shown: string[] = [await taskInput(u, task)]
    // Her insurer and plan are read (to find a doctor in her network); her member and group numbers are only filled.
    assert.match(shown[0]!, new RegExp(`- ${cover.id}: \\[insurance\\] Mum \\(Aetna · Choice POS II\\); fields: member_id, group_number`))
    assert.match(shown[0]!, new RegExp(`- ${mum.id}: \\[personal\\] Mum; fields: name, date_of_birth`))
    shown.push(String(await tools.fill_from_vault!.run({ target: '#patient', item_id: mum.id, field: 'name' })))
    shown.push(String(await tools.fill_from_vault!.run({ target: '#dob', item_id: mum.id, field: 'date_of_birth' })))
    shown.push(String(await tools.browser_select!.run({ target: '#insurer', option: 'Aetna' })))
    shown.push(String(await tools.fill_from_vault!.run({ target: '#member', item_id: cover.id, field: 'member_id' })))
    shown.push(String(await tools.fill_from_vault!.run({ target: '#group', item_id: cover.id, field: 'group_number' })))
    await assert.rejects(tools.browser_click!.run({ target: '#confirm' }), /request_purchase_approval/, 'the booking button is held back')
    // Nothing to pay, so the yes is a plain one: what, where, when, and that nothing is charged.
    const asked = String(await tools.request_purchase_approval!.run({ item: 'Dermatology visit with Dr Elena Rossi, for Mum', seller: 'Lakeside Health Clinic', total: 'Nothing now', payment: 'nothing_now', terms: 'Thu 10 Dec at 10:30. Free to cancel up to 24 hours before' }))
    shown.push(asked)
    assert.equal(wa.transcript(u.phone).at(-1), 'Ready to book\nDermatology visit with Dr Elena Rossi, for Mum\nFrom Lakeside Health Clinic\nThu 10 Dec at 10:30. Free to cancel up to 24 hours before.\nTotal Nothing now\n\nNothing is charged now. Reply 👍 to book it.')
    const qid = asked.match(/Approval ([0-9a-f-]{36})/)![1]!
    await assert.rejects(tools.place_order!.run({ approval_id: qid, target: '#confirm' }), /has not approved/)
    assert.equal(await page.title(), 'Book Dr Elena Rossi', 'not booked before the yes')
    await questions.answer(qid, true)
    shown.push(String(await tools.place_order!.run({ approval_id: qid, target: '#confirm' })))
    assert.equal(await page.title(), 'BOOKED')
    assert.deepEqual(await page.evaluate(() => ['#patient', '#dob', '#member', '#group'].map((s) => (document.querySelector(s) as HTMLInputElement).value)), ['Asha Rao', '1958-03-02', 'W123456789', 'G-77'])
    shown.push(String(await tools.booking_confirmed!.run({ kind: 'doctor', title: 'Dr Elena Rossi, dermatologist', for: 'Mum', start: '2026-12-10T10:30:00-05:00', location: 'Lakeside Health Clinic, 12 Lake Road', reference: 'LHC-4100', details: 'Bring her insurance card. Free to cancel up to 24 hours before.' })))
    const [e] = [...made.values()]
    assert.deepEqual([e!.summary, e!.start.dateTime, e!.location], ['Dr Elena Rossi, dermatologist (for Mum)', '2026-12-10T15:30:00.000Z', 'Lakeside Health Clinic, 12 Lake Road'])
    const all = shown.join('\n')
    for (const secret of ['W123456789', 'G-77', 'Asha Rao', '1958-03-02']) assert.ok(!all.includes(secret), `${secret} never reaches the model`)
  } finally {
    await browser.close()
  }
})

test('a routine is offered with nothing dated behind it only now and then: once a fortnight each, one a day at most', opts, async () => {
  const { u } = await person({ timeZone: 'Asia/Kolkata' })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  // Something on the calendar, so the planner runs at all.
  calendar().set('e1', { id: 'e1', summary: 'Dentist', start: { dateTime: '2026-12-07T10:00:00+05:30' } })
  await memory.add(u.id, 'pattern', 'Reorders milk and bread on Sunday mornings (evidence: 4 Sundays; confidence high)', 'sunday-milk')
  await memory.add(u.id, 'pattern', 'Buys fruit on Wednesdays (evidence: 4 Wednesdays; confidence high)', 'wednesday-fruit')
  const offer = (key: string, at: string, habit: string | null) => ({ key, at, offer: `Offer ${key}`, deadline: null, mode: 'ask', habit })
  const plan = async (now: Date, offers: unknown[]) => {
    const model = new ScriptedModel([], [{ offers }]).install()
    try {
      const made = await anticipate(u.id, now)
      model.done()
      return made.map((o) => o.key)
    } finally {
      uninstall()
    }
  }
  const day1 = new Date('2026-12-06T09:00:00+05:30')
  assert.deepEqual(await plan(day1, [
    offer('milk-1', '2026-12-06T10:00:00+05:30', 'sunday-milk'),
    // A second routine on the same day waits: one such offer a day at most.
    offer('fruit-1', '2026-12-06T11:00:00+05:30', 'wednesday-fruit'),
    // Not a routine that is kept (a guess, or an occasional purchase): never offered.
    offer('snacks-1', '2026-12-06T22:00:00+05:30', 'late-night-snacks'),
  ]), ['milk-1'])
  await q(`UPDATE schedules SET last_run_at = next_run_at, active = false WHERE user_id = $1`, [u.id])
  // A week later the same routine is not offered again; another one now is.
  assert.deepEqual(await plan(new Date('2026-12-13T09:00:00+05:30'), [
    offer('milk-2', '2026-12-13T10:00:00+05:30', 'sunday-milk'),
    offer('fruit-2', '2026-12-13T11:00:00+05:30', 'wednesday-fruit'),
  ]), ['fruit-2'])
  await q(`UPDATE schedules SET last_run_at = next_run_at, active = false WHERE user_id = $1`, [u.id])
  // A fortnight after it was last raised, it may come up once more.
  assert.deepEqual(await plan(new Date('2026-12-20T12:00:00+05:30'), [offer('milk-3', '2026-12-20T13:00:00+05:30', 'sunday-milk')]), ['milk-3'])
})
