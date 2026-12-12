// Threads in the person's own chat with Impulse, in the Impulse app (issue #374). Replying to a message starts a
// thread on it, a reply in a thread stays in it, Impulse answers where the person wrote, and a thread with a few
// messages is named through the batch and listed as a conversation.
import './helpers/memory-r2.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { api, group, hasDb, opts, person, q, row, start, stop, uuid, wipe } from './helpers/chat.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { sendToUser } from '../src/agent/outbox.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { batchPass } from '../src/agent/batch.ts'
import { eraseAccount } from '../src/web/account.ts'
import { sent } from '../src/db/changes.ts'
import { identities } from '../src/db/repo.ts'
import { TOPIC_NAMED, nameOf } from '../src/chat/topics.ts'
import { topicLabel } from '../shared/chat.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { runQueued } from './helpers/jobs.ts'
import { exportOf } from './helpers/export.ts'
import type { ChatItem } from '../shared/chat.ts'

let app: FakeChannel
let wa: FakeChannel
before(async () => {
  process.env.IMPULSE_LIMITS = '0'
  await start()
})
beforeEach(async () => {
  app = new FakeChannel('app')
  wa = new FakeChannel('whatsapp')
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'app' ? app : undefined) })
  uninstall()
  if (hasDb) await wipe()
})
after(async () => {
  uninstall()
  await stop()
})

type Who = Awaited<ReturnType<typeof person>>
const say = (p: Who, text: string, more: Record<string, unknown> = {}) => api('/api/chat/send', p.cookie, { id: uuid(), text, ...more })
const chat = async (p: Who, query = '') => (await api(`/api/chat${query}`, p.cookie)).data as { items: ChatItem[] }
const idOf = async (p: Who, text: string) => (await chat(p)).items.find((i) => i.text === text)!.id
const topicOf = async (id: string) => (await q<{ topic_id: string | null }>(`SELECT topic_id FROM messages WHERE id = $1`, [id]))[0]?.topic_id ?? null

test('the run line under a thread names it, or counts its messages, and says nothing for one alone', () => {
  assert.equal(topicLabel({ id: 't', count: 1 }), undefined, 'a thread whose first reply was never stored is no thread')
  assert.equal(topicLabel({ id: 't', count: 2 }), '2 messages')
  assert.equal(topicLabel({ id: 't', count: 7, name: 'Dinner on Friday' }), 'Dinner on Friday')
})

test('replying to a message starts a thread on it, and a reply in the thread stays in it', opts, async () => {
  const p = await person()
  await say(p, 'Find me a table for Friday')
  const root = await idOf(p, 'Find me a table for Friday')
  const first = await say(p, 'Somewhere near the office', { startTopic: root })
  assert.equal(first.status, 200)
  const topic = first.data.topic as string
  assert.ok(topic, 'the answer names the thread, so the screen can open it')
  assert.equal(await topicOf(root), topic, 'the message replied to is the start of the thread')
  const again = await say(p, 'For two people', { topic })
  assert.equal(again.data.topic, topic)
  await say(p, 'Something else entirely')

  const main = (await chat(p)).items
  assert.deepEqual(main.map((i) => i.text), ['Find me a table for Friday', 'Somewhere near the office', 'For two people', 'Something else entirely'], 'the main chat still shows every message in order')
  assert.deepEqual(main.map((i) => i.topic?.count ?? 0), [3, 3, 3, 0])
  const inside = (await chat(p, `?topic=${topic}`)).items
  assert.deepEqual(inside.map((i) => i.text), ['Find me a table for Friday', 'Somewhere near the office', 'For two people'], 'the thread shows only its own')
})

