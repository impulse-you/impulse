// Following through: what Impulse is waiting on a person for is remembered, reminded once, and let go after
// two days, as a good assistant would. (Seen in Instinct: a note two days after the person went quiet,
// "I'll let the wafer order go for now. If you want it back, just send the delivery address".)
import { hasDb, wipe } from './helpers/testdb.ts'
import { dayZone } from './helpers/zones.ts'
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
import { MAIL_WORTH_RAISING } from '../src/agent/policy.ts'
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
const sendTool = (u: Awaited<ReturnType<typeof person>>, origin: 'reply' | 'nudge' | 'task' | 'checkin' | 'reminder' | 'finding' = 'reply') => mainTools(u, { ended: false, sent: 0, origin }).find((t) => t.name === 'send_message')!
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
  // A message about something else does not settle it (in the chat this copies, the person asked about the
  // weather and a wallet and never came back to the order).
  const { noteWaiting } = await import('../src/agent/followthrough.ts')
  const reply = (body: string) => messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'out', providerId: `r${++n}`, replyTo: null, kind: 'text', body, meta: {}, taskId: null })
  type Judge = Parameters<typeof noteWaiting>[2]
  await handleInbound(inbound("How's the weather in Ahmedabad?"), deps)
  await reply('Sunny and dry, about 30 degrees.')
  let shown = ''
  await noteWaiting(u, 'whatsapp', (async (o: { input: string }) => ((shown = o.input), { was: [{ n: 1, settled: false }], waiting: false, about: '', need: '' })) as unknown as Judge)
  assert.match(shown, /Was waiting for:\n1\. the address, the payment and which pack \(about: The Balaji wafers order on Blinkit\)/)
  assert.match(shown, /They wrote: How's the weather in Ahmedabad\?/)
  assert.equal((await loops.waiting(u.id)).length, 1, 'still waiting for the address')
  // They give what was asked: settled.
  await handleInbound(inbound('12 MG Road, pay on delivery, the small pack'), deps)
  await reply('Got it, starting the order now.')
  await noteWaiting(u, 'whatsapp', (async () => ({ was: [{ n: 1, settled: true }], waiting: false, about: '', need: '' })) as unknown as Judge)
  assert.deepEqual(await loops.waiting(u.id), [])
  assert.equal((await q<{ outcome: string }>(`SELECT outcome FROM open_loops WHERE closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT 1`))[0]!.outcome, 'answered')
})

