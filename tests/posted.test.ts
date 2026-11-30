// Keeping the person posted without flooding the chat (the owner's ask, after Instinct): a reaction at once on
// a voice note or a file, 👍 when work starts, and at most two short progress lines on a long task.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, messages, tasks, users } from '../src/db/repo.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { mainTools } from '../src/agent/tools.ts'
import { postProgress, type Posted } from '../src/agent/task.ts'
import { ON_ITS_OWN } from '../src/agent/policy.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const PHONE = '+919800000611'
const deps = { channel: (k: string) => (k === 'whatsapp' ? wa : undefined) }
before(() => {
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  process.env.IMPULSE_TYPING_DELAY = '0'
  process.env.IMPULSE_LIMITS = '0'
})
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  wa.sent.length = 0
})
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})
async function person() {
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'po1@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  return (await users.byId(u.id))!
}
const reactions = () => wa.sent.filter((s) => s.message.kind === 'reaction').map((s) => (s.message as { emoji: string; target: string }))
const settle = () => new Promise((r) => setTimeout(r, 200))

test('a voice note gets 🎧 and a photo 👀 at once; a plain message gets no reaction', opts, async () => {
  await person()
  const base = { channel: 'whatsapp', from: PHONE, threadId: PHONE, at: new Date() }
  await handleInbound({ ...base, id: 'wamid.v1', kind: 'voice_note', audio: { url: 'http://127.0.0.1:9/none', mime: 'audio/ogg' } } as never, deps)
  await handleInbound({ ...base, id: 'wamid.t1', kind: 'text', text: 'What is the weather?' } as never, deps)
  await settle()
  assert.deepEqual(reactions(), [{ kind: 'reaction', emoji: '🎧', target: 'wamid.v1' }])
  // The reaction is noted on the message once it has landed, so nothing later replaces it or doubts it.
  const rows = await q<{ provider_id: string; ack: string | null }>(`SELECT provider_id, meta->>'ack' AS ack FROM messages WHERE direction = 'in' ORDER BY created_at`)
  assert.deepEqual(rows.map((r) => [r.provider_id, r.ack]), [['wamid.v1', '🎧'], ['wamid.t1', null]])
})

test('starting a task puts 👍 on the message that asked for it', opts, async () => {
  const u = await person()
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'wamid.ask', replyTo: null, kind: 'text', body: 'Order Maggi on Zepto', meta: {}, taskId: null })
  const start = mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' }).find((t) => t.name === 'start_task')!
  assert.match(String(await start.run({ title: 'Order Maggi on Zepto', instructions: 'Add Maggi to the Zepto cart.', fast: true })), /started\. 👍 is on their message\.$/)
  assert.deepEqual(reactions().map((r) => [r.emoji, r.target]), [['👍', 'wamid.ask']])
})

test('one reaction per message in a turn: the tool\'s 👍 and the agent\'s own react do not both go out', opts, async () => {
  const u = await person()
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'wamid.ask', replyTo: null, kind: 'text', body: 'Order Maggi on Zepto', meta: {}, taskId: null })
  const tools = mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' })
  await tools.find((t) => t.name === 'start_task')!.run({ title: 'Order Maggi on Zepto', instructions: 'Add Maggi to the Zepto cart.', fast: true })
  await tools.find((t) => t.name === 'react')!.run({ message_id: 'wamid.ask', emoji: '👍' })
  assert.deepEqual(reactions().map((r) => [r.emoji, r.target]), [['👍', 'wamid.ask']])
  // A reaction that did not land does not count: the next one is still sent.
  const real = wa.send.bind(wa)
  let fail = true
  wa.send = (async (...a: Parameters<typeof real>) => { if (fail) { fail = false; throw new Error('reaction refused') } return real(...a) }) as typeof wa.send
  try {
    const again = mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' })
    await again.find((t) => t.name === 'react')!.run({ message_id: 'wamid.ask', emoji: '👍' }).catch(() => {})
    await again.find((t) => t.name === 'react')!.run({ message_id: 'wamid.ask', emoji: '👍' })
  } finally {
    wa.send = real
  }
  assert.equal(reactions().length, 2, 'the second try went out')
})

