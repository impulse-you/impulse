// Following through: what Impulse is waiting on a person for is remembered, reminded once, and let go after
// two days, as a good assistant would. (Seen in Instinct: a note two days after the person went quiet,
// "I'll let the wafer order go for now. If you want it back, just send the delivery address".)
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, loops, messages, tasks, users } from '../src/db/repo.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import type { Inbound } from '../src/gateway/types.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { mainTools } from '../src/agent/tools.ts'
import { describeEvent } from '../src/agent/context.ts'
import { originOf } from '../src/agent/turn.ts'
import { sendToUser } from '../src/agent/outbox.ts'
import { INITIATIVE_RULE, LET_GO_AFTER_MS, NUDGE_AFTER_MS, letGo, sendNudges } from '../src/worker.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const tg = new FakeChannel('telegram')
const PHONE = '+919800000301'
let n = 0
const inbound = (body: string): Inbound => ({ id: `f${++n}`, channel: 'whatsapp', from: PHONE, threadId: PHONE, at: new Date(), kind: 'text', text: body } as Inbound)
const deps = { channel: (k: string) => (k === 'whatsapp' ? wa : k === 'telegram' ? tg : undefined) }

before(() => {
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'telegram' ? tg : undefined) })
  process.env.IMPULSE_TYPING_DELAY = '0'
  process.env.IMPULSE_LIMITS = '0'
})
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  wa.sent.length = 0
  tg.sent.length = 0
})
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function person() {
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'fu1@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'wamid.ask', replyTo: null, kind: 'text', body: 'Can you order a Balaji Masala wafer from Blinkit for me?', meta: {}, taskId: null })
  await users.touch(u.id, 'user')
  return (await users.byId(u.id))!
}
const ask = { about: 'the Balaji wafers order on Blinkit', need: 'the delivery address and how they want to pay' }
const sendTool = (u: Awaited<ReturnType<typeof person>>, origin: 'reply' | 'nudge' | 'task' = 'reply') => mainTools(u, { ended: false, sent: 0, origin }).find((t) => t.name === 'send_message')!
const nudges = async (userId: string) => (await events.pending(userId)).filter((e) => e.kind === 'nudge' || e.kind === 'let_go')
/** A weekday noon in India, so "daytime" does not depend on when the tests run. */
const noon = (daysFromNow: number) => {
  const d = new Date(Date.now() + daysFromNow * 86400_000)
  d.setUTCHours(6, 30, 0, 0)
  return d
}

test('a message that asks for something Impulse needs is remembered as waiting, and a reply from the person settles it', opts, async () => {
  const u = await person()
  await sendTool(u).run({ text: 'Sure. Where should it go, and how would you like to pay?', waiting_on: ask })
  const [l] = await loops.waiting(u.id)
  assert.deepEqual([l!.about, l!.need, l!.replyTo, l!.channel], [ask.about, ask.need, 'wamid.ask', 'whatsapp'], 'what it is about, what is needed, and the message it started from')
  // Asking again about the same thing replaces the entry: one reminder later, not two.
  await sendTool(u).run({ text: 'Also, which pack?', waiting_on: { about: 'The Balaji wafers order on Blinkit', need: 'the address, the payment and which pack' } })
  assert.deepEqual((await loops.waiting(u.id)).map((x) => x.need), ['the address, the payment and which pack'])
  // An ordinary message, a task's own question and a reminder record nothing.
  await sendTool(u).run({ text: 'Here is the weather.' })
  await sendTool(u).run({ text: 'The task needs a code.', task_id: 'task-1', waiting_on: { about: 'x', need: 'y' } })
  await sendTool(u, 'nudge').run({ text: 'Whenever you are ready.', waiting_on: { about: 'z', need: 'w' } })
  await sendTool(u, 'task').run({ text: 'The shop asks which size.', waiting_on: { about: 'v', need: 'u' } })
  assert.equal((await loops.waiting(u.id)).length, 1)
  // They write: it is settled. If Impulse still needs something, it says so again in its reply.
  await handleInbound(inbound('12 MG Road, pay on delivery'), deps)
  assert.deepEqual(await loops.waiting(u.id), [])
  assert.equal((await q<{ outcome: string }>(`SELECT outcome FROM open_loops WHERE closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT 1`))[0]!.outcome, 'answered')
})

