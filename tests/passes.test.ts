// The periodic passes at the scale Impulse is built for: each claims a bounded batch, marks it in the same
// statement, queues jobs that every copy's workers run, and never overlaps itself.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { stopLeading } from '../src/leader.ts'
import { runPass } from '../src/passes.ts'
import { runQueued, waiting } from './helpers/jobs.ts'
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

/** `n` active people in `zone`, made in one statement; their ids, in order. */
async function people(n: number, zone = 'UTC'): Promise<string[]> {
  const rows = await q<{ id: string }>(`INSERT INTO users (id, phone, status, time_zone, agent_email)
    SELECT gen_random_uuid()::text, '+1' || (3000000000 + g), 'active', $2, 'p' || g || '@mail.impulse.you'
    FROM generate_series(1, $1) g RETURNING id`, [n, zone])
  return rows.map((r) => r.id)
}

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

test('schedules: 5,000 due are taken in bounded batches, each marked and queued as jobs in the same statement', opts, async () => {
  const { queueSchedules, SCHEDULES_PER_JOB } = await import('../src/worker.ts')
  const ids = await people(5000)
  const due = new Date(Date.now() - 30_000)
  await q(`INSERT INTO schedules (id, user_id, kind, title, next_run_at, payload) SELECT gen_random_uuid()::text, id, 'reminder', 'Stretch', $2, '{"instructions":"Remind them"}' FROM unnest($1::text[]) id`, [ids, due])
  // One statement takes no more than its batch, and the rest is left for the next.
  const { schedules } = await import('../src/db/repo.ts')
  assert.deepEqual(await schedules.claimDue(new Date(), 1000, SCHEDULES_PER_JOB), { taken: 1000, queued: 1000 / SCHEDULES_PER_JOB, ids: [] })
  assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM schedules WHERE queued_at IS NOT NULL`))[0]!.n), 1000)
  // The pass takes batch after batch until one comes back short.
  assert.equal(await queueSchedules(new Date(), 1000), 4000)
  assert.equal(await waiting('schedules'), 5000 / SCHEDULES_PER_JOB)
  assert.equal(await queueSchedules(), 0, 'nothing is taken twice while its job waits')
  const [r] = await q<{ n: string }>(`SELECT count(DISTINCT id) AS n FROM (SELECT jsonb_array_elements_text(payload->'ids') AS id FROM jobs WHERE kind = 'schedules') x`)
  assert.equal(Number(r!.n), 5000, 'each one in exactly one job')
})

test('schedules: two copies taking at once never take the same one', opts, async () => {
  const { queueSchedules } = await import('../src/worker.ts')
  const ids = await people(3000)
  await q(`INSERT INTO schedules (id, user_id, kind, title, next_run_at, payload) SELECT gen_random_uuid()::text, id, 'reminder', 'Stretch', now() - interval '1 minute', '{}' FROM unnest($1::text[]) id`, [ids])
  await Promise.all([queueSchedules(new Date(), 200), queueSchedules(new Date(), 200)])
  const [r] = await q<{ total: string; distinct: string }>(`SELECT count(*) AS total, count(DISTINCT id) AS distinct FROM (SELECT jsonb_array_elements_text(payload->'ids') AS id FROM jobs WHERE kind = 'schedules') x`)
  assert.deepEqual([Number(r!.total), Number(r!.distinct)], [3000, 3000])
})

test('schedules: 10,000 due in the same minute all fire within the minute, through jobs run in parallel', opts, async () => {
  const { queueSchedules } = await import('../src/worker.ts')
  const ids = await people(10_000)
  const due = new Date(Date.now() - 1000)
  await q(`INSERT INTO schedules (id, user_id, kind, title, cron, next_run_at, payload) SELECT gen_random_uuid()::text, id, 'cron', 'Morning brief', '0 8 * * *', $2, '{"instructions":"brief"}' FROM unnest($1::text[]) id`, [ids, due])
  const t0 = Date.now()
  await queueSchedules()
  const claimed = Date.now() - t0
  // Workers on several copies, 64 at a time.
  await runQueued('schedules', 64)
  const took = Date.now() - t0
  console.log(`[passes.test] 10,000 schedules: claimed and queued in ${claimed} ms, all fired in ${took} ms`)
  const [fired] = await q<{ n: string }>(`SELECT count(DISTINCT user_id) AS n FROM events WHERE kind = 'timer'`)
  assert.equal(Number(fired!.n), 10_000, 'every one fired')
  const [moved] = await q<{ n: string }>(`SELECT count(*) AS n FROM schedules WHERE next_run_at > now() AND active`)
  assert.equal(Number(moved!.n), 10_000, 'and moved on to tomorrow')
  assert.ok(took < 60_000, `within the minute (${took} ms)`)
  // A job run a second time (a worker died before marking it done) fires nothing twice.
  await q(`UPDATE jobs SET done_at = NULL, locked_at = NULL WHERE kind = 'schedules'`)
  await runQueued('schedules', 64)
  const [again] = await q<{ n: string }>(`SELECT count(*) AS n FROM events WHERE kind = 'timer'`)
  assert.equal(Number(again!.n), 10_000)
})

test('schedules: one whose job was lost is queued again after ten minutes, and still fires once', opts, async () => {
  const { queueSchedules } = await import('../src/worker.ts')
  const [id] = await people(1)
  await q(`INSERT INTO schedules (id, user_id, kind, title, next_run_at, payload) VALUES (gen_random_uuid()::text, $1, 'reminder', 'Call', now() - interval '1 minute', '{}')`, [id])
  assert.equal(await queueSchedules(), 1)
  await q(`DELETE FROM jobs`)
  assert.equal(await queueSchedules(new Date(Date.now() + 5 * 60_000)), 0)
  assert.equal(await queueSchedules(new Date(Date.now() + 11 * 60_000)), 1)
  // A check-in was already waiting to wake them, behind replies: the reminder they set joins it, and it no
  // longer waits behind anyone.
  const { events } = await import('../src/db/repo.ts')
  await events.add(id!, 'initiative', { reason: 'x' })
  await runQueued('schedules')
  assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM events WHERE kind = 'timer'`))[0]!.n), 1)
  assert.deepEqual(await q(`SELECT priority FROM jobs WHERE kind = 'agent_turn'`), [{ priority: 0 }], 'one wake, raised')
})