test('where no 👍 can go, the agent is told to say it is on it; a voice note keeps its 🎧', opts, async () => {
  const u = await person()
  // Asked on a call: there is no chat message to react to.
  const onCall = mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'call' }).find((t) => t.name === 'start_task')!
  assert.match(String(await onCall.run({ title: 'Find hotels', instructions: 'Find hotels in Udaipur.', fast: true })), /No reaction could be put on their message, so tell them in one line/)
  // A voice note already has its 🎧: a chat shows one reaction per message, so no 👍 replaces it.
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'wamid.vn', replyTo: null, kind: 'voice_note', body: '[voice note] find me a hotel', meta: { ack: '🎧' }, taskId: null })
  const byVoice = mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' }).find((t) => t.name === 'start_task')!
  assert.match(String(await byVoice.run({ title: 'Find hotels', instructions: 'Find hotels in Udaipur.', fast: true })), /already carries your reaction/)
  // Work that first needs an answer from them gets a question, not a 👍.
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'wamid.pz', replyTo: null, kind: 'text', body: 'order me a pizza', meta: {}, taskId: null })
  await byVoice.run({ title: 'Order a pizza', instructions: 'Order a margherita.', needs_from_person: 'delivery address' })
  assert.deepEqual(reactions(), [])
})

test('a long task posts at most two short progress lines, only with news, never on top of another message', opts, async () => {
  const u = await person()
  // They asked for it a moment ago (so WhatsApp's 24 hours are open).
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'wamid.ask', replyTo: null, kind: 'text', body: 'Fill my Zepto cart', meta: {}, taskId: null })
  const T0 = Date.now()
  const t = await tasks.create(u.id, 'Fill the Zepto cart', 'wamid.ask', 'whatsapp', 'Add Maggi.', false)
  const p: Posted = { startedAt: T0, count: 0, lastAt: -1e9, lastNote: '' }
  let asked = 0
  const phrase = (async () => (asked++, { line: 'Logged in to Zepto, adding your items now.' })) as never
  const at = (s: number) => T0 + s * 1000
  // Too early, then nothing new to say.
  assert.equal(await postProgress(t, u, p, at(60), phrase), false, 'not before 90 seconds')
  assert.equal(await postProgress(t, u, p, at(100), phrase), false, 'no progress note yet')
  await tasks.note(t.id, 'Logged in to Zepto')
  // Impulse just said something: wait.
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'out', providerId: 'o1', replyTo: null, kind: 'text', body: 'Sure.', meta: {}, taskId: null })
  await q(`UPDATE messages SET created_at = $1 WHERE provider_id = 'o1'`, [new Date(at(100) - 30_000)])
  assert.equal(await postProgress(t, u, p, at(100), phrase), false, 'within a minute of another message')
  assert.equal(await postProgress(t, u, p, at(140), phrase), true)
  assert.deepEqual(wa.transcript(PHONE).at(-1), 'Logged in to Zepto, adding your items now.')
  // Another of their tasks with news of its own waits its turn: the spacing is per person, not per task.
  const other = await tasks.create(u.id, 'Find a cab', 'wamid.ask', 'whatsapp', 'Find a cab.', false)
  await tasks.note(other.id, 'Opened the cab site')
  await q(`UPDATE messages SET created_at = $1 WHERE meta->>'notice' = 'progress'`, [new Date(at(140))])
  assert.equal(await postProgress(other, u, { startedAt: T0, count: 0, lastAt: -1e9, lastNote: '' }, at(230), phrase), false, 'within 150 seconds of a line from their other task')
  assert.equal(await postProgress(t, u, p, at(200), phrase), false, 'not again within 150 seconds')
  assert.equal(await postProgress(t, u, p, at(300), phrase), false, 'nothing new since the last line')
  await tasks.note(t.id, 'Added Maggi; adding the coconut')
  assert.equal(await postProgress(t, u, p, at(300), phrase), true)
  await tasks.note(t.id, 'Checking the bill')
  assert.equal(await postProgress(t, u, p, at(600), phrase), false, 'never more than two')
  assert.equal(asked, 2)
  // Work Impulse started by itself says nothing.
  const own = await tasks.create(u.id, 'Check in', null, 'whatsapp', `Check in. ${ON_ITS_OWN}`, false)
  await tasks.note(own.id, 'Opened the airline site')
  assert.equal(await postProgress(own, u, { startedAt: T0, count: 0, lastAt: -1e9, lastNote: '' }, at(600), phrase), false)
})
