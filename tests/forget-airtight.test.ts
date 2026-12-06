// Forgetting is airtight (memory/forget.ts): once a person has a note forgotten, nothing made from it goes on saying
// it. Not a profile rewrite whose answer came back just before the forget, not a first profile whose model call was
// out when it landed, not a batch call already claimed for sending, not their recent days; and the forget itself is
// one step, so a failure part way leaves the note to be forgotten again.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { memory, users } from '../src/db/repo.ts'
import { mainTools } from '../src/agent/tools.ts'
import { forgetCalls, sendBatch, store } from '../src/agent/batch.ts'
import { forgetNote, forgottenSince } from '../src/memory/forget.ts'
import { PROFILE_RULE, PROFILE_WRITTEN, profileInput, profileWritten, writeProfile } from '../src/memory/profile.ts'
import { buildContext } from '../src/agent/context.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
delete process.env.IMPULSE_SPEND_LEDGER
let n = 0
beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
})
afterEach(() => uninstall())
after(async () => {
  if (hasDb) await closeDb()
})

async function person() {
  const u = await users.create(`+3519200000${String(++n).padStart(2, '0')}`, { country: 'PT', timeZone: 'Europe/Lisbon', status: 'active', agentEmail: `fa${n}@mail.impulse.you` })
  return (await users.byId(u.id))!
}
const profileOf = async (userId: string) => (await q<{ text: string }>(`SELECT text FROM memory_notes WHERE user_id = $1 AND kind = 'profile'`, [userId]))[0]?.text
const dueOf = async (userId: string) => (await users.byId(userId))!.profileDueAt

test('a rewrite asked before the forget is never stored after it, even when its answer is already queued', opts, async () => {
  const u = await person()
  const asked = Date.now() - 60_000
  assert.equal(await forgottenSince(u.id, asked), false)
  const note = await memory.add(u.id, 'fact', 'Is looking for a flat', 'home', 'said')
  await forgetNote(u.id, note)
  assert.equal(await forgottenSince(u.id, asked), true)
  // The answer came back before the forget and its job was queued; it runs after.
  await profileWritten({ id: 'j', kind: PROFILE_WRITTEN, userId: u.id, payload: { asked, result: { profile: 'Is looking for a flat (in their words).' } }, attempts: 1 })
  assert.equal(await profileOf(u.id), undefined, 'nothing written back')
  // Asked after the forget, it is stored.
  await profileWritten({ id: 'j2', kind: PROFILE_WRITTEN, userId: u.id, payload: { asked: Date.now() + 1000, result: { profile: 'Lives in Lisbon (in their words).' } }, attempts: 1 })
  assert.equal(await profileOf(u.id), 'Lives in Lisbon (in their words).')
})

test('a first profile whose model call was out when a forget landed is not stored, and stays due', opts, async () => {
  const u = await person()
  const note = await memory.add(u.id, 'fact', 'Is looking for a flat', 'home', 'said')
  await memory.add(u.id, 'goal', 'Wants to run a marathon', undefined, 'said')
  const judge = (async () => {
    await forgetNote(u.id, note)
    return { profile: 'Is looking for a flat and wants to run a marathon (in their words).' }
  }) as never
  assert.equal(await writeProfile(u.id, judge), undefined)
  assert.equal(await profileOf(u.id), undefined)
  assert.ok(await dueOf(u.id), 'the forget marked it due, and that mark stays')
  // With no forget in between, it is stored and the mark it was written for is cleared.
  const plain = (async () => ({ profile: 'Wants to run a marathon (in their words).' })) as never
  assert.equal(await writeProfile(u.id, plain), 'Wants to run a marathon (in their words).')
  assert.equal(await dueOf(u.id), null)
})

test('forgetting is one step: if part of it fails, the note is still there to forget again', opts, async () => {
  const u = await person()
  const note = await memory.add(u.id, 'fact', 'Is looking for a flat', 'home', 'said')
  await memory.add(u.id, 'profile', 'Is looking for a flat (in their words).')
  const update = mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'update_memory')!
  await q(`CREATE OR REPLACE FUNCTION profile_stuck() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.kind = 'profile' THEN RAISE EXCEPTION 'database went away'; END IF; RETURN OLD; END $$`)
  await q(`CREATE TRIGGER profile_stuck BEFORE DELETE ON memory_notes FOR EACH ROW EXECUTE FUNCTION profile_stuck()`)
  try {
    await assert.rejects(update.run({ id: note, forget: true }))
    assert.ok((await memory.all(u.id)).some((m) => m.id === note), 'the note was not forgotten half way')
    assert.equal(await dueOf(u.id), null)
  } finally {
    await q(`DROP TRIGGER IF EXISTS profile_stuck ON memory_notes`)
  }
  assert.equal(await update.run({ id: note, forget: true }), 'Done.')
  assert.ok(!(await memory.all(u.id)).some((m) => m.id === note || m.kind === 'profile'))
  assert.ok(await dueOf(u.id))
})

