// The capacity watch: every limit read, kept, shown, and the people who run Impulse told before one is reached.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, db, q } from '../src/db/pool.ts'
import { claudeLimits, forgetCounts, gauges, levelOf, noteClaudeHeaders, thresholds, watch, watchCopy, type Gauge } from '../src/capacity.ts'
import { jobSeconds, modelCalls, resetMetrics, samplePool, sends, watchPool, webhooks, webhookUnreadable } from '../src/metrics.ts'
import { copyTicks, onCopyTick, runCopyTicks } from '../src/ticks.ts'
import { REPLICA } from '../src/replica.ts'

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

// ---- Figures about now, each copy its own (metrics.ts counts them) ------------------------------------------------

test('a figure about now alerts only at its threshold, hourly; a ceiling warns at 70% and 90%', () => {
  const r = (used: number) => ({ used, limit: 100, unit: 'x', raise: 'y' })
  assert.deepEqual([69, 70, 90, 100].map((u) => levelOf({}, r(u))), ['ok', 'warn', 'critical', 'critical'])
  assert.deepEqual([70, 99, 100, 150].map((u) => levelOf({ over: true }, r(u))), ['ok', 'ok', 'critical', 'critical'])
})

test('each copy checks what it counted since its last look, and tells the owner of what is past its threshold', async () => {
  resetMetrics()
  forgetCounts()
  const told: Array<[string, string, number | undefined]> = []
  const alert = async (k: string, t: string, every?: number) => void told.push([k, t, every])
  const t0 = Date.now()
  await watchCopy(alert, t0)
  const window = 5 * 60_000
  // Replies: p95 of 152 s against 120 s.
  for (let i = 1; i <= 20; i++) jobSeconds.observe({ kind: i % 2 ? 'agent_turn' : 'group_turn' }, i * 8, t0 + 1)
  jobSeconds.observe({ kind: 'task_run' }, 900, t0 + 1)
  // The model: 6 of 30 failed (20%), our own 429s aside.
  modelCalls.inc({ status: '200' }, 20)
  modelCalls.inc({ status: '429' }, 4)
  modelCalls.inc({ status: '529' }, 4)
  modelCalls.inc({ status: 'timeout' }, 2)
  // Sends: WhatsApp refused 3 of 30 (10%), Telegram 1 of 25; SMS too few to judge.
  sends.inc({ channel: 'whatsapp', result: 'ok' }, 27)
  sends.inc({ channel: 'whatsapp', result: '131047' }, 3)
  sends.inc({ channel: 'telegram', result: 'ok' }, 24)
  sends.inc({ channel: 'telegram', result: '429' }, 1)
  sends.inc({ channel: 'sms', result: '500' }, 5)
  // Webhooks: four not stored and one unreadable is five.
  webhooks.inc({ source: 'whatsapp', status: '200' }, 50)
  webhooks.inc({ source: 'whatsapp', status: '500' }, 4)
  webhooks.inc({ source: 'linq', status: '401' }, 9)
  webhookUnreadable.inc({ source: 'telegram' })
  // The pool: queries waited 12 s without a break.
  const pool = { totalCount: 10, idleCount: 0, waitingCount: 2 }
  watchPool(pool, 60_000)
  samplePool(t0 + 1000)
  samplePool(t0 + 13_000)
  const seen = await watchCopy(alert, t0 + window)
  assert.deepEqual(seen.map((s) => [s.name, s.level, s.reading?.used]), [
    ['Reply time (p95)', 'critical', 152], ['Model errors', 'critical', 20], ['Channel send errors', 'critical', 10],
    ['Webhooks not taken', 'critical', 5], ['Database pool waiting', 'critical', 12],
  ])
  const copy = REPLICA.slice(0, 8)
  assert.deepEqual(told.map(([k, , every]) => [k, every]), seen.map((s) => [`health:${s.name}`, 3600_000]))
  assert.equal(told[0]![1], `Reply time (p95) is at 127% (152 of 120 seconds for 95% of replies), 20 replies on copy ${copy} in 5 min. Act now: Look at what replies wait on: the model (model errors, the Claude rate limits), the queue (work waiting) and slow tools in the log. More copies help only when work is waiting.`)
  assert.match(told[1]![1], new RegExp(`^Model errors is at 200% \\(20 of 10 % of model calls failed\\), 6 of 30 on copy ${copy} in 5 min \\(529 x4, timeout x2\\)\\. Act now: `))
  assert.match(told[2]![1], /, whatsapp, 3 of 30 on copy .* in 5 min \(131047 x3\)\./)
  assert.match(told[3]![1], /\(5 of 5 webhooks not taken in 5 min\), whatsapp 500 x4, telegram unreadable x1 on copy /)
  assert.match(told[4]![1], /\(12 of 10 seconds queries waited for a connection without a break\), 10 of 10 connections in use on copy /)
  // The next window holds only what came after: nothing new is nothing to say.
  told.length = 0
  pool.waitingCount = 0
  samplePool(t0 + window + 1000)
  // A quiet copy: nine long replies are too few to call a p95.
  for (let i = 0; i < 9; i++) jobSeconds.observe({ kind: 'agent_turn' }, 500, t0 + window + 1)
  const quiet = await watchCopy(alert, t0 + 2 * window)
  assert.deepEqual(quiet.map((s) => [s.name, s.level]), [['Reply time (p95)', 'unknown'], ['Model errors', 'unknown'], ['Channel send errors', 'unknown'], ['Webhooks not taken', 'ok'], ['Database pool waiting', 'ok']])
  assert.deepEqual(told, [])
  watchPool(db())
})

