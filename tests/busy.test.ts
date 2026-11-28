// When a provider says "slow down", Impulse waits and tries again; and replies people are waiting on are
// handled before Impulse's own follow-ups.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, jobs, users } from '../src/db/repo.ts'
import { busyFor, onJob, runJob } from '../src/worker.ts'
import { deliver, pacing } from '../src/gateway/deliver.ts'
import { FakeChannel } from '../src/gateway/fake.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})
const person = (n: number) => users.create(`+1202555${String(n).padStart(4, '0')}`, { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: `busy${n}@mail.impulse.you` })

test("replies are taken before Impulse's own follow-ups and check-ins, however many of those are queued", opts, async () => {
  const quiet = await Promise.all([1, 2, 3, 4, 5].map(person))
  // A backlog of Impulse's own work, all older than the reply that arrives next.
  for (const u of quiet) await events.add(u.id, 'nudge', { about: 'x', need: 'y' })
  await q(`UPDATE jobs SET run_at = now() - interval '10 minutes'`)
  const writer = await person(9)
  await events.add(writer.id, 'message', { text: 'hello?' })
  assert.equal((await jobs.claim('copy-a'))?.userId, writer.id, 'the person who wrote goes first')
  // Someone with a follow-up queued writes in: their wake moves up with them.
  await events.add(quiet[2]!.id, 'message', { text: 'here is my address' })
  assert.equal((await jobs.claim('copy-a'))?.userId, quiet[2]!.id)
  const rest = []
  for (let j; (j = await jobs.claim('copy-a')); ) rest.push(j.userId)
  assert.equal(rest.length, 4, 'and the follow-ups still all run')
})

test('a "slow down" puts the job back for later without spending a try; any other error is a failure as before', opts, async () => {
  const u = await person(10)
  let calls = 0
  onJob('busy_probe', async () => {
    calls++
    throw Object.assign(new Error('429 {"type":"error","error":{"type":"rate_limit_error"}}'), { status: 429, headers: { 'retry-after': '20' } })
  })
  const id = await jobs.add('busy_probe', u.id, {})
  for (let i = 0; i < 7; i++) {
    await q(`UPDATE jobs SET run_at = now() - interval '1 second' WHERE id = $1`, [id])
    const job = await jobs.claim('copy-a')
    assert.equal(job?.id, id, `try ${i + 1} is still allowed`)
    await runJob(job!)
  }
  assert.equal(calls, 7, 'more tries than the five a job has: none of them counted')
  const [row] = await q<{ attempts: number; due_in: number; done: boolean }>(`SELECT attempts, extract(epoch FROM run_at - now()) AS due_in, done_at IS NOT NULL AS done FROM jobs WHERE id = $1`, [id])
  assert.equal(row!.attempts, 0)
  assert.equal(row!.done, false)
  assert.ok(row!.due_in >= 19 && row!.due_in <= 31, `it waits as long as the provider asked, a little more spread out (${row!.due_in} s)`)
  // A real failure still counts.
  onJob('broken_probe', async () => { throw new Error('the page could not be parsed') })
  const id2 = await jobs.add('broken_probe', u.id, {})
  await runJob((await jobs.claim('copy-a'))!)
  assert.equal((await q<{ attempts: number }>(`SELECT attempts FROM jobs WHERE id = $1`, [id2]))[0]!.attempts, 1)
})

test('what counts as "slow down"', () => {
  assert.ok(busyFor(Object.assign(new Error('Overloaded'), { status: 529 }))! >= 30_000)
  assert.ok(busyFor(new Error('WhatsApp 113/messages 400: (#130429) Rate limit hit')) !== undefined)
  assert.ok(busyFor(new Error('Telegram sendMessage: Too Many Requests: retry after 7'))! < 11_000)
  assert.ok(busyFor(Object.assign(new Error('Rate limit exceeded: too many concurrent sandboxes'), { status: 429 })) !== undefined)
  assert.ok(busyFor(new Error('400 {"type":"error","error":{"type":"rate_limit_error","message":"..."}}')) !== undefined)
  // Not every 429 or "concurrent" is a provider asking us to wait.
  assert.equal(busyFor(new Error('The order total was ₹429, more than the limit you set')), undefined)
  assert.equal(busyFor(new Error('could not serialize access due to concurrent update')), undefined)
  assert.equal(busyFor(new Error('Cannot read properties of undefined')), undefined)
  assert.equal(busyFor(Object.assign(new Error('bad request'), { status: 400 })), undefined)
})

