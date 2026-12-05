// The database going away for a moment must not take the app down with it.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { jobs } from '../src/db/repo.ts'
import { stopWorker, workLoop } from '../src/worker.ts'
import { leaving } from '../src/replica.ts'
import '../src/routes.ts'
import { ticks } from '../src/ticks.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
// The periodic work is not under test, and its capacity checks would ask E2B, Twilio, WhatsApp and Linq with
// the .env's real keys.
const periodic = ticks.splice(0)
before(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_INITIATIVE = '0'
})
after(async () => {
  ticks.push(...periodic)
  leaving.now = false
  if (hasDb) await closeDb()
})

test('the worker keeps going when the database cannot be reached, and picks work up again when it is back', opts, async () => {
  const real = jobs.claim
  const errors: string[] = []
  const log = console.error
  console.error = (...a: unknown[]) => void errors.push(a.map(String).join(' '))
  let calls = 0
  // The first four tries find the database gone, as during a restart.
  jobs.claim = (async (...a: Parameters<typeof real>) => {
    calls++
    if (calls <= 4) throw new Error('Connection terminated due to connection timeout')
    return real.apply(jobs, a)
  }) as typeof real
  let ended: unknown = 'still running'
  const loop = workLoop(1).then(() => (ended = 'ended'), (e) => (ended = e))
  try {
    for (let i = 0; i < 80 && calls < 7; i++) await new Promise((r) => setTimeout(r, 100))
    assert.ok(calls >= 7, `it kept asking for work after the failures (asked ${calls} times)`)
    assert.equal(ended, 'still running', 'the loop did not end, so the process would not have')
    assert.equal(errors.filter((e) => e.includes('[worker] the loop hit an error')).length, 1, 'said once, not on every try')
  } finally {
    console.error = log
    jobs.claim = real
    stopWorker()
    await loop
  }
  assert.equal(ended, 'ended', 'and it still stops cleanly when asked')
})
