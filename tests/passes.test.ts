// The periodic passes at the scale Impulse is built for: each claims a bounded batch, marks it in the same
// statement, queues jobs that every copy's workers run, and never overlaps itself.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { stopLeading } from '../src/leader.ts'
import pg from 'pg'
import { PASS_LOCKS, closePassLocks, runPass } from '../src/passes.ts'
import { runQueued, waiting } from './helpers/jobs.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }

beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
  const { clock } = await import('../src/worker.ts')
  clock.now = () => T
})
afterEach(async () => {
  const { uninstall } = await import('./helpers/model.ts')
  uninstall()
  await stopLeading()
})
after(async () => {
  await closePassLocks()
  if (hasDb) await closeDb()
})

/** `n` active people in `zone`, made in one statement; their ids, in order. */
/** The moment the check-in and evening tests run at (see zoneAt). */
const T = new Date(Math.floor(Date.now() / 3600_000) * 3600_000 + 30 * 60_000)

let made = 0
async function people(n: number, zone = 'UTC'): Promise<string[]> {
  const rows = await q<{ id: string }>(`INSERT INTO users (id, phone, status, time_zone, agent_email)
    SELECT gen_random_uuid()::text, '+1' || (3000000000 + g), 'active', $2, 'p' || g || '@mail.impulse.you'
    FROM generate_series($3::int + 1, $3::int + $1) g RETURNING id`, [n, zone, made])
  made += n
  await analyse()
  return rows.map((r) => r.id)
}

/**
 * Brings the planner's figures up to date after a bulk insert, as autovacuum does for a live table. Without it,
 * tables just emptied by the wipe look empty to the planner, and it picks plans no real database would.
 */
const analyse = () => q(`ANALYZE users, schedules, connectors, jobs`)

/** A promise and the function that settles it. */
function gate() {
  let open!: () => void
  const p = new Promise<void>((r) => (open = r))
  return { p, open }
}

test('a slow pass never overlaps itself, on this copy or on another, and a copy that dies lets go', opts, async () => {
  const slow = gate()
  let runs = 0
  const body = async () => {
    runs++
    await slow.p
  }
  const first = runPass('test-pass', body)
  assert.equal(await runPass('test-pass', body), false, 'this copy asks again while it runs')
  await new Promise((r) => setTimeout(r, 50))
  // Another copy, as far as the database can tell: its own connection asking for the same lock.
  const other = new pg.Client({ connectionString: process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL })
  await other.connect()
  const otherTakes = async () => (await other.query<{ got: boolean }>(`SELECT pg_try_advisory_lock($1, hashtext('test-pass')) AS got`, [PASS_LOCKS])).rows[0]!.got
  try {
    assert.equal(await otherTakes(), false, 'another copy cannot run it while it runs here')
    slow.open()
    assert.equal(await first, true)
    assert.equal(runs, 1)
    // Now the other copy runs it, and this one is turned away until it is done.
    assert.equal(await otherTakes(), true)
    assert.equal(await runPass('test-pass', async () => { runs++ }), false)
    // That copy dies mid-pass: nothing has to notice, the database lets the lock go with its connection.
    await other.end()
    assert.equal(await runPass('test-pass', async () => { runs++ }), true)
    assert.equal(runs, 2)
  } finally {
    await other.end().catch(() => {})
  }
})

