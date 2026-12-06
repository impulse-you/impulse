// Model calls no one waits on go through the Message Batches API at half price (agent/batch.ts): decideLater stores
// the call, the leading copy's pass sends it in a batch and collects the answer, and the job that takes the answer
// runs once. Nothing here reaches the API: ScriptedModel's batches stand in for it.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { BULK, users, type Job } from '../src/db/repo.ts'
import { onJob } from '../src/runnow.ts'
import { batchCostOf, costOf, decideAllLater, decideLater, decisionParams } from '../src/agent/claude.ts'
import { batchPass, CLAIM_LEASE_MIN, collect, MAX_TRIES, openCalls, sendBatch } from '../src/agent/batch.ts'
import { gauges, levelOf } from '../src/capacity.ts'
import { forgetDb, render } from '../src/metrics.ts'
import { CANCELED, CUT_OFF, ERRORED, EXPIRED, LEFT_OUT, REFUSE, ScriptedModel, uninstall } from './helpers/model.ts'
import { runQueued } from './helpers/jobs.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
// The spend cap reads the database here, not the shared ledger file used in development.
delete process.env.IMPULSE_SPEND_LEDGER
const saved = { inline: process.env.IMPULSE_RUN_INLINE, worker: process.env.IMPULSE_WORKER }

let n = 0
const someone = async () => (await users.create(`+9198000074${String(++n).padStart(2, '0')}`, { status: 'active', timeZone: 'Asia/Kolkata', agentEmail: `bt${n}@mail.impulse.you` })).id
const got: Job[] = []
onJob('test_batch_answer', async (job) => void got.push(job))

const later = (userId: string | null, payload: Record<string, unknown> = { note: 'n1' }) =>
  decideLater({ userId, purpose: 'profile', system: 'Write the profile.', input: 'What is known.', schema: { type: 'object', properties: { profile: { type: 'string' } } }, model: 'claude-haiku-5-5', then: 'test_batch_answer', payload })
const rows = () => q<{ id: string; state: string; batch_id: string | null; result: unknown; error: string | null; request: { tries?: number }; done_at: Date | null }>(`SELECT id, state, batch_id, result, error, request, done_at FROM batch_calls ORDER BY created_at`)
const spendRows = () => q<{ user_id: string | null; purpose: string; model: string; usd: number; input_tokens: number; output_tokens: number }>(`SELECT user_id, purpose, model, usd::float AS usd, input_tokens, output_tokens FROM spend ORDER BY created_at`)
const answerJobs = () => q<{ id: string }>(`SELECT id FROM jobs WHERE kind = 'test_batch_answer'`)

