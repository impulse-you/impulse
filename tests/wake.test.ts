// Waking idle workers (src/db/wake.ts, src/db/listen.ts, worker.ts): a job queued on any copy starts at once, a job
// queued for later starts when it comes due, and an idle copy asks the database for work only every few seconds.
// The workers' own every-few-seconds ask is set to a minute here, so each test shows what woke them.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { closeDb, q, tx } from '../src/db/pool.ts'
import { jobs } from '../src/db/repo.ts'
import { createWaker, JOBS_CHANNEL, sentWakes } from '../src/db/wake.ts'
import { createListener, listener } from '../src/db/listen.ts'
import { onJob, stopWorker, workLoop } from '../src/worker.ts'
import { leaving } from '../src/replica.ts'
import '../src/routes.ts'
import { ticks } from '../src/ticks.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(f: () => boolean, what: string, ms = 3000) {
  const t0 = Date.now()
  while (!f()) {
    if (Date.now() - t0 > ms) assert.fail(`waited ${ms} ms for ${what}`)
    await sleep(5)
  }
  return Date.now() - t0
}

// ---- The waker on its own ----------------------------------------------------------------------------------------

test('a wake ends a sleep at once, and a sleep with no wake runs its length', async () => {
  const w = createWaker()
  const t0 = Date.now()
  const s = w.sleep(5_000)
  w.wake()
  await s
  assert.ok(Date.now() - t0 < 100)
  const t1 = Date.now()
  await w.sleep(60)
  assert.ok(Date.now() - t1 >= 55)
  w.stop()
})

test('a job heard due later wakes the workers when it comes due, soonest first, each once', (t) => {
  // On a clock of the test's own: with real timers, a machine under load fired the first timer after the second
  // moment had passed too (the two then rightly make one wake), or woke twice between two looks of a polling wait.
  // Neither is wrong of the waker, so the test moves time itself and looks at each moment exactly.
  const start = 1_000_000
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: start })
  const w = createWaker()
  const g0 = w.generation()
  w.heard(String(start + 600))
  w.heard(String(start + 300))
  w.heard(String(start + 300)) // the same moment again
  assert.deepEqual(w.pending(), [start + 300, start + 600])
  t.mock.timers.tick(299)
  assert.equal(w.generation(), g0, 'not before the first moment')
  t.mock.timers.tick(1)
  assert.equal(w.generation(), g0 + 1, 'the first moment, once')
  assert.deepEqual(w.pending(), [start + 600])
  t.mock.timers.tick(299)
  assert.equal(w.generation(), g0 + 1, 'not before the second')
  t.mock.timers.tick(1)
  assert.equal(w.generation(), g0 + 2, 'the second, once')
  assert.deepEqual(w.pending(), [])
  t.mock.timers.tick(3600_000)
  assert.equal(w.generation(), g0 + 2, 'nothing more')
  w.heard('') // due now
  assert.equal(w.generation(), g0 + 3)
  w.heard('not a time')
  assert.equal(w.generation(), g0 + 4, 'anything else is taken as now')
  w.stop()
})

// ---- Sending the wake -------------------------------------------------------------------------------------------

test('a job queued in a transaction is announced once it commits, and never if it rolls back', opts, async () => {
  const other = createListener()
  const heard: string[] = []
  const off = other.subscribe(JOBS_CHANNEL, (p) => heard.push(p))
  await other.ready()
  try {
    await tx(async (c) => {
      await jobs.add('wake_test', null, {}, undefined, 0, c)
      await sleep(150)
      assert.deepEqual(heard, [], 'not before it is committed')
    })
    await sentWakes()
    await until(() => heard.length === 1, 'the wake after commit')
    assert.equal(heard[0], '', 'due now')
    await tx(async (c) => {
      await jobs.add('wake_test', null, {}, undefined, 0, c)
      throw new Error('changed my mind')
    }).catch(() => {})
    const due = Date.now() + 60_000
    await jobs.add('wake_test', null, {}, new Date(due))
    await sentWakes()
    await until(() => heard.length === 2, 'the later one')
    assert.ok(Math.abs(Number(heard[1]) - due) <= 100, 'said with when it is due')
  } finally {
    await off()
    await other.close()
  }
})

// ---- The workers ----------------------------------------------------------------------------------------------

const periodic = ticks.splice(0)
const ran: Array<{ id: string; at: number }> = []
let claims = 0
/** Set, the next claim takes one job whatever it was asked for, as a claim the per-person rules cut short. */
let shortOnce = false
/** Jobs of kind wake_slow wait for this before they end. */
let release: () => void = () => {}
let slow = new Promise<void>((r) => (release = r))
let loop: Promise<void> | undefined
const real = jobs.claimMany
before(async () => {
  if (!hasDb) return
  await wipe()
  process.env.IMPULSE_INITIATIVE = '0'
  process.env.IMPULSE_CLAIM_POLL_MS = '60000'
  onJob('wake_test', async (job) => void ran.push({ id: job.id, at: Date.now() }))
  onJob('wake_slow', async (job) => {
    ran.push({ id: job.id, at: Date.now() })
    await slow
  })
  jobs.claimMany = (async (...a: Parameters<typeof real>) => {
    claims++
    if (shortOnce) {
      shortOnce = false
      a[1] = 1
    }
    return real.apply(jobs, a)
  }) as typeof real
  loop = workLoop(4)
  await until(() => listener.up(), 'the worker to listen')
  // The first ask, made as the loop starts, is over.
  await sleep(300)
})
after(async () => {
  stopWorker()
  await loop
  jobs.claimMany = real
  ticks.push(...periodic)
  leaving.now = false
  delete process.env.IMPULSE_CLAIM_POLL_MS
  if (hasDb) await closeDb()
})

