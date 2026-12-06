// Claiming jobs (src/db/repo.ts CLAIM): several in one round trip for a copy with several workers free, one reply
// per person at a time through running_turns, and a person's next reply let go by every way a reply can end.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { BULK, jobs, type Job } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { retentionPass } from '../src/db/retention.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

const ago = (ms: number) => new Date(Date.now() - ms)
const turns = () => q<{ user_id: string; job_id: string; holder: string }>(`SELECT user_id, job_id, holder FROM running_turns ORDER BY user_id`)
const ids = (js: Job[]) => js.map((j) => j.id).sort()

test('a copy with several workers free takes several jobs in one claim, in order, each with its own holder', opts, async () => {
  const later = await jobs.add('initiative', 'u1', {}, ago(1000), 1)
  const a = await jobs.add('agent_turn', 'u1', {}, ago(3000))
  const b = await jobs.add('agent_turn', 'u2', {}, ago(2000))
  const c = await jobs.add('inbound', 'chat-c', { seq: 1 }, ago(1000))
  const got = await jobs.claimMany('copy-a', 3)
  assert.deepEqual(got.map((j) => j.id), [a, b, c], 'what people wait on first, oldest first; not more than asked')
  assert.equal(new Set(got.map((j) => j.holder)).size, 3)
  for (const j of got) assert.match(j.holder!, /^copy-a\//)
  assert.deepEqual((await jobs.claimMany('copy-a', 10)).map((j) => j.id), [later])
  assert.deepEqual(await jobs.claimMany('copy-a', 10), [])
})

test('one batch takes one reply per person, and the next once the first ends', opts, async () => {
  const first = await jobs.add('agent_turn', 'u1', {}, ago(2000))
  const second = await jobs.add('agent_turn', 'u1', {}, ago(1000))
  const other = await jobs.add('agent_turn', 'u2', {}, ago(500))
  const got = await jobs.claimMany('copy-a', 10)
  assert.deepEqual(ids(got), [first, other].sort())
  assert.deepEqual((await turns()).map((t) => t.job_id), [first, other])
  assert.deepEqual(await jobs.claimMany('copy-b', 10), [], 'the person\'s second reply waits for the first')
  assert.equal(await jobs.done(first, got.find((j) => j.id === first)!.holder), true)
  assert.deepEqual((await jobs.claimMany('copy-b', 10)).map((j) => j.id), [second])
})

test('a batch takes no more tasks than the copy has room for, nor more than a person may run', opts, async () => {
  const t1 = await jobs.add('task_run', 'u1', {}, ago(4000))
  const t2 = await jobs.add('task_run', 'u1', {}, ago(3000))
  const t3 = await jobs.add('task_run', 'u2', {}, ago(2000))
  const t4 = await jobs.add('task_run', 'u3', {}, ago(1000))
  assert.deepEqual((await jobs.claimMany('copy-a', 10, { tasks: 0 })).map((j) => j.id), [], 'no room for a task')
  assert.deepEqual(ids(await jobs.claimMany('copy-a', 10, { tasks: 2 })), [t1, t3].sort(), 'two, and one of them per person')
  assert.deepEqual(ids(await jobs.claimMany('copy-a', 10, { tasksAtOnce: 2 })), [t2, t4].sort())
})

test('a batch takes no more bulk work than the copy has room for, and still takes what a person waits on', opts, async () => {
  const b1 = await jobs.add('observe', 'u1', {}, ago(4000), BULK)
  const b2 = await jobs.add('observe', 'u2', {}, ago(3000), BULK)
  const b3 = await jobs.add('google_mail_sync', 'u3', {}, ago(2000), BULK)
  const reply = await jobs.add('agent_turn', 'u9', {}, ago(500))
  const evening = await jobs.add('evening', 'u8', {}, ago(400), 1)
  assert.deepEqual(ids(await jobs.claimMany('copy-a', 10, { bulk: 0 })), [reply, evening].sort(), 'no room for bulk: only what has a person or a moment behind it')
  const two = await jobs.claimMany('copy-a', 10, { bulk: 2 })
  assert.deepEqual(two.map((j) => j.id), [b1, b2], 'room for two: the oldest two')
  assert.deepEqual(two.map((j) => j.priority), [BULK, BULK], 'each says its priority, so the copy can count its bulk work')
  assert.deepEqual((await jobs.claimMany('copy-a', 10)).map((j) => j.id), [b3], 'with no limit given, as before')
  // A bulk job whose worker died is taken over only by a copy with room for bulk work.
  await q(`UPDATE jobs SET heartbeat_at = now() - interval '3 minutes' WHERE id = $1`, [b1])
  assert.deepEqual(await jobs.claimMany('copy-b', 10, { bulk: 0 }), [])
  assert.deepEqual((await jobs.claimMany('copy-b', 10, { bulk: 1 })).map((j) => j.id), [b1])
})

test('every way a reply ends lets the person\'s next one go', opts, async () => {
  const ends: Record<string, (j: Job) => Promise<unknown>> = {
    done: (j) => jobs.done(j.id, j.holder),
    'handed back': (j) => jobs.later(j.id, 'busy', 0, j.holder),
    failed: (j) => jobs.failed(j.id, 'boom', 0, j.holder),
    closed: (j) => jobs.close(j.id),
  }
  for (const [how, end] of Object.entries(ends)) {
    await wipe()
    const first = await jobs.add('agent_turn', 'u1', {}, ago(2000))
    const next = await jobs.add('agent_turn', 'u1', {}, ago(1000))
    const [j] = await jobs.claimMany('copy-a', 1)
    assert.equal(j?.id, first)
    await end(j!)
    assert.deepEqual(await turns(), [], `${how}: its row is gone`)
    const after = await jobs.claimMany('copy-a', 10)
    assert.ok(after.some((x) => x.id === next), `${how}: the next reply is taken`)
  }
})

test('a worker that stalled and lost its reply frees nothing that another now holds', opts, async () => {
  const id = await jobs.add('agent_turn', 'u1', {})
  const [stalled] = await jobs.claimMany('copy-a', 1)
  await q(`UPDATE jobs SET heartbeat_at = now() - interval '3 minutes' WHERE id = $1`, [id])
  await q(`UPDATE running_turns SET heartbeat_at = now() - interval '3 minutes'`)
  const [taken] = await jobs.claimMany('copy-b', 1)
  assert.equal(taken?.id, id, 'taken over from the worker that went quiet')
  assert.deepEqual((await turns()).map((t) => t.holder), [taken!.holder], 'the person\'s row moves to the new holder')
  assert.equal(await jobs.done(id, stalled!.holder), false)
  assert.equal(await jobs.later(id, 'late', 0, stalled!.holder), undefined)
  assert.equal(await jobs.failed(id, 'late', 0, stalled!.holder), false)
  assert.equal((await turns()).length, 1, 'the new holder keeps the person\'s turn')
  await jobs.add('agent_turn', 'u1', {})
  assert.deepEqual(await jobs.claimMany('copy-c', 10), [], 'and their next reply still waits')
})

test('a reply\'s row is beaten with it, and one whose worker died is taken over', opts, async () => {
  const first = await jobs.add('agent_turn', 'u1', {}, ago(2000))
  const [j] = await jobs.claimMany('copy-a', 1)
  await q(`UPDATE running_turns SET heartbeat_at = now() - interval '90 seconds'`)
  assert.equal(await jobs.heartbeat(first, j!.holder), true)
  const [row] = await q<{ fresh: boolean }>(`SELECT heartbeat_at > now() - interval '5 seconds' AS fresh FROM running_turns`)
  assert.equal(row?.fresh, true)
  // The worker dies: neither the job nor its row is beaten again.
  const next = await jobs.add('agent_turn', 'u1', {}, ago(1000))
  await q(`UPDATE jobs SET heartbeat_at = now() - interval '3 minutes' WHERE id = $1`, [first])
  await q(`UPDATE running_turns SET heartbeat_at = now() - interval '3 minutes'`)
  const got = await jobs.claimMany('copy-b', 10)
  assert.equal(got.length, 1, 'one reply for the person, not two')
  assert.ok([first, next].includes(got[0]!.id))
})

test('a reply held by a copy on the older code, with no row, still keeps the person\'s next one waiting', opts, async () => {
  const held = await jobs.add('agent_turn', 'u1', {}, ago(2000))
  await q(`UPDATE jobs SET locked_at = now(), heartbeat_at = now(), locked_by = 'old-copy', attempts = 1 WHERE id = $1`, [held])
  await jobs.add('agent_turn', 'u1', {}, ago(1000))
  assert.deepEqual(await jobs.claimMany('copy-a', 10), [])
  assert.deepEqual(await jobs.waiting(), { count: 0, oldestMs: 0 }, 'and it is not counted as work waiting')
})

test('a row left stale for a day is removed by the retention pass, and a fresh one is kept', opts, async () => {
  await q(`INSERT INTO running_turns (user_id, job_id, holder, heartbeat_at) VALUES ('u1', 'j1', 'h', now() - interval '25 hours'), ('u2', 'j2', 'h', now())`)
  const r = await retentionPass()
  assert.equal(r.staleTurns, 1)
  assert.deepEqual((await turns()).map((t) => t.user_id), ['u2'])
})
