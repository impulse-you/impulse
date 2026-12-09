import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cronProblem, describeCron, nextRun, parseCron } from './cron.ts'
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
  // A deadline from their mail is planned by Impulse too, and is said as what it is, not as a guess from habit.
  assert.deepEqual([s('anticipate', null, at, { from: 'mail' }).label, s('anticipate', null, at, { from: 'mail' }).detail, s('anticipate', null, at, { from: 'mail' }).byImpulse], ['Deadline', 'Once, Mon 7 Dec at 07:30. Impulse planned this from a notice in your mail.', true])
  assert.equal(s('something_new', null, at).label, 'Scheduled')
  for (const v of [s('reminder', null, at), s('cron', '30 7 * * 1-5', at), s('place', null, null), s('anticipate', null, at), s('anticipate', null, at, { from: 'mail' })]) assert.doesNotMatch(v.detail.replace(/\d\d:\d\d/g, ''), /[:;—]/, 'no colons (other than in a time), semicolons or em dashes')
})

/** Every time `expr` fires in `zone` from `from` (exclusive) to `to`, as each firing hands the next search its own moment. */
function runs(expr: string, zone: string, from: string, to: string): string[] {
  const out: string[] = []
  for (let at = nextRun(expr, zone, new Date(from)); at && at < new Date(to); at = nextRun(expr, zone, at)) out.push(at.toISOString().slice(0, 16))
  return out
}

test('finding the next run never holds up the process, even for a time that comes once a year or never', () => {
  // Searched minute by minute, a time that can never come took about 4 s, and a yearly one a quarter of a second,
  // with every reply and call on the copy waiting behind it.
  const cases = [['0 0 31 2 *', 'UTC'], ['0 9 5 3 *', 'Asia/Kolkata'], ['0 9 29 2 *', 'America/New_York'], ['*/5 * 31 12 *', 'Australia/Lord_Howe'], ['0 0 * * *', 'America/Santiago']]
  // Each zone's formatter is made once per process; that is not what is timed.
  for (const [, zone] of cases) nextRun('0 0 * * *', zone!, new Date('2026-03-06T00:00:00Z'))
  for (const [expr, zone] of cases) {
    const t = performance.now()
    nextRun(expr!, zone!, new Date('2026-03-06T00:00:00Z'))
    const ms = performance.now() - t
    assert.ok(ms < 50, `${expr} in ${zone} took ${Math.round(ms)} ms`)
  }
  assert.equal(nextRun('0 9 5 3 *', 'Asia/Kolkata', new Date('2026-03-06T00:00:00Z'))!.toISOString(), '2027-03-05T03:30:00.000Z')
  assert.equal(nextRun('0 0 31 2 *', 'UTC', new Date('2026-03-06T00:00:00Z')), undefined)
})

test('a reminder on 29 February comes back every leap year and is never switched off', () => {
  assert.equal(nextRun('0 9 29 2 *', 'America/New_York', new Date('2028-02-29T14:00:00Z'))!.toISOString(), '2032-02-29T14:00:00.000Z')
  // Every hour of that day: a search that ran out after a year of minutes switched it off after 2028.
  assert.equal(nextRun('0 * 29 2 *', 'UTC', new Date('2028-02-29T23:00:00Z'))!.toISOString(), '2032-02-29T00:00:00.000Z')
  assert.equal(nextRun('*/30 9-17 29 2 *', 'Asia/Kolkata', new Date('2028-02-29T12:00:00Z'))!.toISOString(), '2032-02-29T03:30:00.000Z')
  // 2100 is not a leap year, so from 2096 the next is 2104: eight years on.
  assert.equal(nextRun('0 9 29 2 *', 'UTC', new Date('2096-03-01T00:00:00Z'))!.toISOString(), '2104-02-29T09:00:00.000Z')
})

test('a repeating time that can never come is refused when it is set, with the reason', () => {
  assert.match(cronProblem('0 0 31 2 *')!, /never comes/)
  assert.match(cronProblem('0 0 30 2 *')!, /never comes/)
  assert.match(cronProblem('0 9 31 4,6,9,11 *')!, /never comes/)
  assert.match(cronProblem('0 25 * * *')!, /never comes/)
  assert.match(cronProblem('0 9 *')!, /5 fields/)
  assert.match(cronProblem('0 x * * *')!, /not a valid/)
  for (const ok of ['0 9 29 2 *', '0 0 31 * *', '0 0 31 2 1', '30 7 * * 1-5', '*/15 * * * *']) assert.equal(cronProblem(ok), undefined, ok)
})

test('the schedule tool refuses a repeating time that never comes, saying why, and sets nothing', async () => {
  const { mainTools } = await import('../agent/tools.ts')
  const user = { id: 'u-never', timeZone: 'Asia/Kolkata' } as Parameters<typeof mainTools>[0]
  const schedule = mainTools(user, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'schedule')!
  await assert.rejects(schedule.run({ kind: 'cron', title: 'Rent', instructions: 'Remind them', cron: '0 9 31 2 *' }), /never comes/)
})

