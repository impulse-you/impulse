// A task runs once at a time, ends in bounded time, and never sits in "running" with nothing running it.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, jobs, tasks, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { mainTools } from '../src/agent/tools.ts'
import { runTask, setBrowserFactory, taskLimits } from '../src/agent/task.ts'
import { setModelClient } from '../src/agent/claude.ts'
import { reportOrphans, STRANDED_AFTER_MS, sweepStranded } from '../src/worker.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const PHONE = '+12025550501'
before(() => {
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  process.env.IMPULSE_LIMITS = '0'
  setBrowserFactory(async () => { throw new Error('no browser is needed for this') })
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  uninstall()
  setBrowserFactory(undefined)
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function person(): Promise<User> {
  const u = await users.create(PHONE, { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'taskrun@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  return (await users.byId(u.id))!
}
const waiting = async (u: User) => {
  const t = await tasks.create(u.id, 'Order groceries', null, 'whatsapp', 'Order the usual groceries.', true)
  await tasks.update(t.id, { status: 'waiting_on_user', waitingFor: 'the delivery address' })
  return t
}
const runs = (taskId: string) => q(`SELECT 1 FROM jobs WHERE kind = 'task_run' AND payload->>'taskId' = $1`, [taskId])

test('the same answer passed on twice at once resumes the task once', opts, async () => {
  const u = await person()
  const t = await waiting(u)
  const resume = mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((x) => x.name === 'resume_task')!
  // Both look at the task before either changes it, as two copies handling the same answer do.
  const real = tasks.byId
  let looked = 0
  let both!: () => void
  const met = new Promise<void>((r) => (both = r))
  tasks.byId = (async (id: string) => {
    const row = await real(id)
    if (++looked === 2) both()
    await met
    return row
  }) as typeof real
  let out: unknown[]
  try {
    out = await Promise.all([resume.run({ task_id: t.id, answer: '12 Park Lane' }), resume.run({ task_id: t.id, answer: '12 Park Lane' })])
  } finally {
    tasks.byId = real
  }
  assert.equal((await runs(t.id)).length, 1, 'one run of the task, not two side by side')
  assert.equal(out.filter((o) => /^Resumed/.test(String(o))).length, 1)
  assert.equal((await tasks.byId(t.id))!.status, 'running')
})

test('a task resumed is running with its job, or still waiting without one', opts, async () => {
  const u = await person()
  const t = await waiting(u)
  assert.equal(await tasks.resume(t.id, { resume: 'They saved a card in the vault.' }), true)
  assert.equal(await tasks.resume(t.id, { resume: 'again' }), false, 'a task no longer waiting is not resumed')
  assert.equal((await runs(t.id)).length, 1)
  // The job cannot be written: the task stays waiting, to be resumed by the next answer.
  const t2 = await waiting(u)
  await q(`CREATE OR REPLACE FUNCTION no_jobs() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'connection blinked'; END $$ LANGUAGE plpgsql`)
  await q(`CREATE TRIGGER no_jobs BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION no_jobs()`)
  try {
    await assert.rejects(tasks.resume(t2.id, { resume: 'x' }))
  } finally {
    await q(`DROP TRIGGER no_jobs ON jobs`)
  }
  assert.equal((await tasks.byId(t2.id))!.status, 'waiting_on_user')
})

test('a task waiting on the person whose last run\'s worker died is still waiting, not failed', opts, async () => {
  const u = await person()
  const t = await waiting(u)
  // Its run asked the person and stopped, but the worker died before closing the job.
  await q(`INSERT INTO jobs (id, kind, user_id, payload, attempts, locked_at, locked_by, heartbeat_at) VALUES ('orphan', 'task_run', $1, $2, 1, now() - interval '10 minutes', 'w', now() - interval '10 minutes')`, [u.id, JSON.stringify({ taskId: t.id })])
  await reportOrphans()
  assert.equal((await tasks.byId(t.id))!.status, 'waiting_on_user', 'the answer they are about to give still resumes it')
  assert.deepEqual((await events.pending(u.id)).map((e) => e.kind), [], 'and they are not told it failed')
  // A running one is reported, as before.
  const r = await tasks.create(u.id, 'Book a table', null, 'whatsapp', 'Book a table for two.', true)
  await q(`INSERT INTO jobs (id, kind, user_id, payload, attempts, locked_at, locked_by, heartbeat_at) VALUES ('orphan2', 'task_run', $1, $2, 1, now() - interval '10 minutes', 'w', now() - interval '10 minutes')`, [u.id, JSON.stringify({ taskId: r.id })])
  await reportOrphans()
  assert.equal((await tasks.byId(r.id))!.status, 'failed')
})

test('a run that hangs past its time limit is ended: the task fails, the person is told, and it stops heartbeating', opts, async () => {
  const u = await person()
  const t = await tasks.create(u.id, 'Find hotels', null, 'whatsapp', 'Find hotels in Udaipur.', false)
  // A model call that never returns, as a hung connection would.
  let asked = 0
  setModelClient({ beta: { messages: { create: () => { asked++; return new Promise(() => {}) } } }, messages: { create: () => new Promise(() => {}) } })
  const was = taskLimits.runMs
  taskLimits.runMs = 300
  let beats = 0
  try {
    const job = { id: await jobs.add('task_run', u.id, { taskId: t.id }), kind: 'task_run', userId: u.id, payload: { taskId: t.id }, attempts: 1 }
    const t0 = Date.now()
    await runTask(job, async () => { beats++ })
    assert.ok(Date.now() - t0 < 5_000, 'it returned at its limit')
  } finally {
    taskLimits.runMs = was
    uninstall()
  }
  assert.equal(asked, 1)
  const now = (await tasks.byId(t.id))!
  assert.equal(now.status, 'failed')
  assert.match(String(now.result), /too long/)
  assert.deepEqual((await events.pending(u.id)).map((e) => e.kind), ['task_failed'])
  const before = beats
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(beats, before, 'no heartbeat after it ended')
})

test('a model answer that comes back after the run\'s limit is not acted on', opts, async () => {
  const u = await person()
  const t = await tasks.create(u.id, 'Find hotels', null, 'whatsapp', 'Find hotels in Udaipur.', false)
  let late!: () => void
  const answered = new Promise<void>((r) => (late = r))
  // The model answers, with a step to take, only after the limit has passed.
  setModelClient({ beta: { messages: { create: () => new Promise((r) => setTimeout(() => {
    r({ id: 'm1', model: 'x', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'note', input: { text: 'Opened Booking.com' } }], stop_reason: 'tool_use', usage: { input_tokens: 0, output_tokens: 0 } })
    setTimeout(late, 50)
  }, 400)) } }, messages: { create: () => new Promise(() => {}) } })
  const was = taskLimits.runMs
  taskLimits.runMs = 100
  try {
    await runTask({ id: await jobs.add('task_run', u.id, { taskId: t.id }), kind: 'task_run', userId: u.id, payload: { taskId: t.id }, attempts: 1 })
    await answered
  } finally {
    taskLimits.runMs = was
    uninstall()
  }
  const now = (await tasks.byId(t.id))!
  assert.equal(now.status, 'failed')
  assert.equal(now.notes, null, 'its step was never taken')
})

test('a running task with nothing running it is failed and its person told, once; one with its run queued is left alone', opts, async () => {
  const u = await person()
  const stale = `now() - interval '${STRANDED_AFTER_MS / 60_000 + 1} minutes'`
  // A run that ended without finishing or handing on: running, and no run of it in the queue.
  const lost = await tasks.create(u.id, 'Book a table', 'wamid.ask', 'whatsapp', 'Book a table for two.', true)
  // One whose next run waits its turn, and one just made, whose first run is about to be queued.
  const queued = await tasks.create(u.id, 'Find hotels', null, 'whatsapp', 'Find hotels.', false)
  await jobs.add('task_run', u.id, { taskId: queued.id })
  const fresh = await tasks.create(u.id, 'Order groceries', null, 'whatsapp', 'Order groceries.', true)
  // And one waiting on the person, which has no run on purpose.
  const asked = await waiting(u)
  await q(`UPDATE tasks SET updated_at = ${stale} WHERE id = ANY($1)`, [[lost.id, queued.id, asked.id]])
  const [first, second] = await Promise.all([sweepStranded(), sweepStranded()])
  assert.equal(first! + second!, 1, 'one task, taken by one of two passes at once')
  assert.equal((await tasks.byId(lost.id))!.status, 'failed')
  assert.equal((await tasks.byId(queued.id))!.status, 'running')
  assert.equal((await tasks.byId(fresh.id))!.status, 'running')
  assert.equal((await tasks.byId(asked.id))!.status, 'waiting_on_user')
  const told = (await events.pending(u.id)).filter((e) => e.kind === 'task_failed')
  assert.deepEqual(told.map((e) => (e.payload as { taskId: string }).taskId), [lost.id])
  assert.equal((await q(`SELECT 1 FROM jobs WHERE user_id = $1 AND kind = 'agent_turn' AND done_at IS NULL`, [u.id])).length, 1, 'with a wake to tell them')
  assert.equal(await sweepStranded(), 0, 'and once only')
})

test('a browser call that hangs past the limit ends the run, and the rest of its step is never taken', opts, async () => {
  const u = await person()
  const t = await tasks.create(u.id, 'Book a table', null, 'whatsapp', 'Book a table for two.', true)
  // The browser hangs, and only gives way (as closing it makes a hung call do) well after the limit.
  setBrowserFactory(() => new Promise((_, no) => setTimeout(() => no(new Error('the browser was closed')), 400)))
  new ScriptedModel([{ calls: [{ name: 'browser_open', input: { url: 'https://example.com' } }, { name: 'finish', input: { result: 'Booked for 8.', success: true } }] }]).install()
  const was = taskLimits.runMs
  taskLimits.runMs = 100
  try {
    await runTask({ id: await jobs.add('task_run', u.id, { taskId: t.id }), kind: 'task_run', userId: u.id, payload: { taskId: t.id }, attempts: 1 })
    await new Promise((r) => setTimeout(r, 600))
  } finally {
    taskLimits.runMs = was
    setBrowserFactory(async () => { throw new Error('no browser is needed for this') })
    uninstall()
  }
  const now = (await tasks.byId(t.id))!
  assert.deepEqual([now.status, now.result], ['failed', 'Error: it ran too long without finishing'], 'not reported done after the person was told it failed')
  assert.deepEqual((await events.pending(u.id)).map((e) => e.kind), ['task_failed'])
})
