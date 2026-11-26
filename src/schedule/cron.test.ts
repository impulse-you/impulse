import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextRun, parseCron } from './cron.ts'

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
