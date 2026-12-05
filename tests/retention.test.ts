// The periodic clean-up of rows that only grow (src/db/retention.ts): what is past its age goes, in bounded
// batches, and nothing younger or of another kind is touched. Model spend older than a month is rolled up into
// one row per person per day, and every number read from spend stays the same.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, db, q } from '../src/db/pool.ts'
import { spend, users } from '../src/db/repo.ts'
import { backlogHours, retentionPass, retentionTick } from '../src/db/retention.ts'
import { usedToday } from '../src/agent/usage.ts'
import { metrics, person } from '../src/web/admin.ts'
import { eraseAccount } from '../src/web/account.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

let n = 0
const someone = () => users.create(`+1202556${String(++n).padStart(4, '0')}`, { status: 'active', timeZone: 'Asia/Kolkata', agentEmail: `rt${n}@mail.impulse.you` })
const ago = (days: number) => new Date(Date.now() - days * 86400_000)
const count = async (sql: string, params: unknown[] = []) => Number((await q<{ n: string }>(sql, params))[0]!.n)

async function seed(userId: string) {
  const job = (id: string, done: Date | null) => q(`INSERT INTO jobs (id, kind, user_id, payload, done_at, created_at) VALUES ($1, 'agent_turn', $2, '{}', $3, $4)`, [id, userId, done, done ?? new Date()])
  await job('job-done-8d', ago(8))
  await job('job-done-6d', ago(6))
  // Out of tries: never taken again and never marked done.
  const dead = (id: string, kind: string, attempts: number, made: Date) => q(`INSERT INTO jobs (id, kind, user_id, payload, attempts, created_at, run_at) VALUES ($1, $2, $3, '{}', $4, $5, $5)`, [id, kind, userId, attempts, made])
  await dead('job-dead-8d', 'agent_turn', 5, ago(8))
  await dead('job-dead-2d', 'agent_turn', 5, ago(2))
  await dead('task-dead-8d', 'task_run', 1, ago(8))
  await q(`INSERT INTO jobs (id, kind, user_id, payload, created_at, run_at) VALUES ('job-open-old', 'agent_turn', $1, '{}', $2, $2)`, [userId, ago(30)])
  const seen = (id: string, at: Date) => q(`INSERT INTO seen_events (id, seen_at) VALUES ($1, $2)`, [id, at])
  await seen('seen-31d', ago(31))
  await seen('seen-29d', ago(29))
  const ev = (id: string, kind: string, at: Date) => q(`INSERT INTO events (id, user_id, kind, payload, created_at, consumed_at) VALUES ($1, $2, $3, '{}', $4, $4)`, [id, userId, kind, at])
  await ev('check-91d', 'initiative_check', ago(91))
  await ev('check-89d', 'initiative_check', ago(89))
  await ev('message-200d', 'message', ago(200))
  await ev('initiative-200d', 'initiative', ago(200))
}

test('each rule removes only what is past its age, and only of its own kind', opts, async () => {
  const u = await someone()
  await seed(u.id)
  const done = await retentionPass()
  assert.deepEqual((await q<{ id: string }>(`SELECT id FROM jobs ORDER BY id`)).map((r) => r.id), ['job-dead-2d', 'job-done-6d', 'job-open-old'], 'done jobs go after 7 days, and those out of tries a week after they were made; a job that may still run is never removed')
  assert.deepEqual((await q<{ id: string }>(`SELECT id FROM seen_events ORDER BY id`)).map((r) => r.id), ['seen-29d'], 'webhook ids are kept 30 days')
  assert.deepEqual((await q<{ id: string }>(`SELECT id FROM events ORDER BY id`)).map((r) => r.id), ['check-89d', 'initiative-200d', 'message-200d'], 'check-ins considered go after 90 days; what the person said and what was sent are theirs')
  assert.equal(done.jobs + done.deadJobs + done.seenEvents + done.initiativeChecks, 5)
})

test('the work is taken in bounded batches, and the next pass carries on where the last stopped', opts, async () => {
  const u = await someone()
  for (let i = 0; i < 5; i++) await q(`INSERT INTO jobs (id, kind, user_id, payload, done_at) VALUES ($1, 'agent_turn', $2, '{}', $3)`, [`old-${i}`, u.id, ago(10)])
  const first = await retentionPass({ batch: 2, maxBatches: 1 })
  assert.equal(first.jobs, 2, 'one batch of two, then the pass stops')
  assert.equal(await count(`SELECT count(*) n FROM jobs`), 3)
  const second = await retentionPass({ batch: 2, maxBatches: 2 })
  assert.equal(second.jobs, 3)
  assert.equal(await count(`SELECT count(*) n FROM jobs`), 0)
})

