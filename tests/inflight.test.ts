import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GoogleError, inFlight, pacing, patiently, slowDown } from '../src/connect/google.ts'

test('inFlight keeps at most the limit running and returns results in order', async () => {
  let running = 0, peak = 0
  const items = Array.from({ length: 40 }, (_, i) => i)
  const out = await inFlight(items, 5, async (i) => {
    running++; peak = Math.max(peak, running)
    await new Promise((r) => setTimeout(r, (i * 7) % 13))
    running--
    return i * 2
  })
  assert.equal(peak, 5)
  assert.deepEqual(out, items.map((i) => i * 2))
  assert.deepEqual(await inFlight([], 5, async (x) => x), [])
})

test('a Google request waits and tries again when told to slow down, and gives up at once on a real refusal', async () => {
  const waited: number[] = []
  const real = pacing.wait
  pacing.wait = async (ms) => void waited.push(ms)
  try {
    // Gmail's per-minute limit (the one-year read met it): two refusals, then it goes through.
    let calls = 0
    const out = await patiently(async () => {
      if (++calls <= 2) throw new GoogleError(403, "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user'")
      return 'read'
    })
    assert.equal(out, 'read')
    assert.equal(calls, 3)
    assert.equal(waited.length, 2)
    assert.ok(waited[0]! >= 1600 && waited[0]! <= 2400 && waited[1]! > waited[0]!, 'each wait is longer than the last')
    // A real refusal is not waited on: no access, or not found.
    calls = 0
    await assert.rejects(patiently(async () => { calls++; throw new GoogleError(403, 'Insufficient Permission') }), /Insufficient Permission/)
    await assert.rejects(patiently(async () => { calls++; throw new GoogleError(404, 'Not Found') }), /Not Found/)
    assert.equal(calls, 2)
    // It does not wait for ever: five waits, then the refusal is passed on.
    waited.length = 0
    await assert.rejects(patiently(async () => { throw new GoogleError(429, 'Too many concurrent requests for user.') }), /Google 429/)
    assert.equal(waited.length, 5)
  } finally {
    pacing.wait = real
  }
  assert.equal(slowDown(429, ''), true)
  assert.equal(slowDown(403, 'User-rate limit exceeded.'), true)
  assert.equal(slowDown(403, 'The caller does not have permission'), false)
  assert.equal(slowDown(500, 'quota'), false)
})
