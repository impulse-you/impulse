// Habits are learned through the Message Batches API at half price, and only when something new happened since
// they were last asked for; offers are planned inline (they are for the hours ahead) and only when what they are
// planned from changed. Nothing reaches the API: ScriptedModel stands in.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { BULK, memory, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { batchCostOf } from '../src/agent/claude.ts'
import { batchPass, collect } from '../src/agent/batch.ts'
import { anticipate, habitsFor, PATTERNS_WRITTEN } from '../src/memory/patterns.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { runQueued } from './helpers/jobs.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
delete process.env.IMPULSE_SPEND_LEDGER
const saved = process.env.IMPULSE_RUN_INLINE
beforeEach(async () => {
  delete process.env.IMPULSE_RUN_INLINE
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  if (saved === undefined) delete process.env.IMPULSE_RUN_INLINE
  else process.env.IMPULSE_RUN_INLINE = saved
})
after(async () => {
  if (hasDb) await closeDb()
})

const DAY = 86400_000
let n = 0
/** Someone who wrote today, with enough history for habits to be asked about. */
async function person() {
  const u = await users.create(`+4479000016${String(++n).padStart(2, '0')}`, { status: 'active', timeZone: 'Europe/London', agentEmail: `hb${n}@mail.impulse.you` })
  await users.touch(u.id, 'user')
  for (let i = 0; i < 6; i++) await memory.add(u.id, 'fact', `Ordered milk from the corner shop on Sunday ${i + 1}`)
  return u.id
}
const PATTERNS = { patterns: [
  { key: 'sunday-milk', type: 'routine', pattern: 'Orders milk on Sunday mornings', evidence: 'six Sundays', confidence: 'high' },
  { key: 'corner-shop', type: 'preference', pattern: 'Buys from the corner shop', evidence: 'every order', confidence: 'medium' },
] }
const calls = () => q<{ id: string; purpose: string; state: string; then_kind: string; request: { model: string } }>(`SELECT id, purpose, state, then_kind, request FROM batch_calls ORDER BY created_at`)
const habits = async (userId: string) => (await q<{ kind: string; subject: string }>(`SELECT kind, subject FROM memory_notes WHERE user_id = $1 AND kind IN ('pattern', 'preference') ORDER BY subject`, [userId])).map((r) => `${r.kind}:${r.subject}`)
/** The next answer job runs, after the batch with the call in it ends with `answer`. */
async function answer(m: ScriptedModel, answer: unknown = PATTERNS) {
  await batchPass()
  m.batches.end(undefined, [answer])
  await batchPass()
  return runQueued(PATTERNS_WRITTEN)
}

test('habits are asked for through a batch, written once by their own job, at half price', opts, async () => {
  const u = await person()
  const m = new ScriptedModel().install()
  await habitsFor(u)
  assert.equal(m.decisions.length, 0, 'nothing asked at once: with nothing dated ahead, no offer is planned either')
  const [call] = await calls()
  assert.deepEqual([call!.purpose, call!.state, call!.then_kind, call!.request.model], ['patterns', 'waiting', PATTERNS_WRITTEN, config.models.main])
  assert.deepEqual(await habits(u), [], 'nothing written until the answer comes')
  assert.equal(await answer(m), 1)
  assert.deepEqual(await habits(u), ['preference:corner-shop', 'pattern:sunday-milk'])
  assert.deepEqual((await q<{ priority: number }>(`SELECT priority FROM jobs WHERE kind = $1`, [PATTERNS_WRITTEN])).map((j) => j.priority), [BULK])
  const [paid] = await q<{ purpose: string; usd: number }>(`SELECT purpose, usd::float AS usd FROM spend WHERE user_id = $1`, [u])
  assert.deepEqual(paid, { purpose: 'patterns', usd: batchCostOf(config.models.main, m.batches.usage) })
  assert.equal((await q(`SELECT 1 FROM events WHERE user_id = $1 AND kind = 'patterns_learned'`, [u])).length, 1)
  // Collected again: nothing changes.
  assert.equal(await collect(), 0)
  assert.equal(await runQueued(PATTERNS_WRITTEN), 0)
  assert.deepEqual(await habits(u), ['preference:corner-shop', 'pattern:sunday-milk'])
  m.done()
})

