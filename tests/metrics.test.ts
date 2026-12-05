// What each copy counts and shows a scraper at /metrics (src/metrics.ts): the format a Prometheus scraper reads, the
// token that guards it, the figures read from Postgres, and the one-line hooks in the worker, the model call, the
// channel send, the pool and the webhooks. Through the real server and database; every provider is a stand-in.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { handle } from '../src/server.ts'
import { closeDb, db, q } from '../src/db/pool.ts'
import { jobs } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { decide, setModelClient } from '../src/agent/claude.ts'
import { deliver } from '../src/gateway/deliver.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { onJob, runJob } from '../src/worker.ts'
import { REPLICA } from '../src/replica.ts'
import {
  claimSeconds, Counter, dbFigures, forgetDb, Histogram, jobSeconds, MAX_SERIES, metricsAccess, modelCall, modelCalls, modelFailed, modelResult,
  poolNow, render, resetMetrics, samplePool, sends, timed, watchPool, webhooks, webhookSource, webhookUnreadable,
} from '../src/metrics.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const TOKEN = 'test-metrics-token'
let server: Server
let base = ''
const was = { telegram: { ...config.telegram }, token: process.env.IMPULSE_METRICS_TOKEN }

before(async () => {
  await import('../src/routes.ts')
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  resetMetrics()
  process.env.IMPULSE_METRICS_TOKEN = TOKEN
  if (hasDb) await wipe()
})
afterEach(() => {
  setModelClient(undefined)
  Object.assign(config.telegram, was.telegram)
})
after(async () => {
  if (was.token === undefined) delete process.env.IMPULSE_METRICS_TOKEN
  else process.env.IMPULSE_METRICS_TOKEN = was.token
  server.closeAllConnections()
  server.close()
  if (hasDb) await closeDb()
})

const scrape = async (auth = `Bearer ${TOKEN}`) => {
  const r = await fetch(`${base}/metrics`, { headers: auth ? { authorization: auth } : {} })
  return { status: r.status, type: r.headers.get('content-type'), text: await r.text() }
}
/** The value of one series in a scrape, found by its name and labels (the replica's left out). */
const value = (text: string, name: string, labels: Record<string, string> = {}) => {
  const want = `${name}{${Object.entries({ replica: REPLICA, ...labels }).map(([k, v]) => `${k}="${v}"`).join(',')}}`
  const line = text.split('\n').find((l) => l.startsWith(`${want} `))
  return line === undefined ? undefined : Number(line.slice(want.length + 1))
}

// ---- The format and the door ------------------------------------------------------------------------------------

test('counters and histograms are written as Prometheus reads them, every series labelled with this copy', () => {
  const c = new Counter('test_things_total', 'Things.')
  c.inc({ what: 'a "quoted"\nname\\' })
  c.inc({ what: 'a "quoted"\nname\\' }, 2)
  const h = new Histogram('test_seconds', 'Seconds.', { bounds: [0.1, 1] })
  h.observe({ kind: 'x' }, 0.05)
  h.observe({ kind: 'x' }, 0.5)
  h.observe({ kind: 'x' }, 5)
  assert.deepEqual(c.lines(), [`test_things_total{replica="${REPLICA}",what="a \\"quoted\\"\\nname\\\\"} 3`])
  assert.deepEqual(h.lines(), [
    `test_seconds_bucket{replica="${REPLICA}",kind="x",le="0.1"} 1`,
    `test_seconds_bucket{replica="${REPLICA}",kind="x",le="1"} 2`,
    `test_seconds_bucket{replica="${REPLICA}",kind="x",le="+Inf"} 3`,
    `test_seconds_sum{replica="${REPLICA}",kind="x"} 5.55`,
    `test_seconds_count{replica="${REPLICA}",kind="x"} 3`,
  ])
})

test('a metric holds only so many label sets: past that, new ones fold into "other"', () => {
  const c = new Counter('test_capped_total', 'Capped.')
  for (let i = 0; i < MAX_SERIES + 50; i++) c.inc({ path: `/made-up/${i}` })
  assert.equal(c.all().length, MAX_SERIES + 1)
  assert.deepEqual(c.all().find((s) => s.labels.path === 'other')?.value, 50)
})

