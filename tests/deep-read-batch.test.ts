// A version rerun of the deep read sends its model calls through the Message Batches API at half price (connect/read.ts
// runStep with later, agent/batch.ts): the account is read at once, the calls wait in a batch, and the step is written
// when its answers come, once. A first read, a backfill, and a copy that runs jobs in place never batch. Google is a
// stand-in and the model is scripted.
import { hasDb, jsonResponse, on, opts, person, reset, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { BULK, jobs, users } from '../src/db/repo.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { batchPass, collect } from '../src/agent/batch.ts'
import { BATCH_WAIT_MS, READ_JOB, READ_STEP_JOB, READ_STEPS, readJob, readPersonNow, readGen } from '../src/connect/read.ts'
import { deleteImportedData } from '../src/web/account.ts'
import { ERRORED, ScriptedModel, uninstall, type BatchRequest, type Request } from './helpers/model.ts'
import { runQueued } from './helpers/jobs.ts'
import '../src/connect/wire.ts'

const saved = { steps: { ...READ_STEPS }, inline: process.env.IMPULSE_RUN_INLINE, worker: process.env.IMPULSE_WORKER }
// The spend cap reads the database here, not the shared ledger file used in development.
delete process.env.IMPULSE_SPEND_LEDGER
beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  delete process.env.IMPULSE_RUN_INLINE
  Object.assign(READ_STEPS, saved.steps)
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  for (const [k, v] of [['IMPULSE_RUN_INLINE', saved.inline], ['IMPULSE_WORKER', saved.worker]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  Object.assign(READ_STEPS, saved.steps)
  if (hasDb) await closeDb()
})

const ACCOUNT = 'me@gmail.com'

/** A Gmail account as a stand-in: `inbox` messages, "Order 0" to "Order n-1", and `sent` mails to one colleague. */
function gmail(inbox: number, sent = 0) {
  const mail = Array.from({ length: inbox }, (_, i) => ({ id: `in${i}`, subject: `Order ${i}` }))
  const out = Array.from({ length: sent }, (_, i) => ({ id: `out${i}`, subject: `Hi ${i}`, to: 'Anjali Rao <anjali@studio.example>' }))
  on('https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs', () => jsonResponse({ sendAs: [] }))
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages?', (req) => {
    const url = new URL(req.url)
    if (/in:sent/.test(url.searchParams.get('q') ?? '')) return jsonResponse({ messages: out.map((m) => ({ id: m.id })) })
    const max = Number(url.searchParams.get('maxResults'))
    const from = Number(url.searchParams.get('pageToken') ?? 0)
    return jsonResponse({ messages: mail.slice(from, from + max).map((m) => ({ id: m.id })), ...(from + max < mail.length ? { nextPageToken: String(from + max) } : {}) })
  })
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages/', (req) => {
    const id = new URL(req.url).pathname.split('/').pop()!
    const m = [...mail, ...out].find((x) => x.id === id)! as { subject: string; to?: string }
    return jsonResponse({ id, threadId: `t-${id}`, snippet: 'delivered', payload: { headers: [{ name: 'Subject', value: m.subject }, { name: 'From', value: m.to ? 'Me <me@gmail.com>' : 'orders@shop.example' }, { name: 'Date', value: 'Tue, 1 Dec 2026 10:00:00 +0000' }, ...(m.to ? [{ name: 'To', value: m.to }] : [])] } })
  })
  // What learning from a read looks at for the week ahead.
  on('https://www.googleapis.com/calendar/v3/', () => jsonResponse({ items: [] }))
}

/** The first order a chunk of mail holds, from the lines the model is shown. */
const firstOrder = (input: unknown) => String(input).split('\n')[0]!.split(' | ')[2]
/** The model's answer to a chunk of mail, one fact naming the chunk's first order, worded by `how`. */
const mailAnswer = (how: string) => (input: unknown) => ({ observations: [{ text: `${how} ${firstOrder(input)}`, about_them: true }], orders: [] })