test('a time of day in the hour that repeats when clocks go back fires once, in every zone', () => {
  assert.deepEqual(runs('30 1 * * *', 'America/New_York', '2026-10-31T12:00Z', '2026-11-02T12:00Z'), ['2026-11-01T05:30', '2026-11-02T06:30'])
  assert.deepEqual(runs('30 1 * * *', 'Europe/London', '2026-10-24T12:00Z', '2026-10-26T12:00Z'), ['2026-10-25T00:30', '2026-10-26T01:30'])
  assert.deepEqual(runs('30 2 * * *', 'Australia/Sydney', '2026-04-04T00:00Z', '2026-04-05T23:00Z'), ['2026-04-04T15:30', '2026-04-05T16:30'])
  // Lord Howe moves its clocks by half an hour.
  assert.deepEqual(runs('45 1 * * *', 'Australia/Lord_Howe', '2026-04-04T00:00Z', '2026-04-05T23:00Z'), ['2026-04-04T14:45', '2026-04-05T15:15'])
  // Santiago and Cairo go back at midnight, so it is the evening before that comes twice.
  assert.deepEqual(runs('30 23 * * *', 'America/Santiago', '2026-04-04T12:00Z', '2026-04-06T12:00Z'), ['2026-04-05T02:30', '2026-04-06T03:30'])
  assert.deepEqual(runs('30 23 * * *', 'Africa/Cairo', '2026-10-29T00:00Z', '2026-10-31T00:00Z'), ['2026-10-29T20:30', '2026-10-30T21:30'])
  // A copy that fires it late, still inside the repeated hour, is not handed the second one.
  assert.equal(nextRun('30 1 * * *', 'America/New_York', new Date('2026-11-01T05:50:00Z'))!.toISOString(), '2026-11-02T06:30:00.000Z')
})

test('a time of day that the clocks skip when they go forward fires once, just after the change', () => {
  assert.deepEqual(runs('30 2 * * *', 'America/New_York', '2026-03-07T12:00Z', '2026-03-09T12:00Z'), ['2026-03-08T07:30', '2026-03-09T06:30'])
  assert.deepEqual(runs('30 1 * * *', 'Europe/London', '2026-03-28T12:00Z', '2026-03-30T12:00Z'), ['2026-03-29T01:30', '2026-03-30T00:30'])
  assert.deepEqual(runs('30 2 * * *', 'Australia/Sydney', '2026-10-02T12:00Z', '2026-10-04T12:00Z'), ['2026-10-02T16:30', '2026-10-03T16:30'])
  assert.deepEqual(runs('15 2 * * *', 'Australia/Lord_Howe', '2026-10-02T12:00Z', '2026-10-04T12:00Z'), ['2026-10-02T15:45', '2026-10-03T15:45'])
  // Santiago and Cairo skip midnight itself.
  assert.deepEqual(runs('0 0 * * *', 'America/Santiago', '2026-09-05T00:00Z', '2026-09-07T12:00Z'), ['2026-09-05T04:00', '2026-09-06T04:00', '2026-09-07T03:00'])
  assert.deepEqual(runs('0 0 * * *', 'Africa/Cairo', '2026-04-22T12:00Z', '2026-04-24T23:00Z'), ['2026-04-22T22:00', '2026-04-23T22:00', '2026-04-24T21:00'])
  // India keeps one time all year.
  assert.deepEqual(runs('30 2 * * *', 'Asia/Kolkata', '2026-03-07T12:00Z', '2026-03-09T12:00Z'), ['2026-03-07T21:00', '2026-03-08T21:00'])
})

test('something that runs every hour or more often keeps to real time through both changes', () => {
  // Clocks go back: the repeated hour has its runs too, so a watch is never an hour and a quarter apart.
  assert.deepEqual(runs('0 * * * *', 'America/New_York', '2026-11-01T04:30Z', '2026-11-01T08:30Z'), ['2026-11-01T05:00', '2026-11-01T06:00', '2026-11-01T07:00', '2026-11-01T08:00'])
  assert.deepEqual(runs('*/30 * * * *', 'Europe/London', '2026-10-25T00:10Z', '2026-10-25T02:10Z'), ['2026-10-25T00:30', '2026-10-25T01:00', '2026-10-25T01:30', '2026-10-25T02:00'])
  // Clocks go forward: the skipped hour does not fire twice at the change.
  assert.deepEqual(runs('0 * * * *', 'America/New_York', '2026-03-08T05:30Z', '2026-03-08T08:30Z'), ['2026-03-08T06:00', '2026-03-08T07:00', '2026-03-08T08:00'])
})