test('half an hour of silence brings one reminder, however many copies are looking; a reply in time brings none', opts, async () => {
  const u = await person()
  await sendTool(u).run({ text: 'Where should it go?', waiting_on: ask })
  await Promise.all([sendNudges(), sendNudges()])
  assert.deepEqual(await nudges(u.id), [], 'not yet: they have had no time to answer')
  await q(`UPDATE open_loops SET opened_at = now() - $1::interval`, [`${Math.round(NUDGE_AFTER_MS / 1000) + 30} seconds`])
  await Promise.all([sendNudges(), sendNudges(), sendNudges()])
  const [ev, ...rest] = await nudges(u.id)
  assert.deepEqual(rest, [], 'one reminder')
  assert.equal(ev!.kind, 'nudge')
  const told = describeEvent(ev!, 'Asia/Kolkata')
  assert.match(told, /you asked the person for: the delivery address and how they want to pay \(about: the Balaji wafers order on Blinkit\)/)
  assert.match(told, /Send ONE short reminder/)
  assert.match(told, /reply_to wamid\.ask/)
  assert.equal(originOf([ev!]).origin, 'nudge')
  await sendNudges()
  assert.equal((await nudges(u.id)).length, 1, 'never a second reminder')
  // Someone who answers within the half hour is not reminded.
  await wipe()
  const v = await person()
  await sendTool(v).run({ text: 'Where should it go?', waiting_on: ask })
  await handleInbound(inbound('12 MG Road'), deps)
  await q(`UPDATE open_loops SET opened_at = now() - interval '2 hours'`)
  await sendNudges()
  assert.deepEqual(await nudges(v.id), [])
})

test('two days of silence: it is let go with one note on how to pick it up, in their daytime, and not chased again', opts, async () => {
  const u = await person()
  await sendTool(u).run({ text: 'Where should it go?', waiting_on: ask })
  const opened = noon(-3)
  await q(`UPDATE open_loops SET opened_at = $1, nudged_at = $1`, [opened])
  // A day and a half in: still waiting.
  assert.equal(await letGo(new Date(opened.getTime() + LET_GO_AFTER_MS - 3600_000)), 0)
  // Two days in, but it is the middle of their night: it waits for morning.
  const night = new Date(opened.getTime() + LET_GO_AFTER_MS + 13 * 3600_000) // 01:00 in India
  assert.equal(await letGo(night), 0)
  // Their next noon.
  const day = new Date(opened.getTime() + LET_GO_AFTER_MS + 24 * 3600_000)
  assert.deepEqual(await Promise.all([letGo(day), letGo(day)]).then((r) => r[0]! + r[1]!), 1, 'once, with two copies looking')
  const [ev] = await nudges(u.id)
  assert.equal(ev!.kind, 'let_go')
  const told = describeEvent(ev!, 'Asia/Kolkata')
  assert.match(told, /you will let it go for now and exactly what they can send to pick it back up/)
  assert.match(told, /Do not ask again/)
  assert.equal(originOf([ev!]).origin, 'nudge', 'it goes out as a follow-up, not as an unprompted check-in')
  assert.deepEqual(await loops.waiting(u.id), [], 'nothing is waited on any more')
  assert.equal(await letGo(new Date(day.getTime() + 86400_000)), 0)
})

test('a task that waited two days for its person is closed and let go the same way; one they have written about since is left alone', opts, async () => {
  const u = await person()
  const t = await tasks.create(u.id, 'Order Maggi on Zepto', 'wamid.ask', 'whatsapp', 'Order it')
  const since = noon(-3)
  await q(`UPDATE tasks SET status = 'waiting_on_user', waiting_for = 'the code Zepto texted', updated_at = $2 WHERE id = $1`, [t.id, since])
  await q(`UPDATE users SET last_user_msg_at = $2 WHERE id = $1`, [u.id, new Date(since.getTime() - 60_000)])
  const day = new Date(since.getTime() + LET_GO_AFTER_MS + 24 * 3600_000)
  assert.equal(await letGo(day), 1)
  assert.equal((await tasks.byId(t.id))!.status, 'cancelled')
  const [ev] = await nudges(u.id)
  assert.match(describeEvent(ev!, 'Asia/Kolkata'), /asked the person for: the code Zepto texted \(about: Order Maggi on Zepto\).*task .* has been closed/s)
  // A second task: they wrote something after it started waiting, so it is theirs to steer, not ours to drop.
  const t2 = await tasks.create(u.id, 'Book a table', null, 'whatsapp', 'Book it')
  await q(`UPDATE tasks SET status = 'waiting_on_user', waiting_for = 'a time', updated_at = $2 WHERE id = $1`, [t2.id, since])
  await q(`UPDATE users SET last_user_msg_at = $2 WHERE id = $1`, [u.id, new Date(since.getTime() + 3600_000)])
  assert.equal(await letGo(day), 0)
  assert.equal((await tasks.byId(t2.id))!.status, 'waiting_on_user')
})

