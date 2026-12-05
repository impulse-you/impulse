// The periodic passes at the scale Impulse is built for: each claims a bounded batch, marks it in the same
// statement, queues jobs that every copy's workers run, and never overlaps itself.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { stopLeading } from '../src/leader.ts'
import { runPass } from '../src/passes.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }

beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
})
afterEach(async () => {
  await stopLeading()
})
after(async () => {
  if (hasDb) await closeDb()
})

/** A promise and the function that settles it. */
function gate() {
  let open!: () => void
  const p = new Promise<void>((r) => (open = r))
  return { p, open }
}

test('a slow pass never overlaps itself, on this copy or on another, and a dead holder lets go', opts, async () => {
  const slow = gate()
  let runs = 0
  const body = async () => {
    runs++
    await slow.p
  }
  const first = runPass('test-pass', body, 'copy-a')
  // The same copy asks again while it runs, and so does another copy that has just taken the lead.
  assert.equal(await runPass('test-pass', body, 'copy-a'), false)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(await runPass('test-pass', body, 'copy-b'), false, 'another copy waits for it')
  assert.equal(runs, 1)
  slow.open()
  assert.equal(await first, true)
  assert.equal(await runPass('test-pass', async () => { runs++ }, 'copy-b'), true, 'once it is done, the next one runs')
  assert.equal(runs, 2)
  // A copy that died mid-pass holds it only until its lease runs out.
  await q(`UPDATE pass_leases SET holder = 'dead', until = now() + interval '1 minute' WHERE name = 'test-pass'`)
  assert.equal(await runPass('test-pass', async () => { runs++ }, 'copy-b'), false)
  await q(`UPDATE pass_leases SET until = now() - interval '1 second' WHERE name = 'test-pass'`)
  assert.equal(await runPass('test-pass', async () => { runs++ }, 'copy-b'), true)
  assert.equal(runs, 3)
})

test('the worker does not start a pass again while the last run is still going', opts, async () => {
  const { runDue } = await import('../src/worker.ts')
  const slow = gate()
  let started = 0
  const passes = [{ name: 'slow-tick', everyMs: 10, last: 0, run: async () => { started++; await slow.p } }]
  const lead = async () => true
  await runDue(passes, 1_000, lead)
  await new Promise((r) => setTimeout(r, 50))
  await runDue(passes, 2_000, lead)
  await runDue(passes, 3_000, lead)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(started, 1, 'its interval came round twice while it ran; it was not started again')
  slow.open()
  await new Promise((r) => setTimeout(r, 50))
  await runDue(passes, 4_000, lead)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(started, 2)
  // A copy that does not lead starts nothing.
  await runDue(passes, 5_000, async () => false)
  assert.equal(started, 2)
})
