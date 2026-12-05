// Every event that waits for a person's agent has a wake that will run it. An event is never stored without its
// wake, and a wake given up on does not leave a finished task's news or a reminder waiting with nothing to run it.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, jobs, users } from '../src/db/repo.ts'
import { gaveUp } from '../src/agent/turn.ts'
import { reportOrphans } from '../src/worker.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

let n = 0
const person = () => users.create(`+120255503${String(++n).padStart(2, '0')}`, { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: `wakes${n}@mail.impulse.you` })
const open = (userId: string) => q<{ run_in: number; payload: Record<string, unknown> }>(`SELECT extract(epoch FROM run_at - now()) AS run_in, payload FROM jobs WHERE user_id = $1 AND kind = 'agent_turn' AND done_at IS NULL`, [userId])
const pending = async (userId: string) => (await events.pending(userId)).map((e) => e.kind)

test('an event is stored with its wake or not at all', opts, async () => {
  const u = await person()
  // The wake cannot be written (the database refuses it, as in a blink between two statements).
  await q(`CREATE OR REPLACE FUNCTION no_jobs() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'connection blinked'; END $$ LANGUAGE plpgsql`)
  await q(`CREATE TRIGGER no_jobs BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION no_jobs()`)
  try {
    await assert.rejects(events.add(u.id, 'task_done', { taskId: 't1', title: 'Find hotels' }))
  } finally {
    await q(`DROP TRIGGER no_jobs ON jobs`)
  }
  assert.deepEqual(await pending(u.id), [], 'no event is left waiting with no wake: the caller sees the error and tries again')
  await events.add(u.id, 'task_done', { taskId: 't1', title: 'Find hotels' })
  assert.deepEqual(await pending(u.id), ['task_done'])
  assert.equal((await open(u.id)).length, 1)
})

test('a wake given up on is queued again, later, for the news and reminders it held', opts, async () => {
  const u = await person()
  await events.add(u.id, 'message', { text: 'hi', channel: 'whatsapp' })
  await events.add(u.id, 'task_done', { taskId: 't1', title: 'Find hotels' })
  await events.add(u.id, 'timer', { scheduleId: 's1', kind: 'reminder', title: 'Call mum' })
  // Kept on purpose until they next write: not a reason to wake.
  await events.keep(u.id, 'held', { text: 'later' })
  await q(`UPDATE jobs SET done_at = now(), error = 'failed five times' WHERE user_id = $1`, [u.id])
  await gaveUp(u.id, new Date())
  assert.deepEqual((await pending(u.id)).sort(), ['held', 'task_done', 'timer'], 'their message was let go; the rest still waits')
  const [again] = await open(u.id)
  assert.ok(again, 'and a wake will run it')
  assert.equal(again.payload.again, true)
  assert.ok(again.run_in > 60, 'after a pause, not at once')
})

test('a wake queued again that is given up on too lets its events go and tells the owner, so it never loops', opts, async () => {
  const u = await person()
  await events.add(u.id, 'task_done', { taskId: 't1', title: 'Find hotels' })
  await q(`UPDATE jobs SET done_at = now() WHERE user_id = $1`, [u.id])
  await gaveUp(u.id, new Date(), { again: true })
  assert.deepEqual(await pending(u.id), [], 'given ten tries, it is let go')
  assert.equal((await open(u.id)).length, 0, 'and nothing is queued again')
  assert.equal((await q(`SELECT 1 FROM limits WHERE key = 'alert:wake-dropped'`)).length, 1, 'the owner hears')
})

test('a wake whose worker died on its last try is queued again for what it held', opts, async () => {
  const u = await person()
  await events.add(u.id, 'timer', { scheduleId: 's1', kind: 'reminder', title: 'Call mum' })
  await q(`UPDATE jobs SET attempts = 5, locked_at = now() - interval '10 minutes', locked_by = 'w', heartbeat_at = now() - interval '10 minutes' WHERE user_id = $1`, [u.id])
  await reportOrphans()
  assert.deepEqual(await pending(u.id), ['timer'])
  assert.equal((await open(u.id)).length, 1, 'a wake will run it')
})

test('nothing is queued again when nothing waits', opts, async () => {
  const u = await person()
  await events.add(u.id, 'message', { text: 'hi', channel: 'whatsapp' })
  await q(`UPDATE jobs SET done_at = now() WHERE user_id = $1`, [u.id])
  await gaveUp(u.id, new Date())
  assert.equal((await open(u.id)).length, 0)
  assert.ok(jobs)
})
