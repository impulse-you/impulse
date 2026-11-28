import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inFlight } from '../src/connect/google.ts'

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