test('a message refused for being sent too fast is sent again after a pause; other refusals are not retried', async () => {
  const was = [...pacing.waitsMs]
  pacing.waitsMs.splice(0, 3, 5, 5, 5)
  try {
    const ch = new FakeChannel('whatsapp')
    let refusals = 2
    const send = ch.send.bind(ch)
    ch.send = async (t, m) => {
      if (refusals-- > 0) throw new Error('WhatsApp 1/messages 400: (#131056) (Business Account, Consumer Account) pair rate limit hit')
      return send(t, m)
    }
    await deliver(ch, '+15550001', { kind: 'text', text: 'hello' })
    assert.equal(ch.sent.length, 1, 'delivered on the third try')
    // Past three retries it gives up and says why.
    ch.send = async () => { throw new Error('WhatsApp 1/messages 429: Too Many Requests') }
    await assert.rejects(deliver(ch, '+15550001', { kind: 'text', text: 'x' }), /Too Many Requests/)
    // A different error is not retried.
    let tries = 0
    ch.send = async () => { tries++; throw new Error('WhatsApp 1/messages 400: Recipient phone number not in allowed list') }
    await assert.rejects(deliver(ch, '+15550001', { kind: 'text', text: 'x' }), /allowed list/)
    assert.equal(tries, 1)
  } finally {
    pacing.waitsMs.splice(0, 3, ...was)
  }
})

test('tasks take at most their share of a copy\'s workers; replies are still claimed when the task slots are full', opts, async () => {
  const a = await person(20)
  const b = await person(21)
  await jobs.add('task_run', a.id, { taskId: 't1' })
  await events.add(b.id, 'message', { text: 'hi' })
  await q(`UPDATE jobs SET run_at = now() - interval '1 minute' WHERE kind = 'task_run'`)
  // With task slots full, the older task is passed over and the reply is taken.
  assert.equal((await jobs.claim('copy-a', undefined, { tasks: false }))?.kind, 'agent_turn')
  assert.equal(await jobs.claim('copy-a', undefined, { tasks: false }), undefined, 'and a task is not taken')
  assert.equal((await jobs.claim('copy-a'))?.kind, 'task_run', 'with a slot free it is')
})

test('a task is never put back for a "slow down": it has one try, because it may already have paid', async () => {
  const { pauseFor } = await import('../src/worker.ts')
  const overloaded = Object.assign(new Error('Overloaded'), { status: 529 })
  assert.equal(pauseFor({ kind: 'task_run' }, overloaded), undefined)
  assert.ok(pauseFor({ kind: 'agent_turn' }, overloaded)! > 0)
})

test('after half an hour of waiting out a provider, tries count again, so a job cannot loop for ever', opts, async () => {
  const u = await person(31)
  const id = await jobs.add('agent_turn', u.id, {})
  await q(`UPDATE jobs SET attempts = 2, created_at = now() - interval '31 minutes' WHERE id = $1`, [id])
  await jobs.later(id, 'busy', 1000)
  assert.equal((await q<{ attempts: number }>(`SELECT attempts FROM jobs WHERE id = $1`, [id]))[0]!.attempts, 2, 'counted')
  await q(`UPDATE jobs SET created_at = now() WHERE id = $1`, [id])
  await jobs.later(id, 'busy', 1000)
  assert.equal((await q<{ attempts: number }>(`SELECT attempts FROM jobs WHERE id = $1`, [id]))[0]!.attempts, 1, 'not counted while recent')
})
