// The job kinds #304 adds are queued through queueOrRun (src/runnow.ts): on an ordinary copy they are jobs like any
// other, and on a preview that shares the production database with live copies on older code, they run in place
// and never reach jobs, where a live worker would fail on a kind it does not know. decideLater (agent/claude.ts)
// hands its answer to the job registered for `then`, once.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q, tx } from '../src/db/pool.ts'
import { users, type Job } from '../src/db/repo.ts'
import { handlerOf, inlineIdle, onJob, queueOrRun, runsInline } from '../src/runnow.ts'
import { decideLater, setModelClient } from '../src/agent/claude.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0
const someone = async () => (await users.create(`+9198000073${String(++n).padStart(2, '0')}`, { status: 'active', timeZone: 'Asia/Kolkata', agentEmail: `rn${n}@mail.impulse.you` })).id
const saved = { inline: process.env.IMPULSE_RUN_INLINE, worker: process.env.IMPULSE_WORKER }
const inline = (on: boolean) => {
  if (on) Object.assign(process.env, { IMPULSE_RUN_INLINE: '1', IMPULSE_WORKER: '0' })
  else delete process.env.IMPULSE_RUN_INLINE
}
const ran: Job[] = []
onJob('test_new_kind', async (job) => void ran.push(job))
onJob('test_failing_kind', async () => {
  throw new Error('the handler failed')
})
const jobsOf = () => q<{ id: string; kind: string; user_id: string | null; payload: unknown; priority: number; run_at: Date }>(`SELECT id, kind, user_id, payload, priority, run_at FROM jobs WHERE kind LIKE 'test_%' ORDER BY created_at`)