beforeEach(async () => {
  got.length = 0
  delete process.env.IMPULSE_RUN_INLINE
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  delete process.env.IMPULSE_SPEND_CAP_DAY_USD
  for (const [k, v] of [['IMPULSE_RUN_INLINE', saved.inline], ['IMPULSE_WORKER', saved.worker]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})
after(async () => {
  if (hasDb) await closeDb()
})

test('a batched call costs half of every token, on the same model', () => {
  const u = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 4000, cache_creation_input_tokens: 100 }
  assert.equal(batchCostOf('claude-haiku-5-5', { input_tokens: 1000, output_tokens: 200 }), 0.0001)
  assert.equal(batchCostOf('claude-opus-5-5', u), costOf('claude-opus-5-5', u) / 2)
  assert.equal(batchCostOf('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 1_000_000 }), 12)
})

test('on a copy that runs the new kinds in place, decideLater still decides at once and runs the handler there', opts, async () => {
  Object.assign(process.env, { IMPULSE_RUN_INLINE: '1', IMPULSE_WORKER: '0' })
  const u = await someone()
  const m = new ScriptedModel([], [{ profile: 'Runs a bakery.' }]).install()
  await later(u)
  assert.deepEqual(got.map((j) => j.payload), [{ note: 'n1', result: { profile: 'Runs a bakery.' } }])
  assert.deepEqual(await rows(), [], 'nothing is stored for a batch')
  assert.deepEqual(m.batches.calls, [])
  assert.equal((await spendRows())[0]!.usd, 0, 'at the price of a call made at once (the stand-in reports no tokens)')
  m.done()
})

test('a call is stored, sent once in a batch, and its answer reaches its job once, with the payload, at half price', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  await later(u, { note: 'n1', due: '2026-12-06' })
  const [row] = await rows()
  assert.equal(row!.state, 'waiting')
  assert.deepEqual([m.decisions.length, m.batches.calls.length, got.length], [0, 0, 0], 'nothing is asked of the model, and nothing runs, in the caller')

  assert.deepEqual(await batchPass(), { settled: 0, sent: 1 })
  assert.equal(m.batches.made.length, 1)
  const [sent] = m.batches.made[0]!.requests
  assert.equal(sent!.custom_id, row!.id, 'the row is its own custom_id')
  assert.deepEqual(sent!.params, decisionParams({ model: 'claude-haiku-5-5', system: 'Write the profile.', input: 'What is known.', schema: { type: 'object', properties: { profile: { type: 'string' } } } }), 'the same request decide sends')
  assert.deepEqual((await rows()).map((r) => [r.state, r.batch_id]), [['sent', 'msgbatch_1']])

  // Still running: it is asked about, and nothing else happens.
  assert.deepEqual(await batchPass(), { settled: 0, sent: 0 })
  assert.deepEqual(m.batches.calls.slice(1), [['retrieve', 'msgbatch_1']])

  m.batches.end('msgbatch_1', [{ profile: 'Runs a bakery, in their words.' }])
  assert.deepEqual(await batchPass(), { settled: 1, sent: 0 })
  const [done] = await rows()
  assert.deepEqual([done!.state, done!.result, done!.error], ['done', { profile: 'Runs a bakery, in their words.' }, null])
  assert.ok(done!.done_at)
  assert.deepEqual((await q<{ id: string; priority: number }>(`SELECT id, priority FROM jobs WHERE kind = 'test_batch_answer'`)).map((j) => [j.id, j.priority]), [[`batch:${row!.id}`, BULK]], 'one job, its id taken from the call, behind what people wait on')
  assert.equal(await runQueued('test_batch_answer'), 1)
  assert.deepEqual(got.map((j) => [j.userId, j.payload]), [[u, { note: 'n1', due: '2026-12-06', result: { profile: 'Runs a bakery, in their words.' } }]])

  assert.deepEqual(await spendRows(), [{ user_id: u, purpose: 'profile', model: 'claude-haiku-5-5', usd: 0.0001, input_tokens: 1000, output_tokens: 200 }], 'paid for once, at half price, under its purpose and person')
  assert.deepEqual(m.batches.calls.slice(-3), [['retrieve', 'msgbatch_1'], ['results', 'msgbatch_1'], ['delete', 'msgbatch_1']], 'once collected, the API\'s copy is deleted')

  // Collected again, by a later pass: nothing more.
  const asked = m.batches.calls.length
  assert.deepEqual(await batchPass(), { settled: 0, sent: 0 })
  assert.equal(await collect(), 0)
  assert.equal(m.batches.calls.length, asked, 'with nothing open, no API call')
  assert.equal((await answerJobs()).length, 1)
  assert.equal((await spendRows()).length, 1)
  m.done()
})

test('two copies collecting the same batch at once settle each call once', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  for (let i = 0; i < 5; i++) await later(u, { i })
  await batchPass()
  const which = new Map((await q<{ id: string; i: number }>(`SELECT id, (then_payload->>'i')::int AS i FROM batch_calls`)).map((r) => [r.id, r.i]))
  m.batches.end('msgbatch_1', [0, 1, 2, 3, 4].map(() => (r: { custom_id: string }) => ({ profile: `p${which.get(r.custom_id)}` })))
  // Two passes (as on two copies, past the pass lock) read the same results side by side.
  const [a, b] = await Promise.all([collect(), collect()])
  assert.equal(a + b, 5)
  assert.equal((await answerJobs()).length, 5)
  assert.equal(await runQueued('test_batch_answer'), 5)
  assert.deepEqual(got.map((j) => (j.payload as { i: number; result: { profile: string } })).map((p) => `p${p.i}` === p.result.profile).sort(), [true, true, true, true, true], 'each job gets its own call\'s answer')
  assert.equal((await spendRows()).length, 5)
  m.done()
})

test('a copy that dies between making a batch and recording it loses nothing and doubles nothing', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  await later(u)
  // The dead pass: it claimed the call and made a batch with it, but never wrote the batch's id down.
  const [row] = await rows()
  await q(`UPDATE batch_calls SET batch_id = 'claim:dead', sent_at = now() - make_interval(mins => $1) WHERE id = $2`, [CLAIM_LEASE_MIN - 1, row!.id])
  m.batches.made.push({ id: 'msgbatch_orphan', requests: [{ custom_id: row!.id, params: decisionParams({ model: 'claude-haiku-5-5', system: 's', input: 'i', schema: {} }) as never }] })

  assert.deepEqual(await batchPass(), { settled: 0, sent: 0 }, 'a claim inside its lease may still be at work: left alone')
  await q(`UPDATE batch_calls SET sent_at = now() - make_interval(mins => $1) WHERE id = $2`, [CLAIM_LEASE_MIN + 1, row!.id])
  assert.deepEqual(await batchPass(), { settled: 0, sent: 1 }, 'past its lease, the call is sent again')
  assert.deepEqual((await rows()).map((r) => [r.state, r.batch_id]), [['sent', 'msgbatch_2']])

  // Both batches end; only the one written down is ever asked about.
  m.batches.end('msgbatch_orphan', [{ profile: 'from the orphan' }])
  m.batches.end('msgbatch_2', [{ profile: 'from the batch recorded' }])
  assert.deepEqual(await batchPass(), { settled: 1, sent: 0 })
  assert.ok(!m.batches.calls.some(([, id]) => id === 'msgbatch_orphan'))
  await runQueued('test_batch_answer')
  assert.deepEqual(got.map((j) => j.payload), [{ note: 'n1', result: { profile: 'from the batch recorded' } }])
  m.done()
})

