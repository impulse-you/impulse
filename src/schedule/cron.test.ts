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
  assert.equal(s('something_new', null, at).label, 'Scheduled')
  for (const v of [s('reminder', null, at), s('cron', '30 7 * * 1-5', at), s('place', null, null), s('anticipate', null, at)]) assert.doesNotMatch(v.detail.replace(/\d\d:\d\d/g, ''), /[:;—]/, 'no colons (other than in a time), semicolons or em dashes')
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
  for (const [expr, zone] of [['0 0 31 2 *', 'UTC'], ['0 9 5 3 *', 'Asia/Kolkata'], ['0 9 29 2 *', 'America/New_York'], ['*/5 * 31 12 *', 'Australia/Lord_Howe'], ['0 0 * * *', 'America/Santiago']]) {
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