test('the clean-up runs on the copy that leads, and removes old done jobs', opts, async () => {
  // It once took the leader's own lock number, so on the one copy that runs it, it never ran.
  const u = await someone()
  await seed(u.id)
  const { leading, stopLeading } = await import('../src/leader.ts')
  const { runDue } = await import('../src/worker.ts')
  const { ticks } = await import('../src/ticks.ts')
  const was = process.env.IMPULSE_RETENTION
  process.env.IMPULSE_RETENTION = '1'
  try {
    assert.equal(await leading(), true)
    let finished!: () => void
    const ran = new Promise<void>((r) => (finished = r))
    const pass = ticks.filter((t) => t.name === 'retention').map((t) => ({ ...t, last: 0, run: async () => { await t.run(); finished() } }))
    assert.deepEqual(await runDue(pass), ['retention'])
    await ran
    assert.deepEqual((await q<{ id: string }>(`SELECT id FROM jobs WHERE done_at IS NOT NULL ORDER BY id`)).map((r) => r.id), ['job-done-6d'], 'the 8-day-old done job is gone')
  } finally {
    process.env.IMPULSE_RETENTION = was
    await stopLeading()
  }
})

test('a pass never runs alongside another: while another copy runs the clean-up, this one does nothing', opts, async () => {
  const u = await someone()
  await seed(u.id)
  const { runPass, PASS_LOCKS, closePassLocks } = await import('../src/passes.ts')
  const other = await db().connect()
  try {
    await other.query('SELECT pg_advisory_lock($1, hashtext($2))', [PASS_LOCKS, 'retention'])
    assert.equal(await runPass('retention', () => retentionTick()), false)
    assert.equal(await count(`SELECT count(*) n FROM jobs`), 6, 'nothing was removed')
  } finally {
    await other.query('SELECT pg_advisory_unlock($1, hashtext($2))', [PASS_LOCKS, 'retention'])
    other.release()
  }
  assert.equal(await runPass('retention', () => retentionTick()), true, 'once it is free, the next pass runs')
  assert.equal(await count(`SELECT count(*) n FROM jobs`), 3)
  await closePassLocks()
})

test('old spend is rolled up into a day per person, and every number read from spend stays the same', opts, async () => {
  const a = await someone()
  const b = await someone()
  const at = (days: number, hour: number) => { const d = ago(days); d.setUTCHours(hour, 0, 0, 0); return d }
  const add = (userId: string | null, usd: number, when: Date) => q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, usd, created_at) VALUES (gen_random_uuid(), $1, 'm', 'x', 0, 0, $2, $3)`, [userId, usd, when])
  // Two months of spending, some of it not tied to anyone, several calls a day, and some of it today.
  for (const d of [1, 10, 29, 31, 32, 45, 59]) {
    await add(a.id, 0.25, at(d, 3))
    await add(a.id, 0.5, at(d, 20))
    await add(b.id, 1, at(d, 12))
    await add(null, 0.125, at(d, 6))
  }
  await add(a.id, 0.75, new Date())
  const now = new Date()
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const read = async () => ({
    all: await spend.total(),
    since45: await spend.total(at(45, 0)),
    month: await spend.total(monthStart),
    today: await usedToday(a),
    metrics: (await metrics(60, now)).daily.map((d) => [d.day, d.usd]),
    spend: (await metrics(60, now)).spend,
    a: await person(a.id, 60, now),
    b: await person(b.id, 60, now),
  })
  const before = await read()
  const rows = await count(`SELECT count(*) n FROM spend`)
  const done = await retentionPass({ batch: 3, maxBatches: 100 })
  assert.ok(done.spendRolledUp > 0)
  assert.ok(await count(`SELECT count(*) n FROM spend`) < rows, 'old rows are gone from spend')
  assert.equal(await count(`SELECT count(*) n FROM spend WHERE created_at < date_trunc('day', now() - interval '30 days')`), 0, 'every whole day older than 30 is rolled up')
  assert.equal(await count(`SELECT count(*) n FROM spend WHERE created_at >= now() - interval '30 days'`), 4 * 3 + 1, 'the last 30 days are kept call by call')
  assert.equal(await count(`SELECT count(*) n FROM spend_days WHERE user_id IS NULL`), 4, 'spending tied to no one keeps its own row per day')
  assert.deepEqual(await read(), before, 'totals, the month so far, today, the dashboard and each person\'s page are unchanged')
  // A second pass finds nothing more to roll up, and the numbers still hold.
  assert.equal((await retentionPass()).spendRolledUp, 0)
  assert.deepEqual(await read(), before)
})

test('erasing an account erases its rolled-up spend too', opts, async () => {
  const a = await someone()
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, usd, created_at) VALUES (gen_random_uuid(), $1, 'm', 'x', 0, 0, 1, $2)`, [a.id, ago(40)])
  await retentionPass()
  assert.equal(await count(`SELECT count(*) n FROM spend_days WHERE user_id = $1`, [a.id]), 1)
  await eraseAccount(a.id)
  assert.equal(await count(`SELECT count(*) n FROM spend_days WHERE user_id = $1`, [a.id]), 0)
})