test('a create that fails, even after the API made the batch, lets the calls go at once and delivers them once', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  await later(u)
  m.batches.failCreate = { made: false }
  await assert.rejects(sendBatch(), /Connection error/)
  assert.deepEqual((await rows()).map((r) => [r.state, r.batch_id]), [['waiting', null]])
  m.batches.failCreate = { made: true }
  await assert.rejects(sendBatch(), /timed out/)
  assert.deepEqual((await rows()).map((r) => [r.state, r.batch_id]), [['waiting', null]], 'a timeout cannot say whether the batch was made: the call goes back all the same')
  assert.equal(await sendBatch(), 1)
  m.batches.end('msgbatch_1', [{ profile: 'never delivered' }])
  m.batches.end('msgbatch_2', [{ profile: 'delivered' }])
  assert.equal(await collect(), 1)
  await runQueued('test_batch_answer')
  assert.deepEqual(got.map((j) => (j.payload as { result: unknown }).result), [{ profile: 'delivered' }])
  m.done()
})

test('a call that errors, expires or is cancelled is sent again, and after its last try is given up and reported', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  await later(u)
  const [row] = await rows()
  const outcomes = [ERRORED, EXPIRED, CANCELED]
  for (const [i, o] of outcomes.entries()) {
    assert.equal((await batchPass()).sent, 1, `try ${i + 1} is sent`)
    m.batches.end(undefined, [o])
    await collect()
    const [r] = await rows()
    assert.equal(r!.request.tries, i + 1)
    if (i + 1 < MAX_TRIES) assert.deepEqual([r!.state, r!.batch_id, r!.done_at], ['waiting', null, null], 'back to wait for the next batch')
    assert.match(r!.error!, [/errored in its batch \(api_error: Internal server error\)/, /expired in its batch/, /canceled in its batch/][i]!)
  }
  assert.equal(MAX_TRIES, 3)
  const [r] = await rows()
  assert.equal(r!.state, 'done')
  assert.ok(r!.done_at)
  assert.deepEqual(await answerJobs(), [], 'its handler never runs')
  assert.equal((await q(`SELECT 1 FROM limits WHERE key = 'alert:batch-failed:profile'`)).length, 1, 'the owner is told')
  assert.deepEqual(await spendRows(), [], 'nothing answered, nothing paid')
  assert.deepEqual(m.batches.made.map((b) => b.requests.map((x) => x.custom_id)), [[row!.id], [row!.id], [row!.id]])
  assert.deepEqual(await batchPass(), { settled: 0, sent: 0 })
  m.done()
})