test('a pass with nothing due is one read of an index and writes nothing', opts, async () => {
  const { queueSchedules, queueInitiative, queueEvenings } = await import('../src/worker.ts')
  const { queueHabitJobs } = await import('../src/memory/patterns.ts')
  const { queueObservations } = await import('../src/connect/observe.ts')
  const { queueMailWaits } = await import('../src/connect/mailwait.ts')
  const ids = await people(50)
  // Everyone has something, none of it due yet.
  await q(`UPDATE users SET next_initiative_at = $1::timestamp + interval '1 hour', next_evening_at = $1::timestamp + interval '1 hour', next_habits_at = $1::timestamp + interval '1 hour'`, [T])
  await q(`INSERT INTO schedules (id, user_id, kind, title, next_run_at, payload) SELECT gen_random_uuid()::text, id, 'reminder', 'Later', $2::timestamp + interval '1 hour', '{}' FROM unnest($1::text[]) id`, [ids, T])
  await q(`INSERT INTO schedules (id, user_id, kind, title, payload, next_check_at) SELECT gen_random_uuid()::text, id, 'mail', 'A reply', '{}', $2::timestamp + interval '1 hour' FROM unnest($1::text[]) id`, [ids, T])
  await q(`INSERT INTO connectors (id, user_id, provider, account, sealed, indexed_at) SELECT gen_random_uuid()::text, id, 'google', 'a@gmail.com', '\\x00', $2 FROM unnest($1::text[]) id`, [ids, T])
  // Every row's version: an update, however small, gives a row a new one.
  const versions = async () => q(`SELECT 'u' || xmin::text AS v FROM users UNION ALL SELECT 's' || xmin::text FROM schedules UNION ALL SELECT 'c' || xmin::text FROM connectors UNION ALL SELECT 'j' || count(*)::text FROM jobs`)
  const before = await versions()
  for (const pass of [() => queueSchedules(T), () => queueInitiative(T), () => queueEvenings(T), () => queueHabitJobs(T), () => queueObservations(T), () => queueMailWaits(T)]) {
    assert.equal(await runPass('quiet', pass), true)
  }
  assert.deepEqual(await versions(), before, 'nothing written')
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
  await analyse()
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

/**
 * A time zone where it is `hour` o'clock at T (Etc/GMT-5 is five hours ahead of UTC). The passes and the jobs
 * are all run at T, half past the current hour, so a test that crosses the top of an hour still sees one clock.
 */
function zoneAt(hour: number): string {
  let off = hour - T.getUTCHours()
  if (off > 14) off -= 24
  if (off < -12) off += 24
  return off === 0 ? 'Etc/GMT' : `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`
}

/** A model stand-in that answers every one-shot decision with `answer`, and counts them. */
async function standIn(n: number, answer: unknown) {
  const { ScriptedModel } = await import('./helpers/model.ts')
  return new ScriptedModel([], Array.from({ length: n }, () => answer)).install()
}

test('check-ins reach everyone due, not only the first 1,000, each once, through jobs any copy can run', opts, async () => {
  const { queueInitiative, INITIATIVE_EVERY_MS } = await import('../src/worker.ts')
  assert.ok(INITIATIVE_EVERY_MS <= 60_000)
  const zone = zoneAt(14)
  const ids = await people(3000, zone)
  await q(`UPDATE users SET last_user_msg_at = now() - interval '7 hours', last_agent_msg_at = now() - interval '7 hours', created_at = now() - interval '30 days'`)
  // Two copies take at once, 500 a statement.
  const [a, b] = await Promise.all([queueInitiative(T, 500), queueInitiative(T, 500)])
  assert.equal(a + b, 3000, 'everyone due, in one pass')
  const [r] = await q<{ n: string; people: string }>(`SELECT count(*) AS n, count(DISTINCT user_id) AS people FROM jobs WHERE kind = 'initiative'`)
  assert.deepEqual([Number(r!.n), Number(r!.people)], [3000, 3000], 'one job each')
  assert.equal(await queueInitiative(T), 0, 'and not again before a quiet spell has passed')
  // Their checks run on the workers, several at once, and wake only those worth waking.
  const model = await standIn(3000, { worth: false, kind: 'none', reason: 'nothing' })
  const t0 = Date.now()
  assert.equal(await runQueued('initiative', 64), 3000)
  console.log(`[passes.test] 3,000 check-ins ran in ${Date.now() - t0} ms`)
  model.done()
  const [noted] = await q<{ n: string }>(`SELECT count(DISTINCT user_id) AS n FROM events WHERE kind = 'initiative_check' AND user_id = ANY($1)`, [ids])
  assert.equal(Number(noted!.n), 3000)
})

test('check-ins: people at night are put off to their morning and not read again each pass', opts, async () => {
  const { queueInitiative } = await import('../src/worker.ts')
  await people(2000, zoneAt(2))
  await q(`UPDATE users SET last_user_msg_at = now() - interval '7 hours', last_agent_msg_at = now() - interval '7 hours'`)
  const { queueQuiet } = await import('../src/db/repo.ts')
  const before = new Date(T.getTime() - 4 * 3600_000)
  assert.deepEqual(await queueQuiet(before, T, 5000), { taken: 2000, queued: 0 }, 'read once, nobody is due at 02:00')
  assert.deepEqual(await queueQuiet(before, T, 5000), { taken: 0, queued: 0 }, 'and not read again on the next pass')
  const [r] = await q<{ hour: number }>(`SELECT DISTINCT extract(hour from (next_initiative_at::timestamp at time zone 'UTC' at time zone time_zone))::int AS hour FROM users`)
  assert.equal(r!.hour, 9, 'they come round at their 09:00')
  assert.equal(await queueInitiative(T), 0)
})

test('check-ins: a job that runs after their day is over, or a second time, says nothing', opts, async () => {
  const { queueInitiative } = await import('../src/worker.ts')
  const [id] = await people(1, zoneAt(14))
  await q(`UPDATE users SET last_user_msg_at = now() - interval '7 hours', last_agent_msg_at = now() - interval '7 hours'`)
  assert.equal(await queueInitiative(T), 1)
  // By the time a worker gets to it, it is night where they are: no model call, no word.
  await q(`UPDATE users SET time_zone = $1`, [zoneAt(23)])
  const { uninstall } = await import('./helpers/model.ts')
  uninstall()
  assert.equal(await runQueued('initiative'), 1)
  assert.deepEqual(await q(`SELECT kind FROM events`), [])
  // A retry of a check that already got as far as saying something does not say it again.
  await q(`UPDATE users SET time_zone = $1`, [zoneAt(14)])
  const { events } = await import('../src/db/repo.ts')
  await q(`UPDATE jobs SET done_at = NULL, locked_at = NULL, attempts = 1, payload = jsonb_build_object('at', $1::bigint)`, [Date.now() - 1000])
  await events.add(id!, 'initiative', { reason: 'Your bill is due', kind: 'time_sensitive' })
  assert.equal(await runQueued('initiative'), 1)
  assert.equal((await q(`SELECT 1 FROM events WHERE kind IN ('initiative', 'initiative_check')`)).length, 1)
})

test('check-ins through jobs still hold back what the person chose not to hear', opts, async () => {
  const { queueInitiative } = await import('../src/worker.ts')
  const [id] = await people(1, zoneAt(14))
  await q(`UPDATE users SET last_user_msg_at = now() - interval '7 hours', last_agent_msg_at = now() - interval '7 hours', proactive = '{"pace":"urgent"}'`)
  assert.equal(await queueInitiative(T), 1)
  const model = await standIn(1, { worth: true, kind: 'follow_up', reason: 'Welcome back' })
  await runQueued('initiative')
  model.done()
  assert.deepEqual((await q<{ kind: string; payload: { held?: string } }>(`SELECT kind, payload FROM events WHERE user_id = $1`, [id])).map((e) => [e.kind, e.payload.held]), [['initiative_check', 'follow_up']])
})

test('the evening pass reaches everyone whose 20:00 it is, not only the first 500, once a night', opts, async () => {
  const { queueEvenings } = await import('../src/worker.ts')
  await people(3000, zoneAt(20))
  await people(1000, zoneAt(15)).then(() => q(`UPDATE users SET last_user_msg_at = now() - interval '1 day'`))
  assert.equal(await queueEvenings(T, 500), 3000, 'everyone whose evening it is, in one pass')
  const [r] = await q<{ n: string; people: string }>(`SELECT count(*) AS n, count(DISTINCT user_id) AS people FROM jobs WHERE kind = 'evening'`)
  assert.deepEqual([Number(r!.n), Number(r!.people)], [3000, 3000])
  assert.equal(await queueEvenings(T), 0, 'once a night')
  const [hours] = await q<{ n: string }>(`SELECT count(DISTINCT extract(hour from (next_evening_at::timestamp at time zone 'UTC' at time zone time_zone))) AS n FROM users WHERE extract(hour from (next_evening_at::timestamp at time zone 'UTC' at time zone time_zone)) = 20`)
  assert.equal(Number(hours!.n), 1, 'everyone comes round again at their next 20:00')
  const model = await standIn(3000, { worth: false, kind: 'none', reason: 'nothing tomorrow' })
  const t0 = Date.now()
  assert.equal(await runQueued('evening', 64), 3000)
  console.log(`[passes.test] 3,000 evening looks ran in ${Date.now() - t0} ms`)
  model.done()
  // A job that only gets to run once their 20:00 hour has gone does nothing, as the pass never looked outside it.
  await q(`UPDATE jobs SET done_at = NULL, locked_at = NULL, attempts = 0 WHERE kind = 'evening'`)
  await q(`UPDATE users SET time_zone = $1`, [zoneAt(22)])
  const { uninstall } = await import('./helpers/model.ts')
  uninstall()
  assert.equal(await runQueued('evening', 64), 3000)
  assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM events`))[0]!.n), 3000, 'nothing more was noted')
})

test('a person who moves to another time zone is looked at afresh on their new clock', opts, async () => {
  const { users } = await import('../src/db/repo.ts')
  const { queueEvenings } = await import('../src/worker.ts')
  const [id] = await people(1, zoneAt(15))
  await q(`UPDATE users SET last_user_msg_at = now() - interval '1 day'`)
  assert.equal(await queueEvenings(T), 0, 'afternoon: nothing yet, and their 20:00 is hours away')
  await users.update(id!, { timeZone: zoneAt(20) })
  assert.equal(await queueEvenings(T), 1, 'where they are now it is 20:00')
})

test('habits: 5,000 people due are taken in bounded batches and queued, each once, and their jobs run on the workers', opts, async () => {
  const { queueHabitJobs } = await import('../src/memory/patterns.ts')
  const { queueHabits } = await import('../src/db/repo.ts')
  await people(5000)
  await q(`UPDATE users SET status = 'waitlist' WHERE phone = '+1' || (3000000000 + ${made})`)
  // Everyone wrote this week: someone dormant is moved on with no job (tests/dormant.test.ts).
  await q(`UPDATE users SET last_user_msg_at = now() - interval '1 day'`)
  // One statement takes no more than its batch.
  assert.deepEqual(await queueHabits(new Date(), 1000, 6 * 3600_000), { taken: 1000, queued: 1000 })
  // A pass takes one batch (these jobs have no moment to keep, and must not bury those that do). Two copies
  // passing at once take the rest between them, once each, and nobody waitlisted.
  let total = 0
  for (let pass = 0; pass < 10; pass++) {
    const [a, b] = await Promise.all([queueHabitJobs(new Date(), 700), queueHabitJobs(new Date(), 700)])
    assert.ok(a <= 700 && b <= 700, 'one batch a pass')
    total += a + b
  }
  assert.equal(total, 3999)
  const [r] = await q<{ n: string; people: string }>(`SELECT count(*) AS n, count(DISTINCT user_id) AS people FROM jobs WHERE kind = 'habits'`)
  assert.deepEqual([Number(r!.n), Number(r!.people)], [4999, 4999])
  assert.equal(await queueHabitJobs(), 0, 'not again for six hours')
  assert.equal(await queueHabitJobs(new Date(Date.now() + 6 * 3600_000 + 60_000), 5000), 4999, 'and then again')
  // With too little history and nothing dated ahead, a job asks no model anything.
  await q(`DELETE FROM jobs WHERE kind = 'habits' AND id NOT IN (SELECT id FROM jobs WHERE kind = 'habits' LIMIT 200)`)
  const { uninstall } = await import('./helpers/model.ts')
  uninstall()
  assert.equal(await runQueued('habits', 64), 200)
  assert.equal(await waiting('habits'), 0, 'every job finished')
})

test('habits: a person\'s job learns once a day and plans every six hours, however often it runs', opts, async () => {
  const { habitsFor } = await import('../src/memory/patterns.ts')
  const { memory } = await import('../src/db/repo.ts')
  const { ScriptedModel } = await import('./helpers/model.ts')
  const [id] = await people(1)
  for (let i = 0; i < 6; i++) await memory.add(id!, 'observation', `Flight to Goa on the ${10 + i}th, booked`)
  // Habits are asked for through a batch (tests/habits-batch.test.ts); offers are planned at once.
  const model = new ScriptedModel([], [{ offers: [] }]).install()
  await habitsFor(id!)
  await habitsFor(id!)
  model.done()
  assert.deepEqual((await q<{ kind: string }>(`SELECT kind FROM events WHERE user_id = $1 ORDER BY created_at`, [id])).map((e) => e.kind), ['patterns_asked', 'anticipated'])
  assert.equal((await q(`SELECT 1 FROM batch_calls WHERE user_id = $1 AND purpose = 'patterns'`, [id])).length, 1, 'asked once')
})

test('observations: accounts due a read are taken in bounded batches, one job a person, never twice', opts, async () => {
  const { queueObservations } = await import('../src/connect/observe.ts')
  const ids = await people(3000)
  // Everyone has one Google account; the first 500 have a second. A third of them were read an hour ago.
  await q(`INSERT INTO connectors (id, user_id, provider, account, sealed, indexed_at)
    SELECT gen_random_uuid()::text, id, 'google', 'a@gmail.com', '\\x00', CASE WHEN n % 3 = 0 THEN now() - interval '1 hour' END FROM unnest($1::text[]) WITH ORDINALITY x(id, n)`, [ids])
  await q(`INSERT INTO connectors (id, user_id, provider, account, sealed) SELECT gen_random_uuid()::text, id, 'google', 'b@work.com', '\\x00' FROM unnest($1::text[]) id`, [ids.slice(0, 500)])
  // All of them wrote today, so each is read every six hours (connect/observe.ts says who is read how often).
  await q(`UPDATE users SET last_user_msg_at = now()`)
  await analyse()
  let total = 0
  for (let pass = 0; pass < 10; pass++) {
    const [a, b] = await Promise.all([queueObservations(new Date(), 300), queueObservations(new Date(), 300)])
    assert.ok(a <= 300 && b <= 300, 'one batch a pass')
    total += a + b
  }
  assert.equal(total, 2500, 'every account due, between two copies')
  const [r] = await q<{ n: string; people: string }>(`SELECT count(*) AS n, count(DISTINCT user_id) AS people FROM jobs WHERE kind = 'observe'`)
  assert.equal(Number(r!.n), Number(r!.people), 'one job a person, whatever number of accounts')
  // 2,000 whose first account is due, and the 166 among the first 500 whose only due account is the second.
  assert.equal(Number(r!.n), 2166)
  assert.equal(await queueObservations(), 0, 'nothing is taken twice')
  const [p] = await q<{ priority: number }>(`SELECT DISTINCT priority FROM jobs WHERE kind = 'observe'`)
  assert.equal(p!.priority, 2, 'behind replies and check-ins')
})

test('mail waits: the waits due a look are taken in bounded batches, one job a person, and come round hourly', opts, async () => {
  const { queueMailWaits, MAIL_WAIT_EVERY_MS } = await import('../src/connect/mailwait.ts')
  const ids = await people(3000)
  // Two waits each, opened two hours ago, and one more already closed.
  const mail = (n: number) => `jsonb_build_object('instructions', 'a reply', 'mail', jsonb_build_object('about', 'a reply', 'from', 'shop${n}@example.com', 'seen', '[]'::jsonb, 'since', ${Date.now() - 2 * 3600_000}, 'checkedAt', ${Date.now() - 2 * 3600_000}, 'until', ${Date.now() + 86400_000}))`
  for (const n of [1, 2]) await q(`INSERT INTO schedules (id, user_id, kind, title, payload, next_check_at) SELECT gen_random_uuid()::text, id, 'mail', 'A reply', ${mail(n)}, now() - interval '1 hour' FROM unnest($1::text[]) id`, [ids])
  await q(`INSERT INTO schedules (id, user_id, kind, title, payload, active) SELECT gen_random_uuid()::text, id, 'mail', 'Old', ${mail(3)}, false FROM unnest($1::text[]) id`, [ids])
  await analyse()
  // A person's waits fall due together (a look moves them all on at once), so they sit side by side.
  await q(`UPDATE schedules s SET next_check_at = now() - interval '1 hour' + (x.n * interval '1 millisecond') FROM (SELECT id, row_number() OVER (ORDER BY user_id) AS n FROM schedules) x WHERE x.id = s.id`)
  // Two copies at once (the lead moving mid-pass): every wait is taken by one of them. A person whose two waits
  // fell to different copies may get two looks; the look itself makes sure the agent hears once.
  await Promise.all([queueMailWaits(new Date(), 500), queueMailWaits(new Date(), 500)])
  const [r] = await q<{ n: string; people: string }>(`SELECT count(*) AS n, count(DISTINCT user_id) AS people FROM jobs WHERE kind = 'mail_wait'`)
  assert.equal(Number(r!.people), 3000, 'everyone with a wait due')
  assert.ok(Number(r!.n) <= 3010, 'and almost always one look a person, both waits in it')
  await q(`DELETE FROM jobs`)
  await q(`UPDATE schedules SET next_check_at = now() - interval '1 hour' + (x.n * interval '1 millisecond') FROM (SELECT id, row_number() OVER (ORDER BY user_id) AS n FROM schedules) x WHERE x.id = schedules.id`)
  // One copy, as the passes run: one look a person, though batches end in the middle of someone's waits.
  assert.equal(await queueMailWaits(new Date(), 500), 3000)
  assert.equal(await queueMailWaits(), 0, 'not again within the hour')
  assert.equal(await queueMailWaits(new Date(Date.now() + MAIL_WAIT_EVERY_MS + 60_000)), 0, 'an hour on, a look still waiting is not queued twice')
  await q(`UPDATE jobs SET done_at = now() WHERE kind = 'mail_wait'`)
  assert.equal(await queueMailWaits(new Date(Date.now() + 2 * MAIL_WAIT_EVERY_MS + 60_000)), 3000)
})

test('mail waits: a look that finds a wait too fresh sets it to come round an hour after its last look', opts, async () => {
  const { checkMailWaits, openMailWait } = await import('../src/connect/mailwait.ts')
  const [id] = await people(1)
  const t0 = new Date()
  const wait = await openMailWait(id!, { about: 'a reply', from: 'shop@example.com', account: 'a@gmail.com' }, t0)
  const at = async () => (await q<{ next_check_at: Date }>(`SELECT next_check_at FROM schedules WHERE id = $1`, [wait]))[0]!.next_check_at.getTime()
  assert.equal(await at(), t0.getTime() + 3600_000, 'a new wait is first looked at an hour on')
  await q(`UPDATE schedules SET next_check_at = now() - interval '1 minute' WHERE id = $1`, [wait])
  assert.equal(await checkMailWaits(id!, new Date(t0.getTime() + 30 * 60_000)), 0)
  assert.equal(await at(), t0.getTime() + 3600_000, 'too fresh: an hour after the last look, not later')
})

test('habits: a failure in one step still lets the other run, and fails the job so it is tried again', opts, async () => {
  const { habitsFor } = await import('../src/memory/patterns.ts')
  const { memory } = await import('../src/db/repo.ts')
  const { ScriptedModel, REFUSE } = await import('./helpers/model.ts')
  const [id] = await people(1)
  for (let i = 0; i < 6; i++) await memory.add(id!, 'observation', `Flight to Goa on the ${10 + i}th, booked`)
  // Planning is refused; learning is still asked for.
  const model = new ScriptedModel([], [REFUSE]).install()
  await assert.rejects(habitsFor(id!))
  model.done()
  assert.deepEqual((await q<{ kind: string }>(`SELECT kind FROM events WHERE user_id = $1`, [id])).map((e) => e.kind), ['patterns_asked'])
  assert.equal((await q(`SELECT 1 FROM batch_calls WHERE user_id = $1 AND purpose = 'patterns'`, [id])).length, 1)
})

test('bulk background jobs wait behind the check-ins that have a moment to keep', opts, async () => {
  const { queueHabitJobs } = await import('../src/memory/patterns.ts')
  const { queueObservations } = await import('../src/connect/observe.ts')
  const { queueInitiative } = await import('../src/worker.ts')
  const ids = await people(20, zoneAt(14))
  await q(`UPDATE users SET last_user_msg_at = now() - interval '7 hours', last_agent_msg_at = now() - interval '7 hours'`)
  await q(`INSERT INTO connectors (id, user_id, provider, account, sealed) SELECT gen_random_uuid()::text, id, 'google', 'a@gmail.com', '\\x00' FROM unnest($1::text[]) id`, [ids])
  // One batch a pass for the bulk kinds, however many are due.
  assert.equal(await queueHabitJobs(T, 5), 5)
  assert.equal(await queueObservations(T, 5), 5)
  assert.equal(await queueInitiative(T, 5), 20, 'check-ins take batch after batch')
  const order = await q<{ kind: string }>(`SELECT DISTINCT ON (priority) kind, priority FROM jobs ORDER BY priority, kind`)
  assert.deepEqual(order.map((o) => o.kind), ['initiative', 'habits'])
  assert.deepEqual((await q<{ p: number }>(`SELECT DISTINCT priority AS p FROM jobs WHERE kind IN ('habits', 'observe')`)).map((r) => r.p), [2])
})

test('notes beside a waiting task are closed a batch at a time, and only recent notes are read', opts, async () => {
  const { loops, tasks } = await import('../src/db/repo.ts')
  const ids = await people(700)
  const now = new Date()
  // 700 people each asked for an address in a task, with a note of the same wait made a minute later.
  for (const id of ids) {
    const t = await tasks.create(id, 'Order tea', null, 'whatsapp', 'Order it')
    await tasks.update(t.id, { status: 'waiting_on_user', waitingFor: 'an address' })
  }
  await q(`INSERT INTO open_loops (id, user_id, about, need, opened_at) SELECT gen_random_uuid()::text, id, 'tea', 'an address', now() + interval '1 minute' FROM unnest($1::text[]) id`, [ids])
  // And a note about something else, made long after: it stays open.
  await loops.open(ids[0]!, 'the dentist', 'a time', { at: new Date(now.getTime() + 30 * 60_000) })
  assert.equal(await loops.closeBesideTasks(new Date(now.getTime() + 2 * 60_000), 500), 500, 'one batch')
  assert.equal(await loops.closeBesideTasks(new Date(now.getTime() + 2 * 60_000), 500), 200, 'then the rest')
  assert.equal(await loops.closeBesideTasks(new Date(now.getTime() + 2 * 60_000), 500), 0)
  assert.deepEqual((await loops.waiting(ids[0]!)).map((l) => l.about), ['the dentist'])
})