test('the clean-up reports how far behind it is, for the capacity watch', opts, async () => {
  const u = await someone()
  assert.equal(await backlogHours(), 0, 'nothing old: not behind')
  await q(`INSERT INTO jobs (id, kind, user_id, payload, done_at) VALUES ('late', 'agent_turn', $1, '{}', $2)`, [u.id, ago(9)])
  const behind = await backlogHours()
  assert.ok(behind > 47 && behind < 49, `a job done 9 days ago is two days past its 7: ${behind}`)
  await retentionPass()
  assert.equal(await backlogHours(), 0)
})

test('the last check-in considered is still known once old records are gone', opts, async () => {
  const { events } = await import('../src/db/repo.ts')
  const u = await someone()
  assert.equal(await events.lastInitiative(u.id), null)
  await seed(u.id)
  const latest = (await q<{ at: Date }>(`SELECT created_at AS at FROM events WHERE id = 'check-89d'`))[0]!.at
  assert.equal((await events.lastInitiative(u.id))?.getTime(), latest.getTime())
  await retentionPass()
  assert.equal((await events.lastInitiative(u.id))?.getTime(), latest.getTime())
  await q(`INSERT INTO events (id, user_id, kind, payload, created_at) VALUES ('spoke', $1, 'initiative', '{}', now())`, [u.id])
  assert.ok((await events.lastInitiative(u.id))!.getTime() > latest.getTime(), 'a check-in that spoke counts as well')
})

test('the hourly tick runs the pass only when it is switched on, and a failure reaches the people who run Impulse', opts, async () => {
  const { ticks } = await import('../src/worker.ts').then(async () => import('../src/ticks.ts'))
  const tick = ticks.find((t) => t.name === 'retention')!
  assert.ok(tick && tick.everyMs === 60 * 60_000, 'registered with the worker, once an hour')
  const u = await someone()
  await seed(u.id)
  const saved = process.env.IMPULSE_RETENTION
  try {
    process.env.IMPULSE_RETENTION = '0'
    await tick.run()
    assert.equal(await count(`SELECT count(*) n FROM seen_events`), 2, 'switched off: nothing removed')
    delete process.env.IMPULSE_RETENTION
    await tick.run()
    assert.equal(await count(`SELECT count(*) n FROM seen_events`), 1, 'switched on: the pass ran')
  } finally {
    if (saved === undefined) delete process.env.IMPULSE_RETENTION
    else process.env.IMPULSE_RETENTION = saved
  }
  await retentionTick(async () => { throw new Error('the database went away') })
  assert.equal(await count(`SELECT count(*) n FROM limits WHERE key = 'alert:retention:error'`), 1, 'the owner is alerted, once a day')
})

test('the capacity watch reads how far behind the clean-up is', opts, async () => {
  const { gauges } = await import('../src/capacity.ts')
  const g = gauges.find((x) => x.name === 'Clean-up of old rows')!
  await q(`INSERT INTO seen_events (id, seen_at) VALUES ('late', $1)`, [ago(32)])
  const r = (await g.read())!
  assert.equal(r.limit, 48)
  assert.ok(r.used >= 47 && r.used <= 49, `two days past its 30: ${r.used}`)
  assert.equal(r.unit, 'hours behind')
})

test('learning cases and task outcomes go after 90 days, and old retired or rejected lessons with them', opts, async () => {
  const u = await someone()
  for (const [id, days] of [['case-91d', 91], ['case-89d', 89]] as const) await q(`INSERT INTO learning_cases (id, person, kind, summary, outcome, created_at) VALUES ($1, 'p', 'gave_up', 'x', 'gave_up', $2)`, [id, ago(days)])
  for (const [id, days] of [['task-91d', 91], ['task-89d', 89]] as const) {
    await q(`INSERT INTO tasks (id, user_id, title) VALUES ($1, $2, 'x')`, [id, u.id])
    await q(`INSERT INTO task_outcomes (task_id, task_kind, created_at) VALUES ($1, 'other', $2)`, [id, ago(days)])
  }
  for (const [id, status, days] of [['retired-91d', 'retired', 91], ['retired-89d', 'retired', 89], ['active-200d', 'active', 200]] as const) await q(`INSERT INTO lessons (id, text, status, support, retired_at, created_at) VALUES ($1, 'x', $2, 3, $3, $4)`, [id, status, status === 'active' ? null : ago(days), ago(days)])
  const done = await retentionPass()
  assert.deepEqual([done.learningCases, done.taskOutcomes, done.oldLessons], [1, 1, 1])
  assert.deepEqual((await q<{ id: string }>(`SELECT id FROM learning_cases`)).map((r) => r.id), ['case-89d'])
  assert.deepEqual((await q<{ task_id: string }>(`SELECT task_id FROM task_outcomes`)).map((r) => r.task_id), ['task-89d'])
  assert.deepEqual((await q<{ id: string }>(`SELECT id FROM lessons ORDER BY id`)).map((r) => r.id), ['active-200d', 'retired-89d'], 'an active lesson is never removed by age')
})
