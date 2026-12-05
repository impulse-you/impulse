// The capacity watch: every limit read, kept, shown, and the people who run Impulse told before one is reached.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { claudeLimits, gauges, noteClaudeHeaders, watch, type Gauge } from '../src/capacity.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

test('each limit is read and kept; one filling up is reported at 70% and again at 90%, with what raises it; one that cannot be read is never "fine"', opts, async () => {
  const real = gauges.splice(0, gauges.length)
  const fake = (name: string, read: Gauge['read']): Gauge => ({ name, read })
  gauges.push(
    fake('Roomy', async () => ({ used: 10, limit: 100, unit: 'things', raise: 'n/a' })),
    fake('Filling', async () => ({ used: 72, limit: 100, unit: 'requests/min', raise: 'Ask the provider for more.' })),
    fake('Nearly full', async () => ({ used: 950, limit: 1000, unit: 'MB', raise: 'Grow the volume.', note: 'database volume' })),
    fake('Silent', async () => undefined),
    fake('Broken', async () => { throw new Error('503 from api.example.com') }),
  )
  const told: Array<[string, string]> = []
  try {
    const seen = await watch(async (k, t) => void told.push([k, t]))
    assert.deepEqual(seen.map((s) => [s.name, s.level]), [['Roomy', 'ok'], ['Filling', 'warn'], ['Nearly full', 'critical'], ['Silent', 'unknown'], ['Broken', 'unknown']])
    assert.deepEqual(told.map(([k]) => k), ['capacity:Filling:warn', 'capacity:Nearly full:critical'])
    assert.equal(told[0]![1], 'Filling is at 72% (72 of 100 requests/min). To raise it: Ask the provider for more.')
    assert.equal(told[1]![1], 'Nearly full is at 95% (950 of 1000 MB), database volume. Act now: Grow the volume.')
    const rows = await q<{ name: string; level: string; used: number | null; note: string | null }>(`SELECT name, level, used, note FROM capacity ORDER BY name`)
    assert.deepEqual(rows.map((r) => [r.name, r.level]), [['Broken', 'unknown'], ['Filling', 'warn'], ['Nearly full', 'critical'], ['Roomy', 'ok'], ['Silent', 'unknown']])
    assert.equal(rows.find((r) => r.name === 'Broken')!.note, '503 from api.example.com', 'why it could not be read is kept')
    // A second pass updates in place.
    await watch(async () => {})
    assert.equal((await q(`SELECT * FROM capacity`)).length, 5)
  } finally {
    gauges.splice(0, gauges.length, ...real)
  }
})

test('the Claude rate limits are read off any response, and only a recent reading counts', async () => {
  noteClaudeHeaders(new Headers({
    'anthropic-ratelimit-requests-limit': '13000', 'anthropic-ratelimit-requests-remaining': '9100',
    'anthropic-ratelimit-input-tokens-limit': '10000000', 'anthropic-ratelimit-input-tokens-remaining': '4000000',
  }))
  assert.deepEqual(claudeLimits.requests, [3900, 13000])
  assert.deepEqual(claudeLimits.input, [6000000, 10000000])
  const g = gauges.find((x) => x.name === 'Claude requests per minute')!
  assert.deepEqual((await g.read())!.used, 3900)
  claudeLimits.at = Date.now() - 11 * 60_000
  assert.equal(await g.read(), undefined, 'a reading from more than ten minutes ago says nothing about now')
  // A response without the headers changes nothing.
  noteClaudeHeaders(new Headers({ 'content-type': 'application/json' }))
  assert.deepEqual(claudeLimits.requests, [3900, 13000])
})

test('the queue that carries Chat’s live changes is watched, as a share of what it can hold', opts, async () => {
  const g = gauges.find((x) => x.name === 'Chat live queue')!
  const r = (await g.read())!
  assert.deepEqual([r.limit, r.unit, r.used >= 0 && r.used < 1], [100, '% of the queue', true])
  assert.match(r.raise, /LISTEN/)
})