test('a batch call already claimed for sending is scrubbed, not deleted, so its batch is still collected', opts, async () => {
  const u = await person()
  const request = { model: 'm', system: 's', input: 'Is looking for a flat', schema: {} } as never
  const claimed = await store({ userId: u.id, purpose: 'profile', request, then: PROFILE_WRITTEN, payload: {} })
  const waiting = await store({ userId: u.id, purpose: 'profile', request, then: PROFILE_WRITTEN, payload: {} })
  await q(`UPDATE batch_calls SET batch_id = 'claim:x', sent_at = now() WHERE id = $1`, [claimed])
  await forgetCalls(u.id, [PROFILE_WRITTEN])
  const rows = await q<{ id: string; user_id: string | null; then_kind: string; request: unknown; batch_id: string }>(`SELECT id, user_id, then_kind, request, batch_id FROM batch_calls`)
  assert.deepEqual(rows.map((r) => [r.id, r.user_id, r.then_kind, r.batch_id]), [[claimed, null, 'forgotten', 'claim:x']], 'the claimed one scrubbed, the unclaimed one gone')
  assert.ok(!JSON.stringify(rows[0]!.request).includes('flat'))
  // Its pass then fails to make the batch, and the row goes back: the next pass drops it rather than send nothing.
  await q(`UPDATE batch_calls SET batch_id = NULL, sent_at = NULL WHERE id = $1`, [claimed])
  const m = new ScriptedModel().install()
  assert.equal(await sendBatch(), 0)
  assert.equal(m.batches.made.length, 0, 'no batch was made for it')
  assert.deepEqual(await q(`SELECT id FROM batch_calls`), [])
})

test('the profile is written only from days after the last forget, and the rule says days are not a source of facts', opts, async () => {
  const u = await person()
  await memory.add(u.id, 'goal', 'Wants to run a marathon', undefined, 'said')
  await q(`INSERT INTO days (user_id, day, text) VALUES ($1, '2026-12-03', '- 09:00. They said they are looking for a flat.')`, [u.id])
  const note = await memory.add(u.id, 'fact', 'Is looking for a flat', 'home', 'said')
  await forgetNote(u.id, note)
  const today = new Date().toISOString().slice(0, 10)
  await q(`INSERT INTO days (user_id, day, text) VALUES ($1, $2::date + 1, '- 10:00. They asked for a running plan.')`, [u.id, today])
  const input = (await profileInput(u.id))!
  assert.doesNotMatch(input, /looking for a flat/)
  assert.match(input, /They asked for a running plan/)
  assert.match(PROFILE_RULE, /Their last days are for how they work with the assistant and what is still open, never a source of facts about them that no note states\./)
  // The reply agent is told the same of the days it is shown.
  const ctx = await buildContext(u, [{ id: 'e', kind: 'message', payload: { channel: 'whatsapp', providerId: 'p', kind: 'text', text: 'hi' }, createdAt: new Date() } as never])
  assert.match(ctx, /## Notes they deleted\nAt .+ they deleted notes from what you remember\. Do not remember again anything they said before then, even if it is in their last few days above or the conversation below\./)
})

test('Delete imported data refuses a profile or habits rewrite asked before it, and marks the profile due', opts, async () => {
  const { deleteImportedData } = await import('../src/web/account.ts')
  const { patternsWritten, PATTERNS_WRITTEN } = await import('../src/memory/patterns.ts')
  const u = await person()
  await memory.add(u.id, 'observation', 'Flight to Porto on 12 Dec', 'google')
  const asked = Date.now() - 60_000
  await deleteImportedData(u.id)
  assert.equal(await forgottenSince(u.id, asked), true, 'the delete counts as a forget for answers asked before it')
  assert.ok(await dueOf(u.id), 'the profile is written again from what is left')
  await profileWritten({ id: 'j', kind: PROFILE_WRITTEN, userId: u.id, payload: { asked, result: { profile: 'Flies to Porto often (from their mail).' } }, attempts: 1 })
  assert.equal(await profileOf(u.id), undefined)
  await patternsWritten({ id: 'p', kind: PATTERNS_WRITTEN, userId: u.id, payload: { askedAt: asked, result: { patterns: [{ key: 'porto-trips', pattern: 'Flies to Porto every month', evidence: '12 Nov, 12 Dec', confidence: 'high' }] } }, attempts: 1 })
  assert.deepEqual(await q(`SELECT 1 FROM memory_notes WHERE user_id = $1 AND kind = 'pattern'`, [u.id]), [])
  // The reply agent is not told they deleted notes of their own: Delete imported data is not that.
  const ctx = await buildContext(u, [{ id: 'e', kind: 'message', payload: { channel: 'whatsapp', providerId: 'p', kind: 'text', text: 'hi' }, createdAt: new Date() } as never])
  assert.doesNotMatch(ctx, /## Notes they deleted/)
})

test('a look at mail that was waiting on the model when Delete imported data landed writes nothing back', opts, async () => {
  const { deleteImportedData } = await import('../src/web/account.ts')
  const { distil } = await import('../src/connect/observe.ts')
  const { saveTokens } = await import('../src/connect/oauth.ts')
  const { setModelClient } = await import('../src/agent/claude.ts')
  const u = await person()
  await saveTokens(u.id, 'google', { access_token: 't' }, 'me@gmail.com')
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const answer = { observations: [{ text: 'Flight to Porto on 12 Dec', about_them: true }], highlight: 'Your flight to Porto is on Friday', orders: [{ order_id: '', seller: 'Air', item: 'Ticket to Porto', variant: '', quantity: '1', total: '€90', amount: 90, currency: 'EUR', ordered_on: '2026-12-01', reference: 'ABC123', status: 'placed', return_by: '', cancel_by: '', refund: '', refund_by: '' }] }
  // The person deletes their imported data while the model is reading their mail.
  setModelClient({ messages: { create: async () => {
    await deleteImportedData(u.id)
    return { content: [{ type: 'text', text: JSON.stringify(answer) }], stop_reason: 'end_turn', usage }
  } } } as never)
  const out = await distil(u, 'google', 'From: tickets@air.example | Your flight')
  assert.deepEqual([out.observations, out.highlight, out.gone], [[], '', true])
  assert.deepEqual(await q(`SELECT kind FROM memory_notes WHERE user_id = $1`, [u.id]), [])
  assert.deepEqual(await q(`SELECT id FROM orders WHERE user_id = $1`, [u.id]), [])
})
