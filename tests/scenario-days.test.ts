// tests/scenarios/days.ts: the acceptance scenarios once carried the dates of the week they were written in (a
// flight on Fri 4 Dec, a fee due Saturday 5 Dec) and people on India's clock. A week later every date was past, and
// Impulse rightly would not book a flight that had left. A run after 22:00 in India met the quiet hours, and what
// Impulse starts itself waited for a morning the run never saw. Neither can depend on when the run happens.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { QUIET_FROM, QUIET_UNTIL, localHour, quietAt } from '../src/agent/policy.ts'
import { awakeZone, coming, day, stamp } from './scenarios/days.ts'

test('at every half hour of a year there is a zone where the day has hours to spare, and it is not quiet there', () => {
  const start = Date.UTC(2026, 0, 1)
  for (let t = start; t < start + 366 * 86_400_000; t += 30 * 60_000) {
    const now = new Date(t)
    const zone = awakeZone(now)
    const h = localHour(now, zone)
    assert.ok(h >= QUIET_UNTIL + 1 && h < QUIET_FROM - 5, `${now.toISOString()}: ${zone} is at ${h}h`)
    assert.equal(quietAt(now, zone), false)
    // Still not quiet four hours on: a full run ends long before the night does.
    assert.equal(quietAt(new Date(t + 4 * 3_600_000), zone), false)
  }
})

test('India is the zone whenever India is awake, as the scenarios are written for someone there', () => {
  assert.equal(awakeZone(new Date('2026-12-11T06:00:00Z')), 'Asia/Kolkata') // 11:30 there
  assert.notEqual(awakeZone(new Date('2026-12-11T17:35:00Z')), 'Asia/Kolkata') // 23:05 there
})

test('a day is counted from today on the zone\'s own calendar, not on UTC\'s', () => {
  // 20:00 UTC on Friday 11 Dec is already Saturday the 12th in Auckland, and still Friday in Los Angeles.
  const now = new Date('2026-12-11T20:00:00Z')
  assert.deepEqual(day(0, 'Pacific/Auckland', now), { iso: '2026-12-12', date: '12 Dec', short: 'Sat 12 Dec', long: 'Saturday 12 Dec', weekday: 'Saturday' })
  assert.deepEqual(day(0, 'America/Los_Angeles', now), { iso: '2026-12-11', date: '11 Dec', short: 'Fri 11 Dec', long: 'Friday 11 Dec', weekday: 'Friday' })
  assert.equal(day(7, 'America/Los_Angeles', now).short, 'Fri 18 Dec')
  assert.equal(day(-3, 'America/Los_Angeles', now).short, 'Tue 8 Dec')
  // Across the end of a month and of a year.
  assert.equal(day(25, 'America/Los_Angeles', now).long, 'Tuesday 5 Jan')
  assert.equal(day(25, 'America/Los_Angeles', now).iso, '2027-01-05')
})

test('the coming Tuesday is the first one far enough ahead, and a word that is no weekday is refused', () => {
  const friday = new Date('2026-12-11T20:00:00Z')
  assert.equal(coming('Tuesday', 2, 'America/Los_Angeles', friday).short, 'Tue 15 Dec')
  // From a Monday, tomorrow is too soon when two days are asked for: the Tuesday after.
  assert.equal(coming('Tuesday', 2, 'America/Los_Angeles', new Date('2026-12-14T20:00:00Z')).short, 'Tue 22 Dec')
  assert.equal(coming('Friday', 0, 'America/Los_Angeles', friday).short, 'Fri 11 Dec')
  assert.throws(() => coming('Someday', 0, 'America/Los_Angeles', friday), /not a day of the week/)
})

test('a time on a day carries the zone\'s own offset on that day', () => {
  assert.equal(stamp('2026-12-15', '15:00', 'Asia/Kolkata'), '2026-12-15T15:00:00+05:30')
  assert.equal(stamp('2026-12-15', '15:00', 'America/Los_Angeles'), '2026-12-15T15:00:00-08:00')
  assert.equal(stamp('2026-07-15', '09:30', 'America/Los_Angeles'), '2026-07-15T09:30:00-07:00')
  assert.equal(stamp('2026-07-15', '09:30', 'Europe/London'), '2026-07-15T09:30:00+01:00')
  assert.equal(stamp('2026-12-15', '09:30', 'Europe/London'), '2026-12-15T09:30:00+00:00')
})