test('replying to a message inside a thread joins that thread, and two replies at once make one thread', opts, async () => {
  const p = await person()
  await say(p, 'Plan the weekend')
  const root = await idOf(p, 'Plan the weekend')
  const [a, b] = await Promise.all([say(p, 'Saturday first', { startTopic: root }), say(p, 'Then Sunday', { startTopic: root })])
  assert.deepEqual([a.status, b.status], [200, 200], a.text + b.text)
  // A reply sent while another is handled waits for it, after its answer: both are stored a moment later.
  for (let i = 0; i < 100 && (await q(`SELECT 1 FROM messages WHERE topic_id IS NOT NULL`)).length < 3; i++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(a.data.topic, b.data.topic)
  assert.equal((await q(`SELECT 1 FROM topics`)).length, 1)
  const inner = await idOf(p, 'Saturday first')
  const c = await say(p, 'Maybe a hike', { startTopic: inner })
  assert.equal(c.data.topic, a.data.topic)
})

test('a retry of a reply is stored once, in the same thread', opts, async () => {
  const p = await person()
  await say(p, 'Book a cab')
  const root = await idOf(p, 'Book a cab')
  const id = uuid()
  const one = await api('/api/chat/send', p.cookie, { id, text: 'At six', startTopic: root })
  const two = await api('/api/chat/send', p.cookie, { id, text: 'At six', startTopic: root })
  assert.equal(one.data.topic, two.data.topic)
  assert.equal((await q(`SELECT 1 FROM messages WHERE body = 'At six'`)).length, 1)
})

test('only a message of the person own chat can start a thread, and only their own thread can be written in', opts, async () => {
  const p = await person()
  const other = await person('Lee Park')
  await say(other, 'Their message')
  const theirs = await idOf(other, 'Their message')
  assert.equal((await say(p, 'Hi', { startTopic: theirs })).status, 404)
  assert.equal((await say(p, 'Hi', { startTopic: uuid() })).status, 404)
  const g = await group('Weekend', p, other)
  await api('/api/chat/send', p.cookie, { id: uuid(), text: 'In the group', thread: g.id })
  const [inGroup] = await q<{ id: string }>(`SELECT id FROM messages WHERE body = 'In the group'`)
  assert.equal((await say(p, 'Hi', { startTopic: inGroup!.id })).status, 404)
  assert.equal((await api('/api/chat/send', p.cookie, { id: uuid(), text: 'Hi', thread: g.id, startTopic: inGroup!.id })).status, 400, 'a group chat has no threads')
  await say(other, 'Their thread starts')
  const t = (await say(other, 'and goes on', { startTopic: await idOf(other, 'Their thread starts') })).data.topic
  assert.equal((await say(p, 'Hi', { topic: t })).status, 404)
  assert.equal((await api(`/api/chat?topic=${t}`, p.cookie)).status, 404)
  const mail = await row({ userId: p.u.id, channel: 'email', kind: 'email', body: 'A mail' })
  assert.equal((await say(p, 'Hi', { startTopic: mail })).status, 404, 'a mail is never the start of a thread')
})

test('Impulse answers in the thread the person wrote in, and work started there reports back in it', opts, async () => {
  const p = await person()
  await say(p, 'Find flights to Rome')
  const root = await idOf(p, 'Find flights to Rome')
  const topic = (await say(p, 'In May', { startTopic: root })).data.topic as string
  await sent()
  const m = new ScriptedModel([{ calls: [{ name: 'send_message', input: { text: 'Looking at May now.' } }, { name: 'end_turn' }] }]).install()
  await agentTurn(p.u.id)
  const [answer] = await q<{ topic_id: string | null; channel: string }>(`SELECT topic_id, channel FROM messages WHERE body = 'Looking at May now.'`)
  assert.deepEqual(answer, { topic_id: topic, channel: 'app' })
  const context = JSON.stringify(m.requests[0]?.messages ?? [])
  assert.match(context, /This thread/, 'the model is given the thread whole')

  const [task] = await q<{ id: string }>(`INSERT INTO tasks (id, user_id, title, status, started_by, channel, instructions) SELECT gen_random_uuid()::text, $1, 'Flights', 'running', provider_id, 'app', 'x' FROM messages WHERE id = $2 RETURNING id`, [p.u.id, root])
  await sendToUser(p.u, { kind: 'text', text: 'Found three flights.' }, { origin: 'task', taskId: task!.id, channel: 'app' })
  assert.equal((await q<{ topic_id: string | null }>(`SELECT topic_id FROM messages WHERE body = 'Found three flights.'`))[0]?.topic_id, topic)
})

test('a message on WhatsApp is never in a thread, even when the answer was meant for one', opts, async () => {
  const p = await person()
  await say(p, 'Remind me later')
  const topic = (await say(p, 'At five', { startTopic: await idOf(p, 'Remind me later') })).data.topic as string
  await identities.upsert(p.u.id, 'whatsapp', '+12025550199')
  // They wrote on WhatsApp just now, so its window is open and the answer can go there.
  await row({ userId: p.u.id, channel: 'whatsapp', direction: 'in', body: 'Also on WhatsApp', providerId: 'wamid.1' })
  await sendToUser(p.u, { kind: 'text', text: 'Sent on WhatsApp.' }, { origin: 'reply', channel: 'whatsapp', pinned: true, topic })
  assert.deepEqual(await q(`SELECT channel, topic_id FROM messages WHERE body = 'Sent on WhatsApp.'`), [{ channel: 'whatsapp', topic_id: null }])
})

test('a thread is named once, through the batch, when it has four messages, and named ones are listed', opts, async () => {
  const p = await person()
  const m = new ScriptedModel().install()
  await say(p, 'Dinner on Friday?')
  const topic = (await say(p, 'Somewhere Italian', { startTopic: await idOf(p, 'Dinner on Friday?') })).data.topic as string
  await say(p, 'For four', { topic })
  assert.equal((await q(`SELECT 1 FROM batch_calls`)).length, 0, 'three messages are not enough')
  await say(p, 'At eight', { topic })
  await say(p, 'Near the river', { topic })
  const calls = await q<{ purpose: string; then_kind: string }>(`SELECT purpose, then_kind FROM batch_calls`)
  assert.deepEqual(calls, [{ purpose: 'topic_name', then_kind: TOPIC_NAMED }], 'asked once')
  assert.deepEqual((await api('/api/topics', p.cookie)).data.topics, [], 'not listed before it has a name')

  const before = await api('/api/chat', p.cookie)
  await batchPass()
  m.batches.end(undefined, [{ name: 'Friday dinner' }])
  await batchPass()
  assert.equal(await runQueued(TOPIC_NAMED), 1)
  await sent()
  const listed = (await api('/api/topics', p.cookie)).data.topics as Array<{ id: string; name: string; count: number }>
  assert.deepEqual(listed.map((t) => [t.id, t.name, t.count]), [[topic, 'Friday dinner', 5]])
  const after = await api('/api/chat', p.cookie, undefined, { 'if-none-match': before.etag! })
  assert.equal(after.status, 200, 'the name changes the chat, so an open screen shows it')
  assert.equal((after.data.items as ChatItem[])[0]!.topic?.name, 'Friday dinner')
})

test('a name is short and plain, and one holding a number that must stay private is never kept', () => {
  assert.equal(nameOf('  "Friday dinner: Italian place."  '), 'Friday dinner Italian place')
  assert.equal(nameOf('one two three four five six seven eight'), 'one two three four five six')
  assert.equal(nameOf('Card 4111 1111 1111 1111'), undefined)
  assert.equal(nameOf(''), undefined)
})

test('the export marks what was said in a thread, and deleting the account deletes its threads', opts, async () => {
  const p = await person()
  await say(p, 'Gift ideas for Mum')
  const topic = (await say(p, 'Something for the garden', { startTopic: await idOf(p, 'Gift ideas for Mum') })).data.topic as string
  await q(`UPDATE topics SET name = 'Gift for Mum' WHERE id = $1`, [topic])
  const conv = (await exportOf(p.u.id)).text('to-read/conversation.md')
  assert.match(conv, /In the conversation Gift for Mum/)
  await eraseAccount(p.u.id)
  assert.equal((await q(`SELECT 1 FROM topics WHERE user_id = $1`, [p.u.id])).length, 0)
})