test('a refused or cut-off answer is an error, paid for, and sent again; a call left out of the results too', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  await later(u, { i: 0 })
  await later(u, { i: 1 })
  await later(u, { i: 2 })
  await batchPass()
  const ids = m.batches.made[0]!.requests.map((r) => r.custom_id)
  const by = new Map([[ids[0], REFUSE], [ids[1], CUT_OFF], [ids[2], LEFT_OUT]])
  m.batches.end('msgbatch_1', ids.map((id) => () => by.get(id)))
  assert.equal(await collect(), 3)
  const all = await rows()
  const err = (id: string) => all.find((r) => r.id === id)!
  assert.match(err(ids[0]!).error!, /profile: refused/)
  assert.match(err(ids[1]!).error!, /profile: the answer did not fit in 16000 tokens/)
  assert.match(err(ids[2]!).error!, /profile: missing from its batch's results/)
  assert.deepEqual(all.map((r) => [r.state, r.request.tries]), [['waiting', 1], ['waiting', 1], ['waiting', 1]])
  assert.deepEqual(await answerJobs(), [])
  assert.equal((await spendRows()).length, 2, 'the refused and the cut-off answers cost their tokens')
  assert.deepEqual(await batchPass(), { settled: 0, sent: 3 }, 'all three go in the next batch')
  m.done()
})

test('a batch the API no longer knows has its calls sent again', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  await later(u)
  await batchPass()
  m.batches.gone.add('msgbatch_1')
  assert.deepEqual(await batchPass(), { settled: 1, sent: 1 })
  assert.match((await rows())[0]!.error!, /missing from its batch's results/)
  assert.equal((await rows())[0]!.batch_id, 'msgbatch_2')
})

test('one batch that cannot be read does not hold up the others', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  await later(u, { i: 0 })
  await batchPass()
  await later(u, { i: 1 })
  await batchPass()
  m.batches.end('msgbatch_2', [{ profile: 'second' }])
  // msgbatch_1 says it ended but its results cannot be read now.
  m.batches.end('msgbatch_1', [{ profile: 'first' }])
  const real = m.batches.client().results
  let failing = true
  const c = m.batches.client()
  const { setModelClient } = await import('../src/agent/claude.ts')
  setModelClient({ messages: { batches: { ...c, results: async (id: string, p?: unknown, o?: unknown) => {
    if (id === 'msgbatch_1' && failing) throw new Error('socket hang up')
    return real(id, p, o)
  } } } })
  const logged: unknown[] = []
  const was = console.error
  console.error = (...a: unknown[]) => void logged.push(a.join(' '))
  try {
    assert.equal(await collect(), 1)
  } finally {
    console.error = was
  }
  assert.match(String(logged[0]), /\[batch\] batch msgbatch_1 not collected: socket hang up/)
  failing = false
  assert.equal(await collect(), 1, 'read on the next pass')
  assert.equal((await answerJobs()).length, 2)
})

test('a batch holds as many calls as it is allowed, oldest first; the rest go in the next', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  for (let i = 0; i < 3; i++) await later(u, { i })
  const ids = (await rows()).map((r) => r.id)
  assert.equal(await sendBatch(2), 2)
  assert.deepEqual(m.batches.made[0]!.requests.map((r) => r.custom_id).sort(), ids.slice(0, 2).sort())
  assert.equal(await sendBatch(2), 1)
  assert.deepEqual(m.batches.made[1]!.requests.map((r) => r.custom_id), [ids[2]])
  assert.equal(await sendBatch(2), 0)
})

test('a batch never weighs more than it may: what does not fit waits for the next, and one call always goes', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  for (let i = 0; i < 3; i++) await later(u, { i })
  process.env.IMPULSE_BATCH_MAX_BYTES = '10'
  try {
    assert.equal(await sendBatch(), 1, 'one call, even larger than the limit')
    assert.deepEqual((await rows()).map((r) => r.state).sort(), ['sent', 'waiting', 'waiting'])
    assert.deepEqual((await rows()).filter((r) => r.state === 'waiting').map((r) => r.batch_id), [null, null], 'what did not fit is let go at once')
    assert.equal(await sendBatch(), 1)
    assert.equal(await sendBatch(), 1)
    assert.equal(await sendBatch(), 0)
  } finally {
    delete process.env.IMPULSE_BATCH_MAX_BYTES
  }
  assert.equal(m.batches.made.length, 3)
})