/** The model, for what is asked at once: the year of mail as `how` says, and what learning from a read asks. */
function model(how = 'Read') {
  const answer = (r: Request) => {
    const system = String(r.system)
    if (/past mail \(sender/.test(system)) return mailAnswer(how)(r.messages[0]!.content)
    if (/how a person writes email/.test(system)) return sentAnswer

    if (/what a personal assistant now knows/.test(system)) return { summary: 'Orders from the shop.' }
    if (/travel profile/.test(system)) return { seat: '', meal: '', airlines: '', hotel_areas: '', loyalty: [] }
    if (/study what a person actually did/.test(system)) return { patterns: [] }
    if (/planning helpful offers/.test(system)) return { offers: [] }
    if (/the profile a personal assistant keeps/.test(system)) return { profile: 'Orders from the shop (from their mail).' }
    throw new Error(`no answer for ${system.slice(0, 80)}`)
  }
  return new ScriptedModel([], Array.from({ length: 200 }, () => answer)).install()
}
const sentAnswer = { people: [{ name: 'Anjali Rao', text: 'Writes to Anjali Rao most weeks, a colleague' }], sign_off: '', tone: '', learned: [] }
const mailAsked = (m: ScriptedModel) => m.decisions.filter((d) => /past mail \(sender/.test(String(d.system))).length

/** A person with one Google account that grants Gmail only (the other steps count as not granted). */
async function connected(inbox = 50, sent = 0) {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok', scope: 'https://www.googleapis.com/auth/gmail.readonly' }, ACCOUNT)
  gmail(inbox, sent)
  return u.id
}
/** Runs the person's read jobs until none is waiting, as the workers would. */
async function drainReads(userId: string) {
  for (let n = 0; n < 20; n++) {
    const [next] = await jobs.pending(userId, READ_JOB)
    if (!next) return
    await readJob(next)
    await q(`UPDATE jobs SET done_at = now() WHERE id = $1`, [next.id])
  }
  throw new Error('the read never ended')
}
/** The first read, then the mail step's version raised and the rerun the pass would queue for them. */
async function readThenRerun(userId: string) {
  const m = model('Read')
  await jobs.add(READ_JOB, userId, { account: ACCOUNT }, undefined, BULK)
  await drainReads(userId)
  READ_STEPS.mail = saved.steps.mail + 1
  await jobs.add(READ_JOB, userId, { account: ACCOUNT, rerun: true }, undefined, BULK)
  await drainReads(userId)
  return m
}
const facts = async (userId: string) => (await q<{ text: string }>(`SELECT text FROM memory_notes WHERE user_id = $1 AND source = $2 ORDER BY text`, [userId, `google:mail:${ACCOUNT}`])).map((n) => n.text)
const mailRead = async (userId: string) => (await q<{ version: number; skipped: string | null }>(`SELECT r.version, r.skipped FROM google_reads r JOIN connectors c ON c.id = r.connector_id WHERE c.user_id = $1 AND r.step = 'mail'`, [userId]))[0]!
const calls = () => q<{ id: string; state: string; purpose: string; then_kind: string }>(`SELECT id, state, purpose, then_kind FROM batch_calls ORDER BY id`)
const connector = async (userId: string) => (await q<{ read_gen: number; read_retry_at: Date | null }>(`SELECT read_gen, read_retry_at FROM connectors WHERE user_id = $1`, [userId]))[0]!
/** Ends the newest batch, answering each call by `answer` (given the call's index in its group and its input). */
const endWith = (m: ScriptedModel, answer: (i: number, input: unknown) => unknown) =>
  m.batches.end(undefined, m.batches.made.at(-1)!.requests.map(() => (r: BatchRequest) => answer(Number(r.custom_id.split('_').pop()), (r.params.messages as Array<{ content: unknown }>)[0]!.content)))

test('a rerun reads the account now, stores its calls, and writes nothing until they are answered; then it writes the step once', opts, async () => {
  const u = await connected(50)
  const m = await readThenRerun(u)
  assert.deepEqual(await facts(u), ['Read Order 0', 'Read Order 40'], 'the first read, inline: two chunks of mail')
  assert.equal(mailAsked(m), 2, 'the rerun asked nothing at once')

  const stored = await calls()
  assert.equal(stored.length, 2, 'one call per chunk of mail')
  const group = stored[0]!.id.split('_')[0]!
  assert.deepEqual(stored.map((c) => [c.id, c.state, c.purpose, c.then_kind]), [[`${group}_0`, 'waiting', 'observe_backfill', READ_STEP_JOB], [`${group}_1`, 'waiting', 'observe_backfill', READ_STEP_JOB]])
  assert.deepEqual(await mailRead(u), { version: saved.steps.mail, skipped: `batched:${group}` }, 'out in a batch, at its old version')
  assert.ok((await connector(u)).read_retry_at, 'the pass looks at the account again later')
  // The read job run again moves past the step out in a batch instead of reading it again.
  await jobs.add(READ_JOB, u, { account: ACCOUNT, rerun: true }, undefined, BULK)
  await drainReads(u)
  assert.equal((await calls()).length, 2)

  // The batch is sent and answered; until its job runs, nothing is written.
  assert.deepEqual(await batchPass(), { settled: 0, sent: 2 })
  endWith(m, (_, input) => mailAnswer('Reread')(input))
  assert.deepEqual(await batchPass(), { settled: 2, sent: 0 })
  assert.deepEqual(await facts(u), ['Read Order 0', 'Read Order 40'])
  assert.deepEqual((await q<{ id: string }>(`SELECT id FROM jobs WHERE kind = $1`, [READ_STEP_JOB])).map((j) => j.id), [`batch:${group}`], 'one job for the whole group')

  assert.equal(await runQueued(READ_STEP_JOB), 1)
  assert.deepEqual(await facts(u), ['Reread Order 0', 'Reread Order 40'], 'replaced, each once')
  assert.deepEqual(await mailRead(u), { version: saved.steps.mail + 1, skipped: null })
  // The read goes on from there, and is current at the end.
  await drainReads(u)
  assert.deepEqual(await connector(u), { read_gen: readGen(), read_retry_at: null })
  assert.equal(mailAsked(m), 2, 'the year of mail was never asked at once on the rerun')
  const [paid] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM spend WHERE user_id = $1 AND purpose = 'observe_backfill'`, [u])
  assert.equal(paid!.n, 4, 'two chunks at once on the first read, two in the batch')

  // Collected again: nothing changes.
  assert.equal(await collect(), 0)
  assert.equal(await collect(), 0)
  assert.equal(await runQueued(READ_STEP_JOB), 0)
  assert.equal((await q(`SELECT 1 FROM jobs WHERE kind = $1`, [READ_STEP_JOB])).length, 1)
  assert.deepEqual(await facts(u), ['Reread Order 0', 'Reread Order 40'])
  // The answer's job run twice changes nothing either.
  const { readStepJob } = await import('../src/connect/read.ts')
  const [done] = await q<{ payload: Record<string, unknown> }>(`SELECT payload FROM jobs WHERE kind = $1`, [READ_STEP_JOB])
  await readStepJob({ id: 'again', kind: READ_STEP_JOB, userId: u, payload: done!.payload, attempts: 1 } as never)
  assert.deepEqual(await facts(u), ['Reread Order 0', 'Reread Order 40'])
})

test('a first read never batches, and nor does a backfill or a copy that runs jobs in place', opts, async () => {
  const u = await connected(10)
  const m = model('Read')
  await jobs.add(READ_JOB, u, { account: ACCOUNT }, undefined, BULK)
  await drainReads(u)
  assert.deepEqual(await facts(u), ['Read Order 0'])
  // The owner's backfill reads the step again now.
  READ_STEPS.mail = saved.steps.mail + 1
  await readPersonNow(u, ['mail'])
  assert.equal(mailAsked(m), 2)
  // A rerun on a copy that runs jobs in place (the preview) is read at once too.
  READ_STEPS.mail = saved.steps.mail + 2
  Object.assign(process.env, { IMPULSE_RUN_INLINE: '1', IMPULSE_WORKER: '0' })
  await jobs.add(READ_JOB, u, { account: ACCOUNT, rerun: true }, undefined, BULK)
  await drainReads(u)
  assert.equal(mailAsked(m), 3)
  assert.deepEqual(await mailRead(u), { version: saved.steps.mail + 2, skipped: null })
  assert.deepEqual(await calls(), [])
  assert.deepEqual(m.batches.calls, [])
})

test('a chunk of mail given up after its tries is left out, and the rest of the year is still written', opts, async () => {
  const u = await connected(50)
  const m = await readThenRerun(u)
  // The first chunk errors on every try; the second is answered at once.
  const told: string[] = []
  const was = console.error
  console.error = (...a: unknown[]) => void told.push(a.join(' '))
  try {
    for (let pass = 0; pass < 3; pass++) {
      await batchPass()
      endWith(m, (i, input) => (i === 0 ? ERRORED : mailAnswer('Reread')(input)))
    }
    await batchPass()
  } finally {
    console.error = was
  }
  assert.ok(told.some((t) => /\[alert\] A observe_backfill model call failed 3 times .* so its google_read_step job runs without that answer/.test(t)), 'the owner is told')
  assert.equal((await q(`SELECT 1 FROM batch_calls WHERE done_at IS NULL`)).length, 0)
  assert.equal(await runQueued(READ_STEP_JOB), 1)
  assert.deepEqual(await facts(u), ['Reread Order 40'])
  assert.deepEqual(await mailRead(u), { version: saved.steps.mail + 1, skipped: null })
})

test('a year of mail with no answer at all is not written over what was read; the step is passed over', opts, async () => {
  const u = await connected(50)
  const m = await readThenRerun(u)
  for (let pass = 0; pass < 3; pass++) {
    await batchPass()
    endWith(m, () => ERRORED)
  }
  await batchPass()
  assert.equal(await runQueued(READ_STEP_JOB), 1)
  assert.deepEqual(await facts(u), ['Read Order 0', 'Read Order 40'], 'what was read before stays')
  assert.deepEqual(await mailRead(u), { version: saved.steps.mail, skipped: 'failed' }, 'tried again by the pass a day later')
  // A day later it goes out again, and fails again: now it counts as read, and is not paid for every day.
  await jobs.add(READ_JOB, u, { account: ACCOUNT, rerun: true }, undefined, BULK)
  await drainReads(u)
  assert.match((await mailRead(u)).skipped!, /^batched:/)
  for (let pass = 0; pass < 3; pass++) {
    await batchPass()
    endWith(m, () => ERRORED)
  }
  await batchPass()
  assert.equal(await runQueued(READ_STEP_JOB), 1)
  assert.deepEqual(await mailRead(u), { version: saved.steps.mail + 1, skipped: 'failed twice' })
  assert.deepEqual(await facts(u), ['Read Order 0', 'Read Order 40'])
})

test('with two steps out in batches, what was read is learned from once, after the last is answered', opts, async () => {
  const u = await connected(10, 3)
  const m = model('Read')
  const learned = () => m.decisions.filter((d) => /what a personal assistant now knows/.test(String(d.system))).length
  await jobs.add(READ_JOB, u, { account: ACCOUNT }, undefined, BULK)
  await drainReads(u)
  assert.equal(learned(), 1, 'the first read is learned from')
  READ_STEPS.sent = saved.steps.sent + 1
  READ_STEPS.mail = saved.steps.mail + 1
  await jobs.add(READ_JOB, u, { account: ACCOUNT, rerun: true }, undefined, BULK)
  await drainReads(u)
  assert.equal((await calls()).length, 2, 'sent and one chunk of mail, each in its own group')
  assert.equal(learned(), 1, 'nothing learned while both are out')
  await batchPass()
  endWith(m, (_, input) => (/Who they write to/.test(String(input)) ? sentAnswer : mailAnswer('Reread')(input)))
  await batchPass()
  // The answers' jobs run one after the other, the read carried on to its end after each.
  const { readStepJob } = await import('../src/connect/read.ts')
  const answered = await q<{ id: string; payload: Record<string, unknown> }>(`SELECT id, payload FROM jobs WHERE kind = $1 ORDER BY id`, [READ_STEP_JOB])
  assert.equal(answered.length, 2)
  for (const j of answered) {
    await readStepJob({ id: j.id, kind: READ_STEP_JOB, userId: u, payload: j.payload, attempts: 1 } as never)
    await q(`UPDATE jobs SET done_at = now() WHERE id = $1`, [j.id])
    await drainReads(u)
  }
  assert.equal(learned(), 2, 'learned from once more, with both steps written')
  assert.deepEqual(await facts(u), ['Reread Order 0'])
  assert.deepEqual(await connector(u), { read_gen: readGen(), read_retry_at: null })
})

test('a stale answer changes nothing: the version raised again, or the step read again meanwhile', opts, async () => {
  const u = await connected(50)
  const m = await readThenRerun(u)
  await batchPass()
  endWith(m, (_, input) => mailAnswer('Stale')(input))
  // A better mail step again, before the answers came.
  READ_STEPS.mail = saved.steps.mail + 2
  await batchPass()
  assert.equal(await runQueued(READ_STEP_JOB), 1)
  assert.deepEqual(await facts(u), ['Read Order 0', 'Read Order 40'])
  assert.equal((await mailRead(u)).version, saved.steps.mail)

  // Out in a batch again; meanwhile the owner's backfill reads the step now. The batch's answers come after.
  await jobs.add(READ_JOB, u, { account: ACCOUNT, rerun: true }, undefined, BULK)
  await q(`UPDATE google_reads SET done_at = now() - make_interval(secs => $1) WHERE step = 'mail'`, [BATCH_WAIT_MS / 1000 + 60])
  await drainReads(u)
  assert.equal((await calls()).filter((c) => c.state === 'waiting').length, 2, 'a step out too long is read afresh')
  await readPersonNow(u, ['mail'])
  assert.deepEqual(await facts(u), ['Read Order 0', 'Read Order 40'])
  await batchPass()
  endWith(m, (_, input) => mailAnswer('Late')(input))
  await batchPass()
  assert.equal(await runQueued(READ_STEP_JOB), 1)
  assert.deepEqual(await facts(u), ['Read Order 0', 'Read Order 40'], 'the backfill read it, so the late answers are dropped')
  assert.deepEqual(await mailRead(u), { version: saved.steps.mail + 2, skipped: null })
})

test('Delete imported data removes the calls still out that hold what was read', opts, async () => {
  const u = await connected(50)
  await readThenRerun(u)
  await q(`INSERT INTO batch_calls (id, user_id, purpose, request, then_kind, then_payload) VALUES ('p1', $1, 'profile', '{}', 'profile_written', '{}'), ('o1', $1, 'other', '{}', 'test_other', '{}')`, [u])
  assert.equal((await calls()).length, 4)
  await deleteImportedData(u)
  assert.deepEqual((await calls()).map((c) => c.id), ['o1'], 'the rerun\'s and the profile\'s calls go; others stay')
  assert.ok(await users.byId(u))
})