test('one reminder half an hour after the person goes quiet, however many copies are looking, even if they wrote about other things first', opts, async () => {
  const u = await person()
  // In their day: at night a reminder waits for the morning (tests/quiet-hours.test.ts).
  await q(`UPDATE users SET time_zone = $1`, [dayZone()])
  await sendTool(u).run({ text: 'Where should it go?', waiting_on: ask })
  await Promise.all([sendNudges(), sendNudges()])
  assert.deepEqual(await nudges(u.id), [], 'not yet: they have had no time to answer')
  await q(`UPDATE open_loops SET opened_at = now() - $1::interval`, [`${Math.round(NUDGE_AFTER_MS / 1000) + 30} seconds`])
  await q(`UPDATE users SET last_user_msg_at = now() - $1::interval`, [`${Math.round(NUDGE_AFTER_MS / 1000) + 60} seconds`])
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
  // As in Instinct's chat: asked at 10:40, the person kept writing about other things until 11:02, and the
  // reminder came at 11:32. While they are writing, no reminder; half an hour after they stop, one.
  await wipe()
  const v = await person()
  // In their day: at night a reminder waits for the morning (tests/quiet-hours.test.ts).
  await q(`UPDATE users SET time_zone = $1`, [dayZone()])
  await sendTool(v).run({ text: 'Where should it go?', waiting_on: ask })
  await q(`UPDATE open_loops SET opened_at = now() - interval '2 hours'`)
  await handleInbound(inbound('Can you store my card details?'), deps)
  assert.equal(await sendNudges(), 0, 'they are writing right now')
  assert.equal(await sendNudges(new Date(Date.now() + 20 * 60_000)), 0, 'twenty minutes after their last message: not yet')
  assert.equal(await sendNudges(new Date(Date.now() + NUDGE_AFTER_MS + 60_000)), 1, 'half an hour after it: one reminder')
  assert.equal(await sendNudges(new Date(Date.now() + 3 * NUDGE_AFTER_MS)), 0, 'and only one')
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

test('a task that waited two days for its person is closed and let go the same way, whatever else they wrote about meanwhile', opts, async () => {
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
  // A second task. They have written since, about other things, and never answered what it needs: it is
  // let go all the same, two days after it stalled.
  const t2 = await tasks.create(u.id, 'Book a table', null, 'whatsapp', 'Book it')
  await q(`UPDATE tasks SET status = 'waiting_on_user', waiting_for = 'a time', updated_at = $2 WHERE id = $1`, [t2.id, since])
  await q(`UPDATE users SET last_user_msg_at = $2 WHERE id = $1`, [u.id, new Date(since.getTime() + 26 * 3600_000)])
  assert.equal(await letGo(day), 1)
  assert.equal((await tasks.byId(t2.id))!.status, 'cancelled')
  // A task they did answer is running again, not waiting, and is left alone.
  const t3 = await tasks.create(u.id, 'Order tea', null, 'whatsapp', 'Order it')
  await q(`UPDATE tasks SET status = 'running', updated_at = $2 WHERE id = $1`, [t3.id, since])
  assert.equal(await letGo(day), 0)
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

test('a question Impulse raised by itself is an offer: it is not chased when they stay quiet', opts, async () => {
  const u = await person()
  for (const origin of ['checkin', 'reminder', 'finding'] as const) {
    await sendTool(u, origin).run({ text: 'Was it you who reset your Zoom password this morning?', waiting_on: { about: 'the Zoom password reset', need: 'whether it was them' } })
  }
  assert.equal((await loops.waiting(u.id)).length, 0)
})

test('what Impulse starts goes to the app they mostly use, not to wherever they last wrote once', opts, async () => {
  const u = await person()
  await identities.upsert(u.id, 'telegram', 'tg-302')
  for (let i = 0; i < 4; i++) await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: `wamid.m${i}`, replyTo: null, kind: 'text', body: `hi ${i}`, meta: {}, taskId: null })
  // One stray question on Telegram, after all of that.
  await messages.add({ userId: u.id, groupId: null, channel: 'telegram', direction: 'in', providerId: 'tg-stray', replyTo: null, kind: 'text', body: 'What can you do in groups?', meta: {}, taskId: null })
  // All of it an hour before the moment the check-in goes out, so WhatsApp's 24 hours are open whatever the clock says.
  await q(`UPDATE messages SET created_at = $2::timestamptz - interval '1 hour' WHERE user_id = $1`, [u.id, noon(1)])
  await q(`UPDATE messages SET created_at = $1::timestamptz - interval '50 minutes' WHERE provider_id = 'tg-stray'`, [noon(1)])
  assert.equal(await messages.lastInboundChannel(u.id), 'telegram')
  assert.equal(await messages.mainChannel(u.id, noon(1)), 'whatsapp')
  const me = (await users.byId(u.id))!
  const r = await sendToUser(me, { kind: 'text', text: 'Your flight check-in opens tomorrow at 7.' }, { origin: 'checkin', now: noon(1) })
  assert.equal(r.channel, 'whatsapp')
  // An answer still goes where they asked.
  const reply = await sendToUser(me, { kind: 'text', text: 'I can plan and book for the group.' }, { origin: 'reply', channel: 'telegram' })
  assert.equal(reply.channel, 'telegram')
  // They can ask for one app in particular, and it holds even though they use WhatsApp most.
  const tool = mainTools(me, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'set_channel_choice')!
  assert.match(String(await tool.run({ channel: 'imessage' })), /no imessage connected/)
  await tool.run({ channel: 'telegram' })
  const chosen = await sendToUser((await users.byId(u.id))!, { kind: 'text', text: 'Your table is confirmed for 8.' }, { origin: 'checkin', now: noon(1) })
  assert.equal(chosen.channel, 'telegram')
  await tool.run({ channel: '' })
  assert.equal((await users.byId(u.id))!.channelChoice, null)
  // With nothing from them in the past week, the last channel they used.
  assert.equal(await messages.mainChannel(u.id, new Date(Date.now() + 10 * 86400_000)), 'telegram', 'nothing in the past week: the last channel they used')
})

test('mail is raised unasked only for a person waiting on them or money or a deadline due soon', () => {
  for (const must of [/real person wrote to them and needs a reply/, /security alerts/, /password resets/, /recruiter/, /phishing/, /did not take up/]) assert.match(MAIL_WORTH_RAISING, must)
  assert.ok(INITIATIVE_RULE.includes(MAIL_WORTH_RAISING))
})

test('the rule for speaking first names what to speak up for, and no longer leans on silence', () => {
  for (const must of [/not done and has a time on it today or tomorrow/, /failed or stalled/, /one specific, useful thing to offer/, /small talk/, /asked not to be contacted/, /rather mention something with a clock on it twice than let the deadline pass in silence/]) assert.match(INITIATIVE_RULE, must)
  assert.doesNotMatch(INITIATIVE_RULE, /Most of the time the answer is false/)
  // Seen side by side with Instinct: hotel options for a trip two days away sat unanswered for five hours.
  // Instinct came back to it ("Still thinking about Udaipur? Dec 2 is close"); Impulse's check said nothing
  // was due "today or tomorrow".
  for (const must of [/still waiting on their choice or their go-ahead, and it has a date in the next few days/, /Options you sent that they have not chosen from are an open item/, /Once only: if you have already come back to it and they have not answered, leave it/]) assert.match(INITIATIVE_RULE, must)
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
    return { was: [], waiting: true, about: 'the Balaji wafers order on Blinkit', need: 'the delivery address' }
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
  // While something is open, each later exchange is judged, to see whether it settled it.
  await noteWaiting(u, 'whatsapp', (async () => ((asked++), { was: [{ n: 1, settled: false }], waiting: false, about: '', need: '' })) as unknown as Parameters<typeof noteWaiting>[2])
  assert.equal(asked, 2)
  assert.equal((await loops.waiting(u.id)).length, 1)
  // A question that is only conversation leaves nothing new waiting.
  await loops.answered(u.id)
  await noteWaiting(u, 'whatsapp', (async () => ({ was: [], waiting: false, about: '', need: '' })) as unknown as Parameters<typeof noteWaiting>[2])
  assert.deepEqual(await loops.waiting(u.id), [])
  // While a task is itself waiting on them, a question in the reply is not a second wait.
  const t = await tasks.create(u.id, 'Order tea', null, 'whatsapp', 'Order it')
  await q(`UPDATE tasks SET status = 'waiting_on_user' WHERE id = $1`, [t.id])
  const before = asked
  await noteWaiting(u, 'whatsapp', judge)
  assert.equal(asked, before, 'nothing open and a task already waiting: no judgement needed')
})

test('a note and a task that wait for the same thing bring one reminder and one closing note, not two of each', opts, async () => {
  const u = await person()
  const t = await tasks.create(u.id, 'Order Balaji wafers on Blinkit', 'wamid.ask', 'whatsapp', 'Order it')
  await q(`UPDATE tasks SET status = 'waiting_on_user', waiting_for = 'the delivery address', updated_at = now() WHERE id = $1`, [t.id])
  await sendTool(u).run({ text: 'Where should it go?', waiting_on: ask })
  // In their day: at night the reminder waits for the morning (tests/quiet-hours.test.ts).
  await q(`UPDATE users SET last_user_msg_at = now() - interval '40 minutes', time_zone = $2 WHERE id = $1`, [u.id, dayZone()])
  await q(`UPDATE tasks SET updated_at = now() - interval '31 minutes'`)
  await q(`UPDATE open_loops SET opened_at = now() - interval '31 minutes'`)
  assert.equal(await sendNudges(), 1)
  const evs = await nudges(u.id)
  assert.equal(evs.length, 1)
  assert.equal((evs[0]!.payload as { taskId?: string }).taskId, t.id, 'the task is the one followed up')
  assert.deepEqual(await loops.waiting(u.id), [], 'and the note is closed without a word')
})

test('the agent is shown what it is still waiting on, and told to mention it at most once in passing', opts, async () => {
  const { buildContext } = await import('../src/agent/context.ts')
  const u = await person()
  await sendTool(u).run({ text: 'Where should it go?', waiting_on: ask })
  const shown = await buildContext(u, [])
  assert.match(shown, /## Still waiting on them for \(you will be woken to remind them and later to let it go, so do not chase\)/)
  assert.match(shown, /- the delivery address and how they want to pay \(about: the Balaji wafers order on Blinkit\)/)
  assert.match(shown, /last raised .* ago/)
  assert.match(shown, /If several hours have passed since you last raised it and you have not mentioned it in the conversation since, you may add one short line about it at the end/)
  await loops.answered(u.id)
  assert.doesNotMatch(await buildContext(u, []), /Still waiting on them for/)
})

test('a note filed in the same exchange as a waiting task, for the same wait, is dropped', opts, async () => {
  const { noteWaiting } = await import('../src/agent/followthrough.ts')
  const u = await person()
  const t = await tasks.create(u.id, 'Order Balaji wafers on Blinkit', 'wamid.ask', 'whatsapp', 'Order it')
  await q(`UPDATE tasks SET status = 'waiting_on_user', waiting_for = 'the delivery address' WHERE id = $1`, [t.id])
  await sendTool(u).run({ text: 'Where should it go?', waiting_on: ask })
  assert.equal((await loops.waiting(u.id)).length, 1)
  let judged = 0
  await noteWaiting(u, 'whatsapp', (async () => ((judged++), { was: [], waiting: false, about: '', need: '' })) as unknown as Parameters<typeof noteWaiting>[2])
  assert.deepEqual(await loops.waiting(u.id), [], 'the task is the one followed up')
  assert.equal(judged, 0, 'and with nothing else open, nothing needs judging')
})

test("past WhatsApp's 24 hours, a follow-up goes to the app they use most after WhatsApp, as Instinct does", opts, async () => {
  const sms = new FakeChannel('sms')
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'telegram' ? tg : k === 'sms' ? sms : undefined) })
  try {
    const u = await person()
    await identities.upsert(u.id, 'telegram', 'tg-303')
    await identities.upsert(u.id, 'sms', PHONE)
    // WhatsApp most of all, but its 24 hours are over; then Telegram three times; SMS once, the app they signed up on.
    for (let i = 0; i < 2; i++) await messages.add({ userId: u.id, groupId: null, channel: 'telegram', direction: 'in', providerId: `tg-${i}`, replyTo: null, kind: 'text', body: 'hi', meta: {}, taskId: null })
    await messages.add({ userId: u.id, groupId: null, channel: 'telegram', direction: 'in', providerId: 'tg-2', replyTo: null, kind: 'text', body: 'hi', meta: {}, taskId: null })
    await messages.add({ userId: u.id, groupId: null, channel: 'sms', direction: 'in', providerId: 'sms-1', replyTo: null, kind: 'text', body: 'hi', meta: {}, taskId: null })
    for (let i = 0; i < 4; i++) await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: `wamid.x${i}`, replyTo: null, kind: 'text', body: 'hi', meta: {}, taskId: null })
    await q(`UPDATE messages SET created_at = $2::timestamptz - interval '30 hours' WHERE user_id = $1`, [u.id, noon(1)])
    await q(`UPDATE users SET home_channel = 'sms', last_user_msg_at = $2::timestamptz - interval '30 hours' WHERE id = $1`, [u.id, noon(1)])
    const r = await sendToUser((await users.byId(u.id))!, { kind: 'text', text: "Whenever you're ready, send the address." }, { origin: 'nudge', now: noon(1) })
    assert.deepEqual([r.sent, r.channel], [true, 'telegram'], 'Telegram, used more than SMS, though they signed up on SMS')
    assert.equal(sms.sent.length, 0)
  } finally {
    setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'telegram' ? tg : undefined) })
  }
})