test('the spending cap stops sending; the calls wait for it', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  await later(u)
  process.env.IMPULSE_SPEND_CAP_DAY_USD = '1'
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd) VALUES (gen_random_uuid(), NULL, 'claude-opus-5-5', 'test', 0, 0, 0, 0, 2)`)
  assert.deepEqual(await batchPass(), { settled: 0, sent: 0 })
  assert.deepEqual(m.batches.calls, [])
  assert.deepEqual((await rows()).map((r) => [r.state, r.batch_id]), [['waiting', null]])
  delete process.env.IMPULSE_SPEND_CAP_DAY_USD
  assert.equal((await batchPass()).sent, 1)
})

test('with no call open, the pass makes no API call', opts, async () => {
  const m = new ScriptedModel().install()
  assert.deepEqual(await batchPass(), { settled: 0, sent: 0 })
  await q(`INSERT INTO batch_calls (id, purpose, request, then_kind, then_payload, state, done_at) VALUES ('old', 'profile', '{}', 'test_batch_answer', '{}', 'done', now())`)
  assert.deepEqual(await batchPass(), { settled: 0, sent: 0 })
  assert.deepEqual(m.batches.calls, [])
})

test('the oldest open call is watched: a gauge that alerts past a day, and a metric', opts, async () => {
  const gauge = gauges.find((g) => g.name === 'Model calls waiting for a batch')!
  assert.ok(gauge)
  const none = (await gauge.read())!
  assert.deepEqual([none.used, none.note, levelOf(gauge, none)], [0, '0 call(s) open', 'ok'])
  new ScriptedModel().install()
  const u = await someone()
  await later(u)
  await later(u)
  await q(`UPDATE batch_calls SET created_at = now() - interval '25 hours' WHERE id = (SELECT id FROM batch_calls ORDER BY id LIMIT 1)`)
  const late = (await gauge.read())!
  assert.deepEqual([late.used, late.limit, late.note, levelOf(gauge, late)], [25, 24, '2 call(s) open', 'critical'])
  await q(`UPDATE batch_calls SET created_at = now() - interval '20 hours'`)
  assert.equal(levelOf(gauge, (await gauge.read())!), 'ok', 'under a day is not yet a problem: a batch may take one')
  const o = await openCalls()
  assert.equal(o.count, 2)
  forgetDb()
  const text = await render()
  assert.match(text, /^impulse_batch_calls_open\{[^}]*\} 2$/m)
  assert.match(text, /^impulse_batch_oldest_seconds\{[^}]*\} 72\d{3}(\.\d+)?$/m)
})

const together = (userId: string | null, n: number, group?: string) =>
  decideAllLater({ userId, asks: Array.from({ length: n }, (_, i) => ({ purpose: 'chunk', system: 'Read this.', input: `part ${i}`, schema: { type: 'object' }, model: 'claude-haiku-5-5' })), then: 'test_batch_answer', payload: { step: 'mail' }, ...(group ? { group } : {}) })

test('calls answered together reach their job once, when the last is done, with every answer or error in order', opts, async () => {
  const u = await someone()
  const m = new ScriptedModel().install()
  const group = await together(u, 3)
  assert.deepEqual((await rows()).map((r) => r.id).sort(), [`${group}_0`, `${group}_1`, `${group}_2`])
  await batchPass()
  // Part 1 fails for good over its tries; the others are answered at once. Two copies collect side by side.
  for (let pass = 0; pass < MAX_TRIES; pass++) {
    m.batches.end(undefined, m.batches.made.at(-1)!.requests.map(() => (r: { custom_id: string }) => (r.custom_id.endsWith('_1') ? ERRORED : { part: r.custom_id.split('_').pop() })))
    await Promise.all([collect(), collect()])
    assert.equal((await answerJobs()).length, pass + 1 < MAX_TRIES ? 0 : 1, 'only once all are done')
    await sendBatch()
  }
  assert.deepEqual((await answerJobs()).map((j) => j.id), [`batch:${group}`])
  await runQueued('test_batch_answer')
  assert.equal(got.length, 1)
  const p = got[0]!.payload as { step: string; answers: Array<{ result?: unknown; error?: string }>; batchGroup?: unknown }
  assert.equal(p.step, 'mail')
  assert.equal(p.batchGroup, undefined, 'the group\'s own bookkeeping is not handed on')
  assert.deepEqual(p.answers[0], { result: { part: '0' } })
  assert.match(p.answers[1]!.error!, /chunk: errored in its batch/)
  assert.deepEqual(p.answers[2], { result: { part: '2' } })
  assert.equal(await collect(), 0)
  assert.equal((await answerJobs()).length, 1)
  m.done()
})

test('calls answered together, in place, are decided at once, an error kept as its answer; a group id is checked', opts, async () => {
  Object.assign(process.env, { IMPULSE_RUN_INLINE: '1', IMPULSE_WORKER: '0' })
  const u = await someone()
  const m = new ScriptedModel([], [{ part: 0 }, REFUSE]).install()
  await together(u, 2)
  assert.deepEqual(got.map((j) => j.payload), [{ step: 'mail', answers: [{ result: { part: 0 } }, { error: 'chunk: refused' }] }])
  assert.deepEqual(await rows(), [])
  await assert.rejects(together(u, 1, 'bad_group'), /may not contain "_"/)
  m.done()
})

/** A person with one call already in a batch and one still waiting, both of kind `then`. */
async function sentAndWaiting(then: string) {
  const u = await someone()
  const m = new ScriptedModel().install()
  const ask = (input: string) => decideLater({ userId: u, purpose: 'profile', system: 'Write the profile.', input, schema: { type: 'object' }, model: 'claude-haiku-5-5', then, payload: { lease: 'x', mail: input } })
  await ask('Their mail says they fly to Lisbon on 3 Jan.')
  await batchPass()
  await ask('Their calendar has a dentist on Friday.')
  const [sent, waiting] = await rows()
  assert.deepEqual([sent!.state, waiting!.state], ['sent', 'waiting'])
  return { u, m, sent: sent!.id }
}
const scrubbed = () => q<{ id: string; user_id: string | null; purpose: string; state: string; request: unknown; then_kind: string; then_payload: unknown; batch_id: string | null }>(`SELECT id, user_id, purpose, state, request, then_kind, then_payload, batch_id FROM batch_calls`)

/** After the person's data is forgotten: the next collect keeps nothing, runs nothing, and deletes the batch at the API. */
async function collectedAfterForgetting(m: ScriptedModel, sent: string) {
  m.batches.end('msgbatch_1', [{ profile: 'Flies to Lisbon on 3 Jan.' }])
  assert.deepEqual(await batchPass(), { settled: 1, sent: 0 })
  const [row] = await q<{ state: string; result: unknown; error: string | null; user_id: string | null }>(`SELECT state, result, error, user_id FROM batch_calls WHERE id = $1`, [sent])
  assert.deepEqual(row, { state: 'done', result: null, error: null, user_id: null }, 'nothing of the answer is kept')
  assert.deepEqual(await q(`SELECT 1 FROM jobs`), [], 'no job is queued')
  assert.deepEqual(m.batches.calls.slice(-1), [['delete', 'msgbatch_1']], 'the batch is deleted at the API')
  assert.deepEqual(await q<{ user_id: string | null }>(`SELECT user_id FROM spend`), [{ user_id: null }], 'its cost is still counted, under no one')
  assert.deepEqual(await batchPass(), { settled: 0, sent: 0 })
}

test('Delete imported data deletes a waiting call and scrubs one already in a batch, which is then collected keeping nothing', opts, async () => {
  const { PROFILE_WRITTEN } = await import('../src/memory/profile.ts')
  const { deleteImportedData } = await import('../src/web/account.ts')
  const { u, m, sent } = await sentAndWaiting(PROFILE_WRITTEN)
  await later(u, { kept: true })
  await deleteImportedData(u)
  const left = await scrubbed()
  assert.deepEqual(left.find((r) => r.id === sent), { id: sent, user_id: null, purpose: 'profile', state: 'sent', request: { model: 'claude-haiku-5-5' }, then_kind: 'forgotten', then_payload: {}, batch_id: 'msgbatch_1' }, 'names no one and holds none of their data')
  assert.equal(left.length, 2, 'the waiting one is gone')
  assert.ok(left.some((r) => r.then_kind === 'test_batch_answer' && r.user_id === u), 'calls of other kinds stay')
  await q(`DELETE FROM batch_calls WHERE then_kind = 'test_batch_answer'`)
  await collectedAfterForgetting(m, sent)
})

test('the account erase does the same: no call names them, and the one in a batch is collected keeping nothing', opts, async () => {
  const { eraseAccount } = await import('../src/web/account.ts')
  const { u, m, sent } = await sentAndWaiting('test_batch_answer')
  await eraseAccount(u)
  assert.deepEqual(await q(`SELECT 1 FROM batch_calls WHERE user_id = $1`, [u]), [])
  assert.deepEqual((await scrubbed()).map((r) => [r.id, r.then_kind, r.then_payload, r.request]), [[sent, 'forgotten', {}, { model: 'claude-haiku-5-5' }]])
  await collectedAfterForgetting(m, sent)
  assert.equal(got.length, 0)
})
