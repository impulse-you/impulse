// Background work must never stop without a word while the app looks well. A query that hangs (a lock held by a
// stuck transaction, a slow plan) is cut off, a pass that never ends lets go of its turn and says so, and /health
// answers 503 when this copy's work loop or, on the leader, a pass has gone quiet.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { closeDb, q } from '../src/db/pool.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

test('a query waiting on a lock held by a stuck transaction gives up instead of waiting for ever', opts, async () => {
  await q(`INSERT INTO users (id, phone, status, time_zone, agent_email) VALUES ('stuck-1', '+12025550001', 'active', 'UTC', 's1@mail.impulse.you')`)
  // Another connection takes the row and never lets go, as a transaction left open by a stalled process does.
  const other = new pg.Client({ connectionString: process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL })
  await other.connect()
  try {
    await other.query('BEGIN')
    await other.query(`UPDATE users SET name = 'x' WHERE id = 'stuck-1'`)
    const t0 = Date.now()
    await assert.rejects(q(`UPDATE users SET name = 'y' WHERE id = 'stuck-1'`), /lock timeout/)
    assert.ok(Date.now() - t0 < 10_000, 'it gave up within seconds')
  } finally {
    await other.query('ROLLBACK').catch(() => {})
    await other.end()
  }
})

test('a statement that runs too long is cancelled by the database', opts, async () => {
  const c = await (await import('../src/db/pool.ts')).db().connect()
  try {
    // The limit, read from the session the pool hands out: about 30 s for statements and 5 s for locks.
    const { rows: [s] } = await c.query<{ st: string; lt: string; it: string }>(`SELECT current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt, current_setting('idle_in_transaction_session_timeout') AS it`)
    assert.equal(s!.st, '30s')
    assert.equal(s!.lt, '5s')
    assert.equal(s!.it, '1min')
    // A job that needs longer sets its own limit for its own transaction.
    await c.query('BEGIN')
    await c.query(`SET LOCAL statement_timeout = '100ms'`)
    await assert.rejects(c.query('SELECT pg_sleep(1)'), /statement timeout/)
    await c.query('ROLLBACK')
  } finally {
    c.release()
  }
})

const alerts = async (key: string) => Number((await q<{ n: string }>(`SELECT count(*) n FROM limits WHERE key = $1`, [`alert:${key}`]))[0]!.n)

test('a pass that never ends lets go of its turn at its deadline, says so, and the next one runs', opts, async () => {
  const { runPass, closePassLocks } = await import('../src/passes.ts')
  try {
    // A call inside it that never returns.
    const hung = runPass('stuck-pass', () => new Promise(() => {}), 100)
    assert.equal(await runPass('stuck-pass', async () => {}, 100), false, 'while it runs, it is not started again')
    assert.equal(await hung, true)
    assert.equal(await alerts('pass-stuck:stuck-pass'), 1, 'the owner is told')
    let ran = false
    assert.equal(await runPass('stuck-pass', async () => { ran = true }, 100), true, 'the next one runs')
    assert.equal(ran, true)
  } finally {
    await closePassLocks()
  }
})

test('/health answers 503 when the work loop or a frequent pass on the leader goes quiet, and 200 otherwise', opts, async () => {
  const live = await import('../src/liveness.ts')
  const { passEnded } = await import('../src/passes.ts')
  live.resetLiveness()
  const t0 = 1_000_000
  try {
    assert.equal(live.unwell(t0), undefined, 'no loop here (IMPULSE_WORKER=0): nothing to judge')
    live.loopTurned(t0)
    assert.equal(live.unwell(t0 + 60_000), undefined)
    assert.match(live.unwell(t0 + 3 * 60_000) ?? '', /work loop/, 'a loop stuck for three minutes')
    live.loopTurned(t0 + 3 * 60_000)
    // It leads: the schedules pass runs every 5 s, retention every hour.
    live.leads(true, [{ name: 'schedules', everyMs: 5_000 }, { name: 'retention', everyMs: 3600_000 }], t0 + 3 * 60_000)
    assert.equal(live.unwell(t0 + 3 * 60_000 + 1000), undefined, 'just took the lead: given time')
    live.loopTurned(t0 + 6 * 60_000)
    assert.match(live.unwell(t0 + 6 * 60_000) ?? '', /schedules pass/, 'leading, and the schedules pass has not ended for three minutes')
    passEnded.set('schedules', t0 + 6 * 60_000 - 1000)
    assert.equal(live.unwell(t0 + 6 * 60_000), undefined, 'the hourly pass is judged by its deadline, not here')
    live.leads(false, [], t0 + 9 * 60_000)
    live.loopTurned(t0 + 9 * 60_000)
    assert.equal(live.unwell(t0 + 9 * 60_000), undefined, 'no longer leading: its passes are another copy\'s')
    live.loopStopping()
    assert.equal(live.unwell(t0 + 20 * 60_000), undefined, 'a copy that is stopping is meant to go quiet')
  } finally {
    live.resetLiveness()
    passEnded.delete('schedules')
  }
})

