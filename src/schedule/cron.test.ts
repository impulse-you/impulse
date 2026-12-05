import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeCron, nextRun, parseCron } from './cron.ts'
import { scheduleView } from './list.ts'

test('cron runs in the user\'s time zone: 7:15pm IST is 13:45 UTC (R9.2)', () => {
  const n = nextRun('15 19 * * *', 'Asia/Kolkata', new Date('2026-11-26T10:00:00Z'))!
  assert.equal(n.toISOString(), '2026-11-26T13:45:00.000Z')
  const tomorrow = nextRun('15 19 * * *', 'Asia/Kolkata', n)!
  assert.equal(tomorrow.toISOString(), '2026-11-27T13:45:00.000Z')
})

test('weekdays, steps and lists', () => {
  // Friday 2026-11-27; next Monday 08:00 in New York is 13:00 UTC on the 30th.
  assert.equal(nextRun('0 8 * * 1', 'America/New_York', new Date('2026-11-27T12:00:00Z'))!.toISOString(), '2026-11-30T13:00:00.000Z')
  assert.deepEqual([...parseCron('*/20 9-10 1,15 * *').minute], [0, 20, 40])
  assert.throws(() => parseCron('* * *'))
})

test('how often a schedule repeats, in words; anything unusual is said plainly rather than guessed', () => {
  const said = (e: string) => describeCron(e)
  assert.equal(said('30 7 * * 1-5'), 'Every weekday at 07:30')
  assert.equal(said('15 19 * * *'), 'Every day at 19:15')
  assert.equal(said('0 9,18 * * *'), 'Every day at 09:00 and 18:00')
  assert.equal(said('0 9 * * 1,3,5'), 'Every Monday, Wednesday and Friday at 09:00')
  assert.equal(said('0 10 * * 0,6'), 'Every Saturday and Sunday at 10:00')
  assert.equal(said('0 10 * * 7'), 'Every Sunday at 10:00')
  assert.equal(said('0 10 1 * *'), 'On the 1st of every month at 10:00')
  assert.equal(said('0 10 22 * *'), 'On the 22nd of every month at 10:00')
  assert.equal(said('0 9 5 3 *'), 'Every year on 5 March at 09:00')
  assert.equal(said('*/30 * * * *'), 'Every 30 minutes')
  assert.equal(said('0 */2 * * *'), 'Every 2 hours')
  assert.equal(said('0 * * * *'), 'Every hour')
  assert.equal(said('0 9 1-7 * 1'), 'Repeats on a set schedule', 'the first Monday is not "every Monday"')
  assert.equal(said('0 8 * 1-3 *'), 'Repeats on a set schedule')
  assert.equal(said('not a cron'), undefined)
})

test('a schedule in words: one-offs, routines, places and offers Impulse planned itself', () => {
  const tz = 'Asia/Kolkata'
  const at = new Date('2026-12-07T02:00:00Z')
  const s = (kind: string, cron: string | null, nextRunAt: Date | null, payload: unknown = {}) => scheduleView({ id: 'x', kind, title: 'T', cron, nextRunAt, payload }, tz)
  assert.equal(s('reminder', null, at).detail, 'Once, Mon 7 Dec at 07:30.')
  assert.equal(s('cron', '30 7 * * 1-5', at).detail, 'Every weekday at 07:30. Next Mon 7 Dec at 07:30.')
  assert.equal(s('place', null, null, { on: 'leave' }).detail, 'Each time you leave, from the locations you share.')
  assert.deepEqual([s('anticipate', null, at).label, s('anticipate', null, at).detail, s('anticipate', null, at).byImpulse], ['Offer', 'Once, Mon 7 Dec at 07:30. Impulse planned this from your habits.', true])
  assert.equal(s('something_new', null, at).label, 'Scheduled')
  for (const v of [s('reminder', null, at), s('cron', '30 7 * * 1-5', at), s('place', null, null), s('anticipate', null, at)]) assert.doesNotMatch(v.detail.replace(/\d\d:\d\d/g, ''), /[:;—]/, 'no colons (other than in a time), semicolons or em dashes')
})
