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
const ids = async (sql: string) => (await q<{ id: string }>(sql)).map((r) => r.id)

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

test('the timeline’s companions are kept as long as their rules say: browser use and export rows a year, codes a day, mail copies 90 days, past calendar events 14 days, batched calls a week once done', opts, async () => {
  const u = await someone()
  const other = await someone()
  await q(`INSERT INTO connectors (id, user_id, provider, account, sealed) VALUES ('c1', $1, 'google', 'me@gmail.com', '\\x00')`, [u.id])
  await q(`INSERT INTO days (user_id, day, text, created_at) VALUES ($1, '2020-01-01', 'long ago', $2)`, [u.id, ago(2000)])
  for (const [id, at] of [['bs-366d', ago(366)], ['bs-364d', ago(364)]] as const) await q(`INSERT INTO browser_sessions (id, user_id, started_at) VALUES ($1, $2, $3)`, [id, u.id, at])
  for (const [id, status, at] of [['ex-old-expired', 'expired', ago(366)], ['ex-old-failed', 'failed', ago(366)], ['ex-young-expired', 'expired', ago(364)]] as const) await q(`INSERT INTO exports (id, user_id, status, created_at) VALUES ($1, $2, $3, $4)`, [id, u.id, status, at])
  await q(`INSERT INTO confirm_codes (user_id, purpose, code_hash, sent_at, expires_at, via) VALUES ($1, 'export', 'h', $2, $2, 'whatsapp')`, [u.id, ago(1.1)])
  await q(`INSERT INTO confirm_codes (user_id, purpose, code_hash, sent_at, expires_at, via) VALUES ($1, 'export', 'h', now(), now() + interval '10 minutes', 'whatsapp')`, [other.id])
  for (const [id, at] of [['m-91d', ago(91)], ['m-89d', ago(89)]] as const) await q(`INSERT INTO google_mail (connector_id, user_id, account, message_id, thread_id, at, sender, subject) VALUES ('c1', $1, 'me@gmail.com', $2, 't', $3, 'a@b.com', 's')`, [u.id, id, at])
  for (const [id, ends] of [['e-ended-15d', ago(15)], ['e-ended-13d', ago(13)], ['e-ahead-60d', ago(-60)]] as const) await q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, title, status, updated) VALUES ('c1', $1, 'me@gmail.com', $2, $3, $3, 't', 'confirmed', now())`, [u.id, id, ends])
  for (const [id, done, made] of [['b-done-8d', ago(8), ago(9)], ['b-done-6d', ago(6), ago(9)], ['b-waiting-old', null, ago(30)]] as const) await q(`INSERT INTO batch_calls (id, user_id, purpose, request, then_kind, then_payload, state, created_at, done_at) VALUES ($1, $2, 'p', '{}', 'k', '{}', $3, $4, $5)`, [id, u.id, done ? 'done' : 'waiting', made, done])
  const r = await retentionPass()
  assert.deepEqual(await ids(`SELECT day::text AS id FROM days`), ['2020-01-01'], 'the timeline is the person’s, never removed by age')
  assert.deepEqual(await ids(`SELECT id FROM browser_sessions`), ['bs-364d'])
  assert.deepEqual(await ids(`SELECT id FROM exports`), ['ex-young-expired'], 'an export’s row stays a year')
  assert.deepEqual(await ids(`SELECT user_id AS id FROM confirm_codes`), [other.id], 'a code goes a day after it was sent')
  assert.deepEqual(await ids(`SELECT message_id AS id FROM google_mail`), ['m-89d'])
  assert.deepEqual(await ids(`SELECT event_id AS id FROM google_events ORDER BY ends`), ['e-ended-13d', 'e-ahead-60d'], 'only the past side of the window is trimmed')
  assert.deepEqual(await ids(`SELECT id FROM batch_calls ORDER BY id`), ['b-done-6d', 'b-waiting-old'], 'a call not done is never removed')
  assert.deepEqual([r.browserSessions, r.exportRows, r.confirmCodes, r.googleMail, r.googleEvents, r.batchCalls], [1, 2, 1, 1, 1, 1])
})

test('an export’s file is removed once it expires, and its row marked expired; a removal that fails is tried again next pass', opts, async () => {
  const u = await someone()
  const add = (id: string, status: string, expires: Date | null) => q(`INSERT INTO exports (id, user_id, status, r2_key, expires_at) VALUES ($1, $2, $3, $4, $5)`, [id, u.id, status, `exports/${u.id}/${id}.zip`, expires])
  await add('gone-by', 'ready', ago(1))
  await add('still-good', 'ready', ago(-1))
  await add('preparing', 'preparing', null)
  const removed: string[] = []
  let fail = true
  const removeFile = async (key: string) => {
    if (fail) throw new Error('storage went away')
    removed.push(key)
  }
  const first = await retentionPass({ removeFile })
  assert.equal(first.exportFiles, 0)
  assert.deepEqual(await ids(`SELECT id FROM exports WHERE status = 'ready' ORDER BY id`), ['gone-by', 'still-good'], 'a file not removed stays ready, so it is tried again')
  fail = false
  const second = await retentionPass({ removeFile })
  assert.equal(second.exportFiles, 1)
  assert.deepEqual(removed, [`exports/${u.id}/gone-by.zip`])
  assert.deepEqual(await q(`SELECT id, status FROM exports ORDER BY id`), [{ id: 'gone-by', status: 'expired' }, { id: 'preparing', status: 'preparing' }, { id: 'still-good', status: 'ready' }])
  await retentionPass({ removeFile })
  assert.equal(removed.length, 1, 'once')
})

test('the clean-up reports how far behind the new rules are too', opts, async () => {
  const u = await someone()
  await q(`INSERT INTO confirm_codes (user_id, purpose, code_hash, sent_at, expires_at, via) VALUES ($1, 'export', 'h', $2, $2, 'sms')`, [u.id, ago(3)])
  const behind = await backlogHours()
  assert.ok(behind > 47 && behind < 49, `a code sent 3 days ago is two days past its one: ${behind}`)
  await q(`DELETE FROM confirm_codes`)
  await q(`INSERT INTO exports (id, user_id, status, expires_at) VALUES ('late', $1, 'ready', $2)`, [u.id, ago(1)])
  const late = await backlogHours()
  assert.ok(late > 23 && late < 25, `an export file a day past its expiry: ${late}`)
})

test('what expires goes a day after it expires: sign-ins, secure links, passkey challenges and limit windows', opts, async () => {
  const u = await someone()
  for (const [id, expires] of [['s-gone', ago(2)], ['s-just', ago(0.5)], ['s-live', ago(-300)]] as const) await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)`, [id, u.id, expires])
  // A device's notifications go with the sign-in they were turned on under.
  await q(`INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth) VALUES ('p-gone', $1, 's-gone', 'https://push.example/a', 'k', 'a')`, [u.id])
  for (const [id, expires] of [['l-gone', ago(2)], ['l-live', ago(-1)]] as const) await q(`INSERT INTO secure_links (id, user_id, purpose, expires_at) VALUES ($1, $2, 'login', $3)`, [id, u.id, expires])
  for (const [key, expires] of [['c-gone', ago(2)], ['c-live', ago(-0.001)]] as const) await q(`INSERT INTO passkey_challenges (key, challenge, expires_at) VALUES ($1, 'x', $2)`, [key, expires])
  for (const [key, reset] of [['k-gone', ago(2)], ['k-just', ago(0.5)], ['k-live', ago(-1)]] as const) await q(`INSERT INTO limits (key, count, reset_at) VALUES ($1, 1, $2)`, [key, reset])
  const r = await retentionPass()
  assert.deepEqual(await ids(`SELECT id FROM sessions ORDER BY id`), ['s-just', 's-live'], 'a sign-in that lapsed goes a day later (its record for the export is kept as an event)')
  assert.deepEqual(await ids(`SELECT id FROM push_subscriptions`), [])
  assert.deepEqual(await ids(`SELECT id FROM secure_links`), ['l-live'])
  assert.deepEqual(await ids(`SELECT key AS id FROM passkey_challenges`), ['c-live'])
  assert.deepEqual(await ids(`SELECT key AS id FROM limits ORDER BY key`), ['k-just', 'k-live'], 'a counter goes a day after its window closed')
  assert.deepEqual([r.sessions, r.secureLinks, r.passkeyChallenges, r.limits], [1, 1, 1, 1])
  await q(`INSERT INTO limits (key, count, reset_at) VALUES ('k-late', 1, $1)`, [ago(3)])
  const behind = await backlogHours()
  assert.ok(behind > 47 && behind < 49, `a counter whose window closed 3 days ago is two days past its one: ${behind}`)
})