/** Queues a job as another copy would: written there, and announced there, never through this copy's own code. */
async function fromAnotherCopy(runAt?: Date, kind = 'wake_test'): Promise<string> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL })
  await c.connect()
  try {
    const { rows: [r] } = await c.query<{ id: string }>(`INSERT INTO jobs (id, kind, user_id, payload, run_at) VALUES (gen_random_uuid()::text, $2, NULL, '{}', $1) RETURNING id`, [runAt ?? new Date(), kind])
    await c.query(`SELECT pg_notify($1, $2)`, [JOBS_CHANNEL, runAt ? String(+runAt) : ''])
    return r!.id
  } finally {
    await c.end()
  }
}

test('an idle copy asks the database for work only when woken, not four times a second', opts, async () => {
  const before = claims
  await sleep(2_000)
  assert.ok(claims - before <= 1, `asked ${claims - before} times in 2 s with nothing to do`)
})

test('a job queued on another copy starts here at once', opts, async () => {
  const t0 = Date.now()
  const id = await fromAnotherCopy()
  await until(() => ran.some((r) => r.id === id), 'the job to run', 2000)
  const ms = ran.find((r) => r.id === id)!.at - t0
  assert.ok(ms < 1_000, `started ${ms} ms after it was queued`)
})

test('a job queued here starts at once', opts, async () => {
  const t0 = Date.now()
  const id = await jobs.add('wake_test', null, {})
  await until(() => ran.some((r) => r.id === id), 'the job to run', 2000)
  assert.ok(ran.find((r) => r.id === id)!.at - t0 < 1_000)
})

test('a job queued for later starts when it comes due', opts, async () => {
  const due = new Date(Date.now() + 700)
  const id = await fromAnotherCopy(due)
  await until(() => ran.some((r) => r.id === id), 'the job to run', 3000)
  const late = ran.find((r) => r.id === id)!.at - +due
  assert.ok(late >= -5 && late < 500, `started ${late} ms after it came due`)
})

test('a claim cut short by the per-person rules is followed by another at once, not by the next ask', opts, async () => {
  // Two long jobs are waiting; the first claim takes only one of them, though two workers are free.
  const [a] = await q<{ id: string }>(`INSERT INTO jobs (id, kind, user_id, payload) VALUES (gen_random_uuid()::text, 'wake_slow', NULL, '{}') RETURNING id`)
  const [b] = await q<{ id: string }>(`INSERT INTO jobs (id, kind, user_id, payload) VALUES (gen_random_uuid()::text, 'wake_slow', NULL, '{}') RETURNING id`)
  shortOnce = true
  await fromAnotherCopy()
  await until(() => [a!.id, b!.id].every((id) => ran.some((r) => r.id === id)), 'both long jobs to start while the first still runs', 2000)
  release()
  slow = new Promise<void>((r) => (release = r))
})

test('a copy whose listening connection is lost still finds work, and listens again', opts, async () => {
  const { listenLost, render } = await import('../src/metrics.ts')
  const lostBefore = listenLost.all().reduce((n, s) => n + s.value, 0)
  const pid = (listener.client() as unknown as { processID: number }).processID
  await q(`SELECT pg_terminate_backend($1)`, [pid])
  // Queued with no announcement at all: found by asking while not listening, or on coming back.
  const { id } = (await q<{ id: string }>(`INSERT INTO jobs (id, kind, user_id, payload) VALUES (gen_random_uuid()::text, 'wake_test', NULL, '{}') RETURNING id`))[0]!
  await until(() => ran.some((r) => r.id === id), 'the job to run', 3000)
  await until(() => listener.up(), 'listening again', 5000)
  assert.equal(listenLost.all().reduce((n, s) => n + s.value, 0), lostBefore + 1, 'the loss is counted once')
  assert.match(await render(), /^impulse_listening\{[^}]*\} 1$/m)
  const again = await fromAnotherCopy()
  await until(() => ran.some((r) => r.id === again), 'woken again', 2000)
})

// Last: it stops the workers.
test('a copy that is stopping tells the other copies when a job of its own ends', opts, async () => {
  const id = await fromAnotherCopy(undefined, 'wake_slow')
  await until(() => ran.some((r) => r.id === id), 'the long job to start')
  const other = createListener()
  const heard: string[] = []
  const off = other.subscribe(JOBS_CHANNEL, (p) => heard.push(p))
  await other.ready()
  try {
    stopWorker()
    release()
    await loop
    await sentWakes()
    await until(() => heard.includes(''), 'the others told')
  } finally {
    await off()
    await other.close()
  }
})
