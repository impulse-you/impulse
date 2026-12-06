// The profile rewrite end to end through the Message Batches API, the first real caller of decideLater: a person
// due is taken by the profile pass, their job stores a batch call, the batch pass sends and collects it, and the
// answer's job stores the profile and lets go of the person. Nothing reaches the API: ScriptedModel stands in.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { BULK, memory, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { batchCostOf } from '../src/agent/claude.ts'
import { batchPass, collect } from '../src/agent/batch.ts'
import { PROFILE_LEASE_MS, PROFILE_RULE, profilesDue, queueProfileJobs } from '../src/memory/profile.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { runQueued } from './helpers/jobs.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
// The spend cap reads the database here, not the shared ledger file used in development.
delete process.env.IMPULSE_SPEND_LEDGER
const saved = process.env.IMPULSE_RUN_INLINE

beforeEach(async () => {
  // As on every copy but a preview: decideLater stores the call for the batch pass.
  delete process.env.IMPULSE_RUN_INLINE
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

const profiles = (userId: string) => q<{ text: string }>(`SELECT text FROM memory_notes WHERE user_id = $1 AND kind = 'profile'`, [userId])
const jobsOf = (kind: string) => q<{ id: string; priority: number; done: boolean }>(`SELECT id, priority, done_at IS NOT NULL AS done FROM jobs WHERE kind = $1`, [kind])

test('a profile due is rewritten through a batch: asked once, stored once, its lease cleared, paid at half price', opts, async () => {
  const u = (await users.create('+447900001201', { country: 'GB', timeZone: 'Europe/London', status: 'active', agentEmail: 'profbatch@mail.impulse.you' })).id
  await users.update(u, { name: 'Tom Hale' })
  await memory.add(u, 'goal', 'Wants to learn Portuguese', undefined, 'said')
  const someoneElse = (await users.create('+447900001202', { country: 'GB', timeZone: 'Europe/London', status: 'active', agentEmail: 'profbatch2@mail.impulse.you' })).id
  await memory.add(someoneElse, 'goal', 'Wants to run a marathon', undefined, 'said')
  const now = new Date()
  await users.update(u, { profileDueAt: new Date(now.getTime() - 60_000) })
  const m = new ScriptedModel().install()

  // The profile pass takes the person due, and their job asks for the rewrite: stored, not asked of the model.
  assert.equal(await queueProfileJobs(now, 10), 1)
  assert.equal(await profilesDue(now), 0, 'leased while the rewrite is out')
  assert.equal(await runQueued('profile'), 1)
  assert.deepEqual([m.decisions.length, m.batches.calls.length], [0, 0], 'nothing is asked of the model in the job')
  const [call] = await q<{ id: string; user_id: string; purpose: string; state: string; then_kind: string; then_payload: { lease: string }; request: { model: string; system: string; input: string } }>(`SELECT id, user_id, purpose, state, then_kind, then_payload, request FROM batch_calls`)
  assert.deepEqual([call!.user_id, call!.purpose, call!.state, call!.then_kind], [u, 'profile', 'waiting', 'profile_written'])
  assert.deepEqual([call!.request.model, call!.request.system], [config.models.main, PROFILE_RULE])
  assert.match(call!.request.input, /Wants to learn Portuguese/)
  assert.equal(new Date(call!.then_payload.lease).getTime(), now.getTime() + PROFILE_LEASE_MS, 'the lease the pass set goes with the call')

  // The batch pass sends it, and collects the answer once the batch has ended.
  assert.deepEqual(await batchPass(), { settled: 0, sent: 1 })
  assert.deepEqual(m.batches.made[0]!.requests.map((r) => r.custom_id), [call!.id])
  m.batches.end(undefined, [{ profile: 'Tom wants to learn Portuguese (in their words).' }])
  assert.deepEqual(await batchPass(), { settled: 1, sent: 0 })
  assert.deepEqual(await jobsOf('profile_written'), [{ id: `batch:${call!.id}`, priority: BULK, done: false }])
  assert.deepEqual(await profiles(u), [], 'stored by its own job, not by the pass')

  assert.equal(await runQueued('profile_written'), 1)
  assert.deepEqual(await profiles(u), [{ text: 'Tom wants to learn Portuguese (in their words).' }])
  assert.equal((await users.byId(u))!.profileDueAt, null, 'its own lease cleared')
  assert.deepEqual(await profiles(someoneElse), [], 'only the person due')
  const [paid] = await q<{ user_id: string; purpose: string; model: string; usd: number }>(`SELECT user_id, purpose, model, usd::float AS usd FROM spend`)
  assert.deepEqual(paid, { user_id: u, purpose: 'profile', model: config.models.main, usd: batchCostOf(config.models.main, m.batches.usage) })

  // Collected again, twice: nothing changes.
  const asked = m.batches.calls.length
  assert.equal(await collect(), 0)
  assert.equal(await collect(), 0)
  assert.deepEqual(await batchPass(), { settled: 0, sent: 0 })
  assert.equal(await runQueued('profile_written'), 0)
  assert.equal((await jobsOf('profile_written')).length, 1)
  assert.equal((await q(`SELECT 1 FROM spend`)).length, 1)
  assert.equal(m.batches.calls.length, asked, 'with nothing open, no API call')
  assert.deepEqual(await profiles(u), [{ text: 'Tom wants to learn Portuguese (in their words).' }])
  assert.equal(await queueProfileJobs(new Date(), 10), 0, 'no longer due')
  m.done()
})