test('past WhatsApp\'s day-long window a follow-up goes by another way they use; a reply is never moved; with no other way it is held', opts, async () => {
  const u = await person()
  await q(`UPDATE messages SET created_at = now() - interval '30 hours' WHERE user_id = $1`, [u.id])
  // They texted on Telegram an hour ago, which does not reopen WhatsApp's window.
  await identities.upsert(u.id, 'telegram', 'tg-301')
  await messages.add({ userId: u.id, groupId: null, channel: 'telegram', direction: 'in', providerId: 'tg-1', replyTo: null, kind: 'text', body: 'hi', meta: {}, taskId: null })
  await q(`UPDATE messages SET created_at = now() - interval '26 hours' WHERE provider_id = 'tg-1'`)
  await q(`UPDATE users SET last_user_msg_at = now() - interval '1 hour', home_channel = 'whatsapp' WHERE id = $1`, [u.id])
  const me = (await users.byId(u.id))!
  // The last message was on WhatsApp 30 hours ago... make WhatsApp the latest channel so it is tried first.
  await q(`UPDATE messages SET created_at = now() - interval '25 hours' WHERE provider_id = 'wamid.ask'`)
  const r = await sendToUser(me, { kind: 'text', text: "I'll let the wafers go for now." }, { origin: 'nudge' })
  assert.deepEqual([r.sent, r.channel], [true, 'telegram'])
  assert.equal(wa.sent.length, 0)
  assert.equal(tg.sent.length, 1)
  // An answer to something they just said is never sent somewhere else.
  const reply = await sendToUser(me, { kind: 'text', text: 'Here you go.' }, { origin: 'reply' })
  assert.deepEqual([reply.sent, reply.blocked?.ok === false && reply.blocked.reason], [false, 'whatsapp_window'])
  // Someone with WhatsApp only: nothing can be sent, and nothing is.
  await q(`DELETE FROM identities WHERE channel = 'telegram'`)
  const only = await sendToUser(me, { kind: 'text', text: "I'll let the wafers go for now." }, { origin: 'nudge' })
  assert.equal(only.sent, false)
  assert.equal(tg.sent.length, 1)
})

test('the rule for speaking first names what to speak up for, and no longer leans on silence', () => {
  for (const must of [/not done and has a time on it today or tomorrow/, /failed or stalled/, /one specific, useful thing to offer/, /small talk/, /asked not to be contacted/, /rather mention something twice than let a deadline pass/]) assert.match(INITIATIVE_RULE, must)
  assert.doesNotMatch(INITIATIVE_RULE, /Most of the time the answer is false/)
})

test('when the agent asks for something and files nothing, the reply itself is read and the wait is recorded', opts, async () => {
  const { noteWaiting } = await import('../src/agent/followthrough.ts')
  const u = await person()
  const out = (body: string) => messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'out', providerId: `o${++n}`, replyTo: null, kind: 'text', body, meta: {}, taskId: null })
  let asked = 0
  const judge = (async (o: { input: string }) => {
    asked++
    assert.match(o.input, /They wrote: Can you order a Balaji Masala wafer from Blinkit for me\?/)
    assert.match(o.input, /Where should it go\?/)
    return { waiting: true, about: 'the Balaji wafers order on Blinkit', need: 'the delivery address' }
  }) as unknown as Parameters<typeof noteWaiting>[2]
  // A reply that asks nothing costs no judgement at all.
  await out('Done, your reminder is set.')
  await noteWaiting(u, 'whatsapp', judge)
  assert.equal(asked, 0)
  assert.deepEqual(await loops.waiting(u.id), [])
  // A reply that asks: judged, and recorded against the message it answers.
  await out('Happy to. Where should it go?')
  await noteWaiting(u, 'whatsapp', judge)
  assert.equal(asked, 1)
  const [l] = await loops.waiting(u.id)
  assert.deepEqual([l!.about, l!.need, l!.replyTo], ['the Balaji wafers order on Blinkit', 'the delivery address', 'wamid.ask'])
  // Already recorded (by the agent itself, or a moment ago): not judged again.
  await noteWaiting(u, 'whatsapp', judge)
  assert.equal(asked, 1)
  // A question that is only conversation leaves nothing waiting.
  await loops.answered(u.id)
  await noteWaiting(u, 'whatsapp', (async () => ({ waiting: false, about: '', need: '' })) as unknown as Parameters<typeof noteWaiting>[2])
  assert.deepEqual(await loops.waiting(u.id), [])
  // While a task is itself waiting on them, that is what gets followed up.
  const t = await tasks.create(u.id, 'Order tea', null, 'whatsapp', 'Order it')
  await q(`UPDATE tasks SET status = 'waiting_on_user' WHERE id = $1`, [t.id])
  await noteWaiting(u, 'whatsapp', judge)
  assert.equal(asked, 1)
})

test('a note and a task that wait for the same thing bring one reminder and one closing note, not two of each', opts, async () => {
  const u = await person()
  const t = await tasks.create(u.id, 'Order Balaji wafers on Blinkit', 'wamid.ask', 'whatsapp', 'Order it')
  await q(`UPDATE tasks SET status = 'waiting_on_user', waiting_for = 'the delivery address', updated_at = now() WHERE id = $1`, [t.id])
  await sendTool(u).run({ text: 'Where should it go?', waiting_on: ask })
  await q(`UPDATE users SET last_user_msg_at = now() - interval '40 minutes' WHERE id = $1`, [u.id])
  await q(`UPDATE tasks SET updated_at = now() - interval '31 minutes'`)
  await q(`UPDATE open_loops SET opened_at = now() - interval '31 minutes'`)
  assert.equal(await sendNudges(), 1)
  const evs = await nudges(u.id)
  assert.equal(evs.length, 1)
  assert.equal((evs[0]!.payload as { taskId?: string }).taskId, t.id, 'the task is the one followed up')
  assert.deepEqual(await loops.waiting(u.id), [], 'and the note is closed without a word')
})