test('habits are asked for again only once a day, only when something new happened, and never while a call is out', opts, async () => {
  const u = await person()
  const m = new ScriptedModel().install()
  const t0 = new Date()
  await habitsFor(u, t0)
  // Out for over a day: the next jobs do not ask a second time.
  await habitsFor(u, new Date(t0.getTime() + 6 * 3600_000))
  await habitsFor(u, new Date(t0.getTime() + DAY + 3600_000))
  assert.equal((await calls()).length, 1)
  await answer(m)
  // Its own habits, written by the answer, are not something new.
  await habitsFor(u, new Date(t0.getTime() + 2 * DAY + 3600_000))
  assert.equal((await calls()).length, 1, 'nothing new, nothing asked')
  // Something they wrote while it was out, or since, is new.
  await q(`INSERT INTO messages (id, user_id, direction, channel, kind, body, created_at) VALUES (gen_random_uuid(), $1, 'in', 'whatsapp', 'text', 'Get the milk again', now())`, [u])
  await habitsFor(u, new Date(t0.getTime() + 2 * DAY + 3600_000))
  assert.equal((await calls()).length, 2, 'asked again')
  await habitsFor(u, new Date(t0.getTime() + 2 * DAY + 4 * 3600_000))
  assert.equal((await calls()).length, 2, 'but not twice in a day')
  m.done()
})

test('a habit forgotten while the call was out is not written back, and a call out is forgotten with their data', opts, async () => {
  const u = await person()
  const m = new ScriptedModel().install()
  await habitsFor(u)
  await batchPass()
  // They forget the habit while the answer is out (as memory.forget records it).
  await q(`INSERT INTO events (id, user_id, kind, payload, created_at, consumed_at) VALUES (gen_random_uuid(), $1, 'memory_forgotten', '{"kind":"pattern","key":"sunday-milk","text":"Orders milk on Sunday mornings"}', now(), now())`, [u])
  m.batches.end(undefined, [PATTERNS])
  await batchPass()
  await runQueued(PATTERNS_WRITTEN)
  assert.deepEqual(await habits(u), ['preference:corner-shop'])

  // A call still out when they delete imported data is scrubbed: its answer writes nothing.
  const v = await person()
  await habitsFor(v)
  await batchPass()
  const { deleteImportedData } = await import('../src/web/account.ts')
  await deleteImportedData(v)
  const [scrubbed] = await q<{ user_id: string | null; then_kind: string }>(`SELECT user_id, then_kind FROM batch_calls WHERE purpose = 'patterns' AND state = 'sent'`)
  assert.deepEqual(scrubbed, { user_id: null, then_kind: 'forgotten' })
  m.batches.end(undefined, [PATTERNS])
  await batchPass()
  assert.equal(await runQueued(PATTERNS_WRITTEN), 0)
  assert.deepEqual(await habits(v), [])
})

test('offers are planned only when what they are planned from changed, from the last 30 days of observations', opts, async () => {
  const u = await person()
  const m = new ScriptedModel([], [{ offers: [] }, { offers: [] }]).install()
  const now = new Date()
  // An old flight is not something coming up.
  await q(`INSERT INTO memory_notes (id, user_id, kind, text, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'observation', 'Flight to Goa booked, PNR AB12', now() - interval '40 days', now() - interval '40 days')`, [u])
  assert.deepEqual(await anticipate(u, now), [])
  assert.equal(m.decisions.length, 0, 'nothing dated ahead: no model')
  await memory.add(u, 'observation', 'Flight to Lisbon on Friday at 07:40, PNR XY34')
  await anticipate(u, now)
  assert.equal(m.decisions.length, 1)
  await anticipate(u, new Date(now.getTime() + 6 * 3600_000 + 60_000))
  assert.equal(m.decisions.length, 1, 'the same things ahead: not asked again')
  await memory.add(u, 'observation', 'Dentist on Thursday at 10:00, reply needed by Wednesday')
  await anticipate(u, new Date(now.getTime() + 12 * 3600_000 + 60_000))
  assert.equal(m.decisions.length, 2, 'something new ahead: asked')
  m.done()
})