test('the owner hears when work waits five minutes, when jobs die, and when a reply is given up on', opts, async () => {
  const { watchQueue, reportOrphans } = await import('../src/worker.ts')
  const { gaveUp } = await import('../src/agent/turn.ts')
  await q(`INSERT INTO jobs (id, kind, payload, run_at) VALUES ('fresh', 'probe', '{}', now() - interval '1 minute')`)
  assert.ok((await watchQueue()) < 5 * 60_000)
  assert.equal(await alerts('queue-old'), 0, 'a minute is not news')
  await q(`INSERT INTO jobs (id, kind, payload, run_at) VALUES ('old', 'probe', '{}', now() - interval '6 minutes')`)
  assert.ok((await watchQueue()) > 5 * 60_000)
  assert.equal(await alerts('queue-old'), 1)
  // A job whose worker died on its last try.
  await q(`INSERT INTO jobs (id, kind, payload, attempts, locked_at, locked_by, heartbeat_at) VALUES ('dead', 'probe', '{}', 5, now() - interval '10 minutes', 'w', now() - interval '10 minutes')`)
  await reportOrphans()
  assert.equal(await alerts('jobs-dead'), 1)
  await gaveUp('nobody', new Date())
  assert.equal(await alerts('gave-up'), 1)
})

test('/health itself says 503 with the reason, and 200 when the copy is well', opts, async () => {
  const { handle } = await import('../src/server.ts')
  const { createServer } = await import('node:http')
  const live = await import('../src/liveness.ts')
  const server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  try {
    live.resetLiveness()
    live.loopTurned()
    assert.equal((await fetch(`${base}/health`)).status, 200)
    live.loopTurned(Date.now() - 5 * 60_000)
    const r = await fetch(`${base}/health`)
    assert.equal(r.status, 503)
    assert.match(String(((await r.json()) as { why?: string }).why), /work loop/)
  } finally {
    live.resetLiveness()
    await new Promise((r) => server.close(r))
  }
})

test('a pass that hangs every time it runs is still reported by /health after its deadline lets it go', opts, async () => {
  const { runPass, closePassLocks } = await import('../src/passes.ts')
  const live = await import('../src/liveness.ts')
  live.resetLiveness()
  try {
    const t = Date.now()
    live.loopTurned(t)
    live.leads(true, [{ name: 'always-hangs', everyMs: 5_000 }], t - 3 * 60_000)
    assert.equal(await runPass('always-hangs', () => new Promise(() => {}), 50), true)
    live.loopTurned(t + 60_000)
    assert.match(live.unwell(t + 60_000) ?? '', /always-hangs pass/, 'letting it go is not an end')
  } finally {
    live.resetLiveness()
    await closePassLocks()
  }
})

test('a reply wake whose one-at-a-time check cannot be made is left free, its try not spent', opts, async () => {
  const { jobs, users } = await import('../src/db/repo.ts')
  const u = await users.create('+12025550061', { status: 'active', agentEmail: 'stall61@mail.impulse.you' })
  const id = await jobs.add('agent_turn', u.id, {})
  // Another connection is taking the person's turn and has not finished, past the lock limit.
  const other = new pg.Client({ connectionString: process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL })
  await other.connect()
  try {
    await other.query('BEGIN')
    await other.query(`INSERT INTO running_turns (user_id, job_id, holder) VALUES ($1, 'elsewhere', 'copy-z/1')`, [u.id])
    await assert.rejects(jobs.claim('copy-a'), /lock timeout/)
    await other.query('ROLLBACK')
  } finally {
    await other.end()
  }
  const [row] = await q<{ locked: boolean; attempts: number }>(`SELECT locked_at IS NOT NULL AS locked, attempts FROM jobs WHERE id = $1`, [id])
  assert.deepEqual(row, { locked: false, attempts: 0 }, 'free for the next claim, its try not spent')
  assert.equal((await jobs.claim('copy-a'))?.id, id)
})
