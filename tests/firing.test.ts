// A schedule's firing is never lost: moving it on and telling its owner's agent happen together or not at all.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { fireDue } from '../src/worker.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
})
after(async () => {
  if (hasDb) await closeDb()
})

/** Makes inserts into `table` fail until the returned function is called. */
async function refuse(table: string) {
  await q(`CREATE OR REPLACE FUNCTION refuse_insert() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'connection blinked'; END $$ LANGUAGE plpgsql`)
  await q(`CREATE TRIGGER refuse_insert BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION refuse_insert()`)
  return () => q(`DROP TRIGGER refuse_insert ON ${table}`)
}
const schedule = async (userId: string, kind: string, payload: Record<string, unknown> = {}) =>
  (await q<{ id: string; due: Date }>(`INSERT INTO schedules (id, user_id, kind, title, next_run_at, payload) VALUES (gen_random_uuid()::text, $1, $2, 'Call mum', now() - interval '1 minute', $3) RETURNING id, next_run_at AS due`, [userId, kind, JSON.stringify(payload)]))[0]!
const state = async (id: string) => (await q<{ active: boolean; moved: boolean }>(`SELECT active, last_run_at IS NOT NULL AS moved FROM schedules WHERE id = $1`, [id]))[0]

test('a reminder whose event cannot be written is not moved on, so the job that fires it again still fires it', opts, async () => {
  const u = await users.create('+12025550401', { status: 'active', agentEmail: 'fire1@mail.impulse.you' })
  const s = await schedule(u.id, 'reminder', { instructions: 'Remind them to call mum' })
  const allow = await refuse('events')
  try {
    await assert.rejects(fireDue([s.id]))
  } finally {
    await allow()
  }
  assert.deepEqual(await state(s.id), { active: true, moved: false }, 'still due')
  assert.equal(await fireDue([s.id]), 1, 'the retry fires it')
  assert.equal((await q(`SELECT 1 FROM events WHERE user_id = $1 AND kind = 'timer'`, [u.id])).length, 1)
  assert.equal((await q(`SELECT 1 FROM jobs WHERE user_id = $1 AND kind = 'agent_turn'`, [u.id])).length, 1, 'with its wake')
})

test('a group\'s set time whose turn cannot be queued is not moved on either', opts, async () => {
  const u = await users.create('+12025550402', { status: 'active', agentEmail: 'fire2@mail.impulse.you' })
  const [g] = await q<{ id: string }>(`INSERT INTO groups (id, channel, external_id, name) VALUES (gen_random_uuid()::text, 'imessage', 'chat-1', 'Trip') RETURNING id`)
  const s = await schedule(u.id, 'group', { groupId: g!.id, instructions: 'Tickets are on sale now.' })
  const allow = await refuse('jobs')
  try {
    await assert.rejects(fireDue([s.id]))
  } finally {
    await allow()
  }
  assert.deepEqual(await state(s.id), { active: true, moved: false }, 'still due, since its turn was not queued')
  assert.equal((await q(`SELECT 1 FROM jobs WHERE kind = 'group_turn'`)).length, 0)
  assert.equal(await fireDue([s.id]), 1, 'the retry fires it')
  const [turn] = await q<{ payload: { groupId: string; due: { scheduleId: string } } }>(`SELECT payload FROM jobs WHERE kind = 'group_turn'`)
  assert.deepEqual([turn!.payload.groupId, turn!.payload.due.scheduleId], [g!.id, s.id])
  assert.equal((await state(s.id))!.moved, true)
})
