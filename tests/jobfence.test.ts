// A job belongs to the worker that claimed it last. A worker that stalls past the heartbeat (a long pause, a
// blocked loop, a network blink) loses its job to another; when it wakes, nothing it does may count: it must not
// send what the new holder sends, close the job, or put it back for a third worker to run alongside the second.
// A job that has used up its tries is closed, so it leaves the queue's index of open work.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { jobs, TRIES, users } from '../src/db/repo.ts'
import { onJob, reportOrphans, runJob } from '../src/worker.ts'
import { deliver } from '../src/gateway/deliver.ts'
import { FakeChannel } from '../src/gateway/fake.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})
const stall = (id: string) => q(`UPDATE jobs SET heartbeat_at = now() - interval '10 minutes' WHERE id = $1`, [id])
const row = async (id: string) => (await q<{ done: boolean; locked_by: string | null; locked: boolean; attempts: number }>(`SELECT done_at IS NOT NULL AS done, locked_by, locked_at IS NOT NULL AS locked, attempts FROM jobs WHERE id = $1`, [id]))[0]!

test('a worker that stalled and lost its job to another does not send what the other already sent', opts, async () => {
  const ch = new FakeChannel('whatsapp')
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  let runs = 0
  onJob('reply_probe', async () => {
    // The first worker is held up mid-job (a model call that takes minutes); the second goes straight through.
    if (++runs === 1) await gate
    await deliver(ch, 'thread-1', { kind: 'text', text: 'Your order is placed.' })
  })
  const id = await jobs.add('reply_probe', null, {})
  const a = (await jobs.claim('copy-a'))!
  const first = runJob(a)
  await new Promise((r) => setTimeout(r, 20))
  await stall(id)
  const b = (await jobs.claim('copy-b'))!
  assert.equal(b.id, id, 'the stalled job is taken over')
  await runJob(b)
  assert.equal(ch.sent.length, 1)
  release()
  await first
  assert.equal(ch.sent.length, 1, 'the stalled worker sent nothing when it woke')
  assert.equal((await row(id)).done, true)
})

test('a reply sent through the outbox by a worker that lost its job is not sent, moved to another way, or alerted', opts, async () => {
  const { sendToUser } = await import('../src/agent/outbox.ts')
  const { setChannels } = await import('../src/gateway/channels.ts')
  const { identities } = await import('../src/db/repo.ts')
  const ch = { whatsapp: new FakeChannel('whatsapp'), telegram: new FakeChannel('telegram') }
  setChannels({ get: (k) => ch[k as keyof typeof ch] })
  try {
    const u = await users.create('+12025550188', { status: 'active', agentEmail: 'fence2@mail.impulse.you' })
    await identities.upsert(u.id, 'whatsapp', '+12025550188')
    await identities.upsert(u.id, 'telegram', '5550188')
    await q(`INSERT INTO messages (id, user_id, channel, direction, provider_id, kind, body, meta) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'wamid.f1', 'text', 'hi', '{}')`, [u.id])
    await users.touch(u.id, 'user')
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let runs = 0
    onJob('outbox_probe', async () => {
      if (++runs === 1) await gate
      await sendToUser((await users.byId(u.id))!, { kind: 'text', text: 'Your table is booked for 8.' }, { origin: 'reply' })
    })
    const id = await jobs.add('outbox_probe', u.id, {})
    const a = (await jobs.claim('copy-a'))!
    const first = runJob(a)
    await new Promise((r) => setTimeout(r, 20))
    await stall(id)
    await runJob((await jobs.claim('copy-b'))!)
    release()
    await first
    assert.deepEqual(ch.whatsapp.transcript('+12025550188'), ['Your table is booked for 8.'], 'sent once, by the worker that holds the job')
    assert.equal(ch.telegram.sent.length, 0, 'and not moved to another way by the one that lost it')
    assert.equal((await q(`SELECT 1 FROM messages WHERE direction = 'out'`)).length, 1)
    assert.equal((await q(`SELECT 1 FROM events WHERE kind = 'held'`)).length, 0, 'nor kept for later')
    assert.equal((await q(`SELECT 1 FROM limits WHERE key LIKE 'alert:%'`).catch(() => [])).length, 0, 'nor alerted about')
  } finally {
    setChannels(undefined)
  }
})