beforeEach(async () => {
  ran.length = 0
  if (hasDb) await wipe()
})
afterEach(() => {
  for (const [k, v] of [['IMPULSE_RUN_INLINE', saved.inline], ['IMPULSE_WORKER', saved.worker]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  setModelClient(undefined)
})
after(async () => {
  if (hasDb) await closeDb()
})

test('a copy runs the new kinds in place only when asked to and running no workers of its own', () => {
  inline(false)
  assert.equal(runsInline(), false)
  process.env.IMPULSE_RUN_INLINE = '1'
  process.env.IMPULSE_WORKER = '1'
  assert.equal(runsInline(), false, 'a copy with workers runs its own jobs')
  delete process.env.IMPULSE_WORKER
  assert.equal(runsInline(), false, 'workers are on unless switched off')
  process.env.IMPULSE_WORKER = '0'
  assert.equal(runsInline(), true)
  assert.equal(typeof handlerOf('test_new_kind'), 'function', 'the worker finds what onJob registered')
})

test('normally a new kind is queued as a job, with its time and priority, in the caller’s transaction', opts, async () => {
  inline(false)
  const u = await someone()
  const at = new Date(Date.now() + 3600_000)
  const id = await queueOrRun('test_new_kind', u, { day: '2026-12-05' }, { runAt: at, priority: 1 })
  assert.ok(id)
  const [job] = await jobsOf()
  assert.deepEqual([job!.id, job!.kind, job!.user_id, job!.payload, job!.priority, job!.run_at.getTime()], [id, 'test_new_kind', u, { day: '2026-12-05' }, 1, at.getTime()])
  await assert.rejects(tx(async (c) => {
    await queueOrRun('test_new_kind', u, { rolled: 'back' }, { c })
    throw new Error('the rest failed')
  }), /the rest failed/)
  assert.equal((await jobsOf()).length, 1, 'a transaction that rolls back queues nothing')
  assert.equal(ran.length, 0, 'nothing ran here')
})

test('a fixed id queues a job once while it is kept: every push of the half hour is one sync', opts, async () => {
  inline(false)
  const u = await someone()
  const id = `test_mail_sync:conn-1:${Math.floor(Date.now() / 1_800_000)}`
  assert.equal(await queueOrRun('test_new_kind', u, { first: true }, { id }), id)
  assert.equal(await queueOrRun('test_new_kind', u, { second: true }, { id }), id)
  assert.deepEqual((await jobsOf()).map((j) => [j.id, j.payload]), [[id, { first: true }]])
})

test('inline, a new kind runs in place at once and nothing is written to jobs', opts, async () => {
  inline(true)
  const u = await someone()
  const id = await queueOrRun('test_new_kind', u, { day: '2026-12-05' }, { runAt: new Date(Date.now() + 3600_000), priority: 1 })
  assert.equal(id, undefined)
  assert.deepEqual(ran.map((j) => [j.kind, j.userId, j.payload, j.attempts, j.holder]), [['test_new_kind', u, { day: '2026-12-05' }, 0, undefined]])
  assert.match(ran[0]!.id, /^inline:/)
  await queueOrRun('test_new_kind', u, { again: true }, { id: 'fixed-1' })
  await queueOrRun('test_new_kind', u, { again: true }, { id: 'fixed-1' })
  assert.equal(ran.length, 3, 'a fixed id runs each time: nothing is kept to say it ran')
  assert.deepEqual(await q(`SELECT 1 FROM jobs`), [], 'the live workers never see a kind they do not know')
  await assert.rejects(queueOrRun('test_failing_kind', u, {}), /the handler failed/, 'with no transaction, its error reaches the caller')
  await assert.rejects(queueOrRun('test_unknown_kind', u, {}), /no handler for job test_unknown_kind/)
})

test('inline, a new kind queued in a transaction runs once it has committed, and never when it rolls back', opts, async () => {
  inline(true)
  const u = await someone()
  await tx(async (c) => {
    await c.query(`INSERT INTO days (user_id, day, text) VALUES ($1, '2026-12-05', 'written with it')`, [u])
    await queueOrRun('test_new_kind', u, { committed: true }, { c })
    assert.equal(ran.length, 0, 'not before the commit')
  })
  const t0 = Date.now()
  while (!ran.length && Date.now() - t0 < 2000) await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(ran.map((j) => j.payload), [{ committed: true }])
  await assert.rejects(tx(async (c) => {
    await queueOrRun('test_new_kind', u, { rolled: 'back' }, { c })
    throw new Error('the rest failed')
  }))
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(ran.length, 1, 'rolled back: never run')
  // Its error has no caller waiting: it is logged, and the caller's work stands.
  const logged: unknown[] = []
  const was = console.error
  console.error = (...a: unknown[]) => void logged.push(a.join(' '))
  try {
    await tx(async (c) => void (await queueOrRun('test_failing_kind', u, {}, { c })))
    const t1 = Date.now()
    while (!logged.length && Date.now() - t1 < 2000) await new Promise((r) => setTimeout(r, 5))
  } finally {
    console.error = was
  }
  assert.match(String(logged[0]), /\[inline\] test_failing_kind failed:.*the handler failed/)
  assert.deepEqual(await q(`SELECT 1 FROM jobs`), [])
})

test('inlineIdle waits for the jobs run in place after a commit, and for what they start', opts, async () => {
  inline(true)
  const u = await someone()
  const done: string[] = []
  onJob('test_slow_kind', async (job) => {
    await new Promise((r) => setTimeout(r, 40))
    done.push(String((job.payload as { n: number }).n))
    if ((job.payload as { n: number }).n === 1) await tx(async (c) => void (await queueOrRun('test_slow_kind', u, { n: 2 }, { c })))
  })
  await inlineIdle()
  await tx(async (c) => void (await queueOrRun('test_slow_kind', u, { n: 1 }, { c })))
  assert.deepEqual(done, [], 'the caller is not kept waiting')
  await inlineIdle()
  assert.deepEqual(done, ['1', '2'])
  await tx(async (c) => void (await queueOrRun('test_failing_kind', u, {}, { c })))
  const was = console.error
  console.error = () => {}
  try {
    await inlineIdle()
  } finally {
    console.error = was
  }
})

test('in place, decideLater hands the answer to its job, with the payload, once, as JSON', opts, async () => {
  // Elsewhere it is stored and sent in a batch (tests/batch.test.ts).
  inline(true)
  const u = await someone()
  const asked: Array<Record<string, unknown>> = []
  setModelClient({
    messages: {
      create: async (req: Record<string, unknown>) => {
        asked.push(req)
        return { content: [{ type: 'text', text: JSON.stringify({ profile: 'Runs a bakery, in their words.' }) }], usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn' }
      },
    },
  })
  const got: Job[] = []
  onJob('test_profile_write', async (job) => void got.push(job))
  const back = await decideLater({ userId: u, purpose: 'profile', system: 'Write the profile.', input: 'notes', schema: { type: 'object' }, model: 'claude-haiku-5-5', then: 'test_profile_write', payload: { due: new Date('2026-12-05T00:00:00Z') as unknown as string, result: 'overwritten' } })
  assert.equal(back, undefined)
  assert.deepEqual([asked.length, asked[0]!.model, asked[0]!.system], [1, 'claude-haiku-5-5', 'Write the profile.'])
  assert.equal(got.length, 1)
  assert.deepEqual([got[0]!.userId, got[0]!.payload], [u, { due: '2026-12-05T00:00:00.000Z', result: { profile: 'Runs a bakery, in their words.' } }], 'as it will be stored: a date becomes its text, and the answer is `result`')
  assert.equal((await q(`SELECT 1 FROM spend WHERE user_id = $1 AND purpose = 'profile'`, [u])).length, 1, 'the call is paid for under its purpose')
  await assert.rejects(decideLater({ userId: u, purpose: 'profile', system: 's', input: 'i', schema: {}, then: 'test_nobody_handles', payload: {} }), /no handler for job test_nobody_handles/)
})