test('the thresholds come from the environment, and anything unset or nonsense keeps its default', () => {
  const keep = { ...process.env }
  try {
    process.env.IMPULSE_ALERT_TURN_P95_S = '45'
    process.env.IMPULSE_ALERT_MODEL_ERROR_PCT = 'lots'
    process.env.IMPULSE_ALERT_POOL_WAIT_S = '-3'
    assert.deepEqual(thresholds(), { turnP95S: 45, modelErrorPct: 10, sendErrorPct: 10, webhookFailures: 5, poolWaitS: 10, dayHours: 6, profileHours: 6, batchHours: 24, dbMb: 10_240, tableMb: 2_048, watchesOverdue: 50 })
  } finally {
    for (const k of ['IMPULSE_ALERT_TURN_P95_S', 'IMPULSE_ALERT_MODEL_ERROR_PCT', 'IMPULSE_ALERT_POOL_WAIT_S']) {
      if (keep[k] === undefined) delete process.env[k]
      else process.env[k] = keep[k]
    }
  }
})

test('the database and its largest table are ceilings the leading copy reads, past a level from the environment', opts, async () => {
  const keep = { db: process.env.IMPULSE_ALERT_DB_MB, table: process.env.IMPULSE_ALERT_TABLE_MB }
  try {
    process.env.IMPULSE_ALERT_DB_MB = '1'
    process.env.IMPULSE_ALERT_TABLE_MB = '100000'
    const db = (await gauges.find((g) => g.name === 'Database size')!.read())!
    assert.equal(db.limit, 1)
    assert.ok(db.used >= 1, 'any database is past one MB')
    assert.equal(levelOf({}, db), 'critical')
    const table = (await gauges.find((g) => g.name === 'Largest table')!.read())!
    assert.equal(table.limit, 100000)
    assert.match(table.note!, /^[a-z_]+$/)
    assert.equal(levelOf({}, table), 'ok')
  } finally {
    if (keep.db === undefined) delete process.env.IMPULSE_ALERT_DB_MB
    else process.env.IMPULSE_ALERT_DB_MB = keep.db
    if (keep.table === undefined) delete process.env.IMPULSE_ALERT_TABLE_MB
    else process.env.IMPULSE_ALERT_TABLE_MB = keep.table
  }
})

test('every copy runs its own ticks when due, never two of one at once, and a failure is only logged', async () => {
  let release: (() => void) | undefined
  let runs = 0
  const start = copyTicks.length
  onCopyTick('test-slow', 1000, () => (runs++, new Promise<void>((r) => (release = r))))
  onCopyTick('test-broken', 1000, async () => { throw new Error('broken') })
  // A tick counts from when it was added, so the clock here is read after both are: read before, a loaded machine
  // put a few milliseconds between the two, the first one was not yet due at "a second later", and the test failed.
  const t0 = Date.now()
  try {
    assert.deepEqual(runCopyTicks(t0 + 10), [], 'not before its interval has passed since the copy started')
    assert.deepEqual(runCopyTicks(t0 + 1000), ['test-slow', 'test-broken'])
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(runCopyTicks(t0 + 2500), ['test-broken'], 'the slow one is still running')
    release!()
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(runCopyTicks(t0 + 4000), ['test-slow', 'test-broken'])
    assert.equal(runs, 2)
    assert.ok(copyTicks.some((t) => t.name === 'health'), 'the copy health check is one of them')
  } finally {
    release?.()
    copyTicks.splice(start)
  }
})