test("a stalled worker's late failure, pause or completion does not touch the job its successor holds", opts, async () => {
  for (const ending of ['failed', 'later', 'done'] as const) {
    await wipe()
    const id = await jobs.add('end_probe', null, {})
    const a = (await jobs.claim('copy-a'))!
    await stall(id)
    const b = (await jobs.claim('copy-b'))!
    const held = (await row(id)).locked_by
    if (ending === 'failed') await jobs.failed(a.id, 'it broke', 0, a.holder)
    if (ending === 'later') await jobs.later(a.id, 'slow down', 0, a.holder)
    if (ending === 'done') assert.equal(await jobs.done(a.id, a.holder), false, 'the late completion is refused')
    const r = await row(id)
    assert.deepEqual([r.done, r.locked, r.locked_by], [false, true, held], `${ending}: the successor still holds it`)
    assert.equal(await jobs.claim('copy-c'), undefined, `${ending}: no third worker can take it while the second runs`)
    assert.equal(await jobs.heartbeat(a.id, a.holder), false, 'the stalled worker learns it has lost the job')
    assert.equal(await jobs.heartbeat(b.id, b.holder), true)
    assert.equal(await jobs.done(b.id, b.holder), true, 'the holder closes it')
  }
})

test('a job whose last try fails is closed, and leaves the open-work index', opts, async () => {
  const u = await users.create('+12025550101', { status: 'active', agentEmail: 'fence1@mail.impulse.you' })
  onJob('broken_probe', async () => { throw new Error('the page could not be parsed') })
  const id = await jobs.add('broken_probe', u.id, {})
  for (let i = 0; i < TRIES; i++) {
    await q(`UPDATE jobs SET run_at = now() - interval '1 second' WHERE id = $1`, [id])
    await runJob((await jobs.claim('copy-a'))!)
  }
  const r = await row(id)
  assert.equal(r.attempts, TRIES)
  assert.equal(r.done, true, 'its tries are used up: closed, not left open for ever')
  // A task gets one try: a failed one is closed as well.
  const task = await jobs.add('task_run', u.id, { taskId: 'none' })
  const t = (await jobs.claim('copy-a'))!
  assert.equal(t.id, task)
  await jobs.failed(t.id, 'the browser crashed', 30_000, t.holder)
  assert.equal((await row(task)).done, true)
  // A provider that stays busy past the half hour ends a job too, on its last try.
  const slow = await jobs.add('slow_probe', u.id, {})
  await q(`UPDATE jobs SET attempts = $2 - 1, created_at = now() - interval '1 hour' WHERE id = $1`, [slow, TRIES])
  const s = (await jobs.claim('copy-a'))!
  await jobs.later(s.id, 'slow down', 1000, s.holder)
  assert.equal((await row(slow)).done, true)
})

test('a job whose worker died on its last try is closed by the periodic pass', opts, async () => {
  const id = await jobs.add('dead_probe', null, {})
  await q(`UPDATE jobs SET attempts = $2, locked_at = now() - interval '10 minutes', heartbeat_at = now() - interval '10 minutes', locked_by = 'gone' WHERE id = $1`, [id, TRIES])
  const alive = await jobs.add('live_probe', null, {})
  await q(`UPDATE jobs SET attempts = $2, locked_at = now(), heartbeat_at = now(), locked_by = 'here' WHERE id = $1`, [alive, TRIES])
  await reportOrphans()
  assert.equal((await row(id)).done, true)
  assert.equal((await row(alive)).done, false, 'one still being worked on is left alone')
})