test('a connect link made again leaves the old one revoked, and it goes a day later; the live one stays however old', opts, async () => {
  const u = await someone()
  for (const [token, made, revoked] of [['old-gone', ago(400), ago(2)], ['old-just', ago(30), ago(0.5)], ['live', ago(400), null]] as const) await q(`INSERT INTO connect_links (token, user_id, created_at, revoked_at) VALUES ($1, $2, $3, $4)`, [token, u.id, made, revoked])
  const r = await retentionPass()
  assert.deepEqual(await ids(`SELECT token AS id FROM connect_links ORDER BY token`), ['live', 'old-just'], 'a revoked link answers as an unknown one (people.ts linkOwner), so nothing needs it')
  assert.equal(r.connectLinks, 1)
  await q(`INSERT INTO connect_links (token, user_id, revoked_at) VALUES ('late', $1, $2)`, [u.id, ago(3)])
  const behind = await backlogHours()
  assert.ok(behind > 47 && behind < 49, `a link revoked 3 days ago is two days past its one: ${behind}`)
})

test('a closed loop goes a year after it closed; one still open is never removed, however old', opts, async () => {
  const u = await someone()
  const loop = (id: string, opened: Date, closed: Date | null) => q(`INSERT INTO open_loops (id, user_id, about, need, opened_at, closed_at, outcome) VALUES ($1, $2, 'the order', 'the address', $3, $4, $5)`, [id, u.id, opened, closed, closed ? 'answered' : null])
  await loop('closed-366d', ago(400), ago(366))
  await loop('closed-364d', ago(400), ago(364))
  await loop('open-old', ago(800), null)
  const r = await retentionPass()
  assert.deepEqual(await ids(`SELECT id FROM open_loops ORDER BY id`), ['closed-364d', 'open-old'], 'only the export reads a closed loop (your-decisions.csv), as the person’s history')
  assert.equal(r.closedLoops, 1)
  await loop('closed-368d', ago(400), ago(368))
  const behind = await backlogHours()
  assert.ok(behind > 71 && behind < 73, `a loop closed 368 days ago is three days past its year: ${behind}`)
})

test('limit windows are no longer swept in one unbounded statement: the hourly clean-up takes them in batches', async () => {
  // The worker called it every 6 hours; with it gone, nothing can (the typecheck holds the worker to that).
  assert.equal('sweepLimits' in (await import('../src/safety/limits.ts')), false)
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
