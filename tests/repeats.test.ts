// An inbound job may run a second time: the copy running it can stop part way, after some of what it does is done.
// What was done must not be done again: a 👍 resumes its task once, a group message is kept and wakes the group
// once, and a code that links a chat says so once. Each case runs the event once, takes away what a copy that
// stopped part way would not have reached, and runs it again as the job's second try.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, questions, tasks, users } from '../src/db/repo.ts'
import { handleInbound, liveDeps, type InboundDeps } from '../src/gateway/inbound.ts'
import { applyAnswer } from '../src/agent/answers.ts'
import { createLink } from '../src/agent/links.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import type { Inbound } from '../src/gateway/types.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let ch: Record<string, FakeChannel>
beforeEach(async () => {
  ch = { whatsapp: new FakeChannel('whatsapp'), telegram: new FakeChannel('telegram'), imessage: new FakeChannel('imessage') }
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})
const deps = (retry: boolean): InboundDeps => ({ ...liveDeps, channel: (k) => ch[k], glance: undefined, job: { retry } })
const at = new Date()
const kinds = async (userId: string) => (await events.pending(userId)).map((e) => e.kind)
const count = async (sql: string, p: unknown[] = []) => (await q(sql, p)).length

test("a 👍 that answered a question resumes its task once, and tells the agent once, when its job runs again", opts, async () => {
  const u = await users.create('+12025550301', { status: 'active', agentEmail: 'rep1@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', '+12025550301')
  const task = await tasks.create(u.id, 'Order wafers', 'm0', 'whatsapp')
  await tasks.update(task.id, { status: 'waiting_on_user', waitingFor: 'approval' })
  await questions.add({ userId: u.id, taskId: task.id, messageId: 'wamid.ASK', threadKey: '+12025550301', text: 'Wafers, ₹40', kind: 'purchase' })
  const yes: Inbound = { id: 'wamid.YES', channel: 'whatsapp', from: '+12025550301', threadId: '+12025550301', at, kind: 'reaction', emoji: '👍', target: 'wamid.ASK' }
  assert.equal((await handleInbound(yes, deps(false))).action, 'answered')
  // The copy stopped after the answer was applied, before the agent was told.
  await q(`DELETE FROM events WHERE user_id = $1`, [u.id])
  assert.equal((await handleInbound(yes, deps(true))).action, 'answered', 'still an answer, not a stray 👍')
  assert.equal(await count(`SELECT 1 FROM jobs WHERE kind = 'task_run'`), 1, 'the task is resumed once')
  assert.deepEqual(await kinds(u.id), ['answer'], 'the agent hears of the answer once, as an answer')
})

test('the same question answered twice at once resumes its task once', opts, async () => {
  const u = await users.create('+12025550302', { status: 'active', agentEmail: 'rep2@mail.impulse.you' })
  const task = await tasks.create(u.id, 'Book a table', 'm0', 'whatsapp')
  await tasks.update(task.id, { status: 'waiting_on_user', waitingFor: 'approval' })
  const qid = await questions.add({ userId: u.id, taskId: task.id, messageId: 'wamid.ASK2', threadKey: '+12025550302', text: 'Table at 8?', kind: 'confirm' })
  const both = await Promise.all([applyAnswer(qid, true), applyAnswer(qid, true)])
  assert.deepEqual(both.map((r) => r.resumed).sort(), [false, true])
  assert.equal(await count(`SELECT 1 FROM jobs WHERE kind = 'task_run'`), 1)
})

test('a group message is kept once and wakes the group once when its job runs again', opts, async () => {
  const said: Inbound = { id: 'lq_G1', channel: 'imessage', from: '+12025550303', threadId: 'chat_g1', groupId: 'chat_g1', at, kind: 'text', text: 'dinner friday?' }
  await handleInbound(said, deps(false))
  // Its group turn ran and finished before the copy stopped, so the job was not marked done.
  await q(`UPDATE jobs SET done_at = now() WHERE kind = 'group_turn'`)
  await handleInbound(said, deps(true))
  assert.equal(await count(`SELECT 1 FROM messages WHERE provider_id = 'lq_G1'`), 1, 'kept once')
  assert.equal(await count(`SELECT 1 FROM jobs WHERE kind = 'group_turn'`), 1, 'the group is woken once')
})

test('a code that linked a chat says so once, and is not passed on as a message, when its job runs again', opts, async () => {
  const u = await users.create('+12025550304', { status: 'active', agentEmail: 'rep4@mail.impulse.you' })
  const { token } = await createLink(u.id, 'connect_telegram')
  const start: Inbound = { id: 'tg-1', channel: 'telegram', from: '9187580001', threadId: '9187580001', at, kind: 'text', text: `/start ${token}` }
  assert.equal((await handleInbound(start, deps(false))).action, 'linked')
  assert.equal((await handleInbound(start, deps(true))).action, 'linked')
  assert.deepEqual(ch.telegram!.transcript('9187580001'), ["You're connected. Text me here any time."], 'said once')
  assert.deepEqual(await kinds(u.id), ['connection'], 'the agent hears of the connection once, and of no message')
  assert.equal(await count(`SELECT 1 FROM messages`), 0)
})