test('a recent quantile is read over a window, from what was observed in it', () => {
  const h = new Histogram('test_turns', 'Turns.')
  for (let i = 1; i <= 100; i++) h.observe({ kind: 'agent_turn' }, i, 1000 + i)
  h.observe({ kind: 'inbound' }, 999, 1200)
  const only = new Histogram('test_only', 'Only turns kept.', { remember: (l) => l.kind === 'agent_turn' })
  only.observe({ kind: 'inbound' }, 1)
  assert.equal(only.quantile(0.5, 0), undefined, 'counted in its buckets but not kept for quantiles')
  assert.equal(only.lines().at(-1), `test_only_count{replica="${REPLICA}",kind="inbound"} 1`)
  const turns = (l: Record<string, string>) => l.kind === 'agent_turn'
  assert.deepEqual(h.quantile(0.95, 0, turns), { value: 95, count: 100 })
  assert.deepEqual(h.quantile(0.5, 0, turns), { value: 50, count: 100 })
  assert.deepEqual(h.quantile(0.95, 1090, turns), { value: 100, count: 10 }, 'only what came after the window began')
  assert.equal(h.quantile(0.95, 5000), undefined)
})

test('/metrics is off without a token, refused without the right one, and compared in constant time', opts, async () => {
  assert.equal(metricsAccess('Bearer x', ''), 'off')
  assert.equal(metricsAccess(undefined, 'secret'), 'refused')
  assert.equal(metricsAccess('Bearer secreT', 'secret'), 'refused')
  assert.equal(metricsAccess('Basic secret', 'secret'), 'refused')
  assert.equal(metricsAccess('bearer secret', 'secret'), 'ok')
  delete process.env.IMPULSE_METRICS_TOKEN
  assert.equal((await scrape()).status, 404)
  process.env.IMPULSE_METRICS_TOKEN = TOKEN
  assert.equal((await scrape('')).status, 401)
  assert.equal((await scrape('Bearer wrong')).status, 401)
  const ok = await scrape()
  assert.equal(ok.status, 200)
  assert.equal(ok.type, 'text/plain; version=0.0.4; charset=utf-8')
  assert.match(ok.text, /^# HELP impulse_job_seconds /m)
  assert.equal(value(ok.text, 'impulse_db_up'), 1)
})

// ---- Read from Postgres -----------------------------------------------------------------------------------------

test('the queue, running and dead jobs, the live queue and the database size are read from Postgres', opts, async () => {
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000)
  await jobs.add('agent_turn', 'u-wait', {}, minutesAgo(3))
  await jobs.add('agent_turn', 'u-wait2', {}, minutesAgo(1))
  await jobs.add('initiative', 'u-later', {}, minutesAgo(2), 1)
  await jobs.add('agent_turn', 'u-future', {}, new Date(Date.now() + 60_000))
  const running = await jobs.add('group_turn', null, {})
  await q(`UPDATE jobs SET locked_at = now(), heartbeat_at = now(), locked_by = 'x' WHERE id = $1`, [running])
  const dead = await jobs.add('schedules', null, {})
  await q(`UPDATE jobs SET done_at = now() - interval '5 minutes', attempts = 5, error = 'boom' WHERE id = $1`, [dead])
  const old = await jobs.add('schedules', null, {})
  await q(`UPDATE jobs SET done_at = now() - interval '2 hours', attempts = 5, error = 'boom' WHERE id = $1`, [old])
  const fine = await jobs.add('schedules', null, {})
  await q(`UPDATE jobs SET done_at = now(), attempts = 1 WHERE id = $1`, [fine])
  const { text } = await scrape()
  assert.equal(value(text, 'impulse_queue_waiting', { kind: 'agent_turn', priority: '0' }), 2, 'what is due, not what is set for later')
  assert.ok(Math.abs(value(text, 'impulse_queue_oldest_seconds', { kind: 'agent_turn', priority: '0' })! - 180) <= 2)
  assert.equal(value(text, 'impulse_queue_waiting', { kind: 'initiative', priority: '1' }), 1)
  assert.equal(value(text, 'impulse_jobs_running', { kind: 'group_turn' }), 1)
  assert.equal(value(text, 'impulse_jobs_dead', { kind: 'schedules' }), 1, 'closed undone in the last hour only')
  assert.ok(value(text, 'impulse_notify_queue_usage')! >= 0)
  assert.ok(value(text, 'impulse_db_bytes')! > 0)
  assert.match(text, /^impulse_db_table_bytes\{replica="[^"]+",table="[a-z_]+"\} \d+$/m)
  assert.ok(value(text, 'impulse_db_pool_connections', { state: 'in_use' })! >= 0)
  assert.equal(value(text, 'impulse_live_streams'), 0)
})

test('Postgres is read at most every 15 s, once however many ask, and a scrape still answers when it cannot be', opts, async (t) => {
  forgetDb()
  let reads = 0
  const real = jobs.gauges
  t.mock.method(jobs, 'gauges', async () => (reads++, real()))
  await Promise.all([dbFigures(), dbFigures(), dbFigures()])
  await dbFigures()
  assert.equal(reads, 1)
  await dbFigures(Date.now() + 16_000)
  assert.equal(reads, 2)
  forgetDb()
  t.mock.method(jobs, 'gauges', async () => { throw new Error('the database went away') })
  modelCalls.inc({ status: '200' })
  const { status, text } = await scrape()
  assert.equal(status, 200)
  assert.equal(value(text, 'impulse_db_up'), 0)
  assert.equal(value(text, 'impulse_model_calls_total', { status: '200' }), 1, 'what was counted is still there')
})

// ---- The hooks --------------------------------------------------------------------------------------------------

test('every job is timed by kind, a reply included, and so is a claim', opts, async () => {
  onJob('metrics_test', async () => {})
  onJob('metrics_fails', async () => { throw new Error('no') })
  await runJob({ id: await jobs.add('metrics_test', null, {}), kind: 'metrics_test', userId: null, payload: {}, attempts: 1 })
  await runJob({ id: await jobs.add('metrics_fails', null, {}), kind: 'metrics_fails', userId: null, payload: {}, attempts: 1 })
  const { text } = await scrape()
  assert.equal(value(text, 'impulse_job_seconds_count', { kind: 'metrics_test' }), 1)
  assert.equal(value(text, 'impulse_job_seconds_count', { kind: 'metrics_fails' }), 1, 'a job that fails is timed too')
  await assert.rejects(timed(claimSeconds, {}, Promise.reject(new Error('claim failed'))))
  assert.equal(claimSeconds.lines().find((l) => l.startsWith('impulse_job_claim_seconds_count')), `impulse_job_claim_seconds_count{replica="${REPLICA}"} 1`)
  assert.equal(jobSeconds.quantile(0.5, 0), undefined, 'only replies are kept for the recent quantiles')
})

test('model calls are counted by their result, and only real failures count against the model', opts, async () => {
  const answer = { content: [{ type: 'text', text: '{"ok":true}' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
  const fails: unknown[] = [Object.assign(new Error('overloaded'), { status: 529 }), Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' }), new Error('fetch failed')]
  setModelClient({ messages: { create: async () => { const f = fails.shift(); if (f) throw f; return answer } } })
  for (let i = 0; i < 3; i++) await assert.rejects(decide({ purpose: 'test', system: 's', input: 'i', schema: {} }))
  assert.deepEqual(await decide({ purpose: 'test', system: 's', input: 'i', schema: {} }), { ok: true })
  await assert.rejects(modelCall(Promise.reject(Object.assign(new Error('rate'), { status: 429 }))))
  assert.deepEqual(Object.fromEntries(modelCalls.all().map((s) => [s.labels.status, s.value])), { 529: 1, timeout: 1, network: 1, 200: 1, 429: 1 })
  assert.deepEqual(['200', '429', '529', '400', 'timeout'].map(modelFailed), [false, false, true, true, true])
  assert.equal(modelResult(Object.assign(new Error('x'), { name: 'AbortError' })), 'timeout')
})

test('each part a channel takes or refuses is counted by channel and the code it gave, and a lost job is not a refusal', async () => {
  const ok = new FakeChannel('whatsapp')
  await deliver(ok, 't', { kind: 'text', text: 'hello' })
  const refusing = new FakeChannel('imessage')
  refusing.send = async () => { throw new Error('Linq POST /chats 422: bad number') }
  await assert.rejects(deliver(refusing, 't', { kind: 'text', text: 'hi' }))
  const meta = new FakeChannel('whatsapp')
  meta.send = async () => { throw new Error('WhatsApp send failed (#131047): Re-engagement message') }
  await assert.rejects(deliver(meta, 't', { kind: 'text', text: 'hi' }))
  const { holding, JobLost } = await import('../src/held.ts')
  await assert.rejects(holding('j', async () => false, () => deliver(ok, 't', { kind: 'text', text: 'late' })), JobLost)
  assert.deepEqual(sends.all().map((s) => [s.labels.channel, s.labels.result, s.value]).sort(), [['imessage', '422', 1], ['whatsapp', '131047', 1], ['whatsapp', 'ok', 1]])
})

test('webhooks are counted by source and status, an unreadable body as a failure, a made-up path as "other"', opts, async (t) => {
  Object.assign(config.telegram, { secret: 'test-telegram-secret' })
  const post = (path: string, body: string, secret = 'test-telegram-secret') =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret }, body })
  assert.equal((await post('/api/webhooks/telegram', '{}', 'wrong')).status, 401)
  assert.equal((await post('/api/webhooks/telegram', 'not json')).status, 200)
  assert.equal((await post('/api/webhooks/no-such-thing', '{}')).status, 404)
  // The database cannot take the message: answered 500, so the provider sends it again.
  const msg = JSON.stringify({ update_id: 1, message: { message_id: 7, date: 1, chat: { id: 42, type: 'private' }, from: { id: 42, first_name: 'A' }, text: 'hi' } })
  t.mock.method(db(), 'connect', async () => { throw new Error('the database went away') })
  assert.equal((await post('/api/webhooks/telegram', msg)).status, 500)
  t.mock.restoreAll()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(webhooks.all().map((s) => [s.labels.source, s.labels.status, s.value]).sort(), [['other', '404', 1], ['telegram', '200', 1], ['telegram', '401', 1], ['telegram', '500', 1]])
  assert.deepEqual(webhookUnreadable.all().map((s) => [s.labels.source, s.value]), [['telegram', 1]])
  assert.deepEqual(['/api/webhooks/twilio/sms', '/api/webhooks/twilio/voice/', '/api/webhooks/../admin', '/api/webhooks/linq'].map(webhookSource), ['twilio/sms', 'twilio/voice', 'other', 'linq'])
})

test('the pool is watched: in use, waiting, and the longest stretch anything waited without a break', () => {
  const p = { totalCount: 10, idleCount: 2, waitingCount: 0 }
  watchPool(p, 60_000)
  samplePool(1000)
  p.waitingCount = 3
  samplePool(2000)
  samplePool(9000)
  p.waitingCount = 0
  samplePool(10_000)
  p.waitingCount = 1
  samplePool(11_000)
  samplePool(13_000)
  assert.deepEqual(poolNow({ take: true }), { total: 10, inUse: 8, waiting: 1, longestWaitS: 7 })
  p.waitingCount = 0
  samplePool(14_000)
  assert.equal(poolNow()!.longestWaitS, 0, 'taken, and nothing has waited since')
  // The real pool again, as db/pool.ts hands it over.
  watchPool(db())
})

// ---- The owner's dashboard ----------------------------------------------------------------------------------------

test('the dashboard shows the same health figures, to the people who run Impulse only', opts, async () => {
  const { users } = await import('../src/db/repo.ts')
  const { hashToken } = await import('../src/web/tokens.ts')
  const signedIn = async (phone: string) => {
    const u = await users.create(phone, { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: `m${phone.slice(-4)}@mail.impulse.you` })
    await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(`tok-${u.id}`), u.id])
    return `imp_s=tok-${u.id}`
  }
  const owner = await signedIn('+12025550100')
  const someone = await signedIn('+12025550199')
  const keep = process.env.IMPULSE_ADMIN_PHONES
  process.env.IMPULSE_ADMIN_PHONES = '+12025550100'
  try {
    jobSeconds.observe({ kind: 'agent_turn' }, 2)
    jobSeconds.observe({ kind: 'agent_turn' }, 8)
    jobSeconds.observe({ kind: 'inbound' }, 50)
    modelCalls.inc({ status: '200' }, 9)
    modelCalls.inc({ status: '529' })
    sends.inc({ channel: 'whatsapp', result: 'ok' }, 4)
    sends.inc({ channel: 'whatsapp', result: '131047' })
    webhooks.inc({ source: 'linq', status: '200' }, 3)
    webhooks.inc({ source: 'linq', status: '500' })
    webhookUnreadable.inc({ source: 'linq' })
    await jobs.add('agent_turn', 'u-wait', {}, new Date(Date.now() - 90_000))
    const get = (cookie: string | undefined) => fetch(`${base}/api/admin/health`, { headers: cookie ? { cookie } : {} })
    assert.equal((await get(undefined)).status, 401)
    assert.equal((await get(someone)).status, 404)
    const r = await get(owner)
    assert.equal(r.status, 200)
    const h = (await r.json()) as Record<string, any>
    assert.equal(h.replica, REPLICA.slice(0, 8))
    assert.deepEqual(h.replies, { p50: 2, p95: 8, count: 2 })
    assert.deepEqual(h.model, { calls: 10, failed: 1 })
    assert.deepEqual(h.channels, [{ channel: 'whatsapp', sent: 4, refused: 1 }])
    assert.deepEqual(h.webhooks, { taken: 3, failed: 2 })
    assert.equal(h.liveStreams, 0)
    assert.ok(h.pool.total >= 1)
    assert.deepEqual([h.db.waiting, h.db.later, h.db.dead], [1, 0, 0])
    assert.ok(h.db.oldestS >= 89 && h.db.oldestS <= 92)
    assert.ok(h.db.dbMb > 0 && h.db.tables.length > 0)
  } finally {
    if (keep === undefined) delete process.env.IMPULSE_ADMIN_PHONES
    else process.env.IMPULSE_ADMIN_PHONES = keep
  }
})

test('the dashboard still shows what this copy counted when Postgres cannot be read', opts, async (t) => {
  forgetDb()
  t.mock.method(jobs, 'gauges', async () => { throw new Error('the database went away') })
  const { health } = await import('../src/metrics.ts')
  const h = await health()
  assert.equal(h.db, null)
  assert.deepEqual(h.replies, { p50: null, p95: null, count: 0 })
})
