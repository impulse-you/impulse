import { hasDb, wipe } from './helpers/testdb.ts'
import { dayZone } from './helpers/zones.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { events, identities, jobs, questions, tasks, users } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { agentTurn, originOf, waitlistReplies } from '../src/agent/turn.ts'
import { fireSchedules, initiative, sendNudges } from '../src/worker.ts'
import { mayDeliver } from '../src/agent/policy.ts'
import { PAY_BUTTON } from '../src/agent/task.ts'
import { localToDate } from '../src/agent/tools.ts'
import type { Inbound } from '../src/gateway/types.ts'

const wa = new FakeChannel('whatsapp')
const tg = new FakeChannel('telegram')
const deps = { channel: (k: string) => (k === 'whatsapp' ? wa : k === 'telegram' ? tg : undefined) }
const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }

let n = 0
const text = (from: string, body: string, extra: Partial<Inbound> = {}): Inbound => ({ id: `m${++n}`, channel: 'whatsapp', from, threadId: from, at: new Date(), kind: 'text', text: body, ...extra } as Inbound)

before(() => setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'telegram' ? tg : undefined) }))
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

async function activeUser(phone = '+919800000001', status = 'active') {
  const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status, agentEmail: `t${phone.slice(-4)}@mail.impulse.you` })
  await identities.upsert(u.id, 'whatsapp', phone, { bsuid: `IN.${phone.slice(-4)}` })
  return u
}

test('a known number wakes its agent once; a duplicate webhook is dropped (R2)', opts, async () => {
  const u = await activeUser()
  const e = text('+919800000001', 'order wafers')
  assert.deepEqual(await handleInbound(e, deps), { userId: u.id, action: 'woke' })
  assert.equal((await handleInbound(e, deps)).action, 'ignored')
  await handleInbound(text('+919800000001', 'the cream ones'), deps)
  assert.equal((await jobs.pending(u.id, 'agent_turn')).length, 1, 'one wake for both messages')
  const evs = await events.take(u.id)
  assert.deepEqual(evs.map((x) => (x.payload as { text: string }).text), ['order wafers', 'the cream ones'])
})

test('a WhatsApp username user (no phone) is found by BSUID (R3.1)', opts, async () => {
  const u = await activeUser()
  const r = await handleInbound({ ...text('', 'hi'), bsuid: 'IN.0001', threadId: 'bsuid:IN.0001' }, deps)
  assert.equal(r.userId, u.id)
})

test('a stranger gets only the sign-up link (R1.5)', opts, async () => {
  const r = await handleInbound(text('+15550009999', 'hello?'), deps)
  assert.equal(r.action, 'stranger')
  assert.match(wa.transcript('+15550009999').join('\n'), /sign up at https:\/\/.+\/start/)
})

test('while sign-up is closed, a stranger is told so, with no link to a sign-up that would refuse them', opts, async () => {
  const was = process.env.IMPULSE_NEW_ACCOUNTS
  delete process.env.IMPULSE_NEW_ACCOUNTS
  try {
    assert.equal((await handleInbound(text('+15550009998', 'hello?'), deps)).action, 'stranger')
    const said = wa.transcript('+15550009998').join('\n')
    assert.match(said, /not taking new sign-ups/)
    assert.doesNotMatch(said, /\/start/)
  } finally {
    process.env.IMPULSE_NEW_ACCOUNTS = was
  }
})

test('waitlisted users get the fixed three-message reply, then a short one (R1.9)', opts, async () => {
  const u = await activeUser('+919800000002', 'waitlist')
  await handleInbound(text('+919800000002', 'hey'), deps)
  await agentTurn(u.id)
  assert.deepEqual(wa.transcript('+919800000002'), waitlistReplies(null))
  await handleInbound(text('+919800000002', 'when?'), deps)
  await agentTurn(u.id)
  assert.equal(wa.transcript('+919800000002').length, 4)
})

test('a 👍 on a purchase question resumes the waiting task with the approval (R6)', opts, async () => {
  const u = await activeUser()
  const t = await tasks.create(u.id, 'Order wafers', 'm0', 'whatsapp', 'order wafers on Blinkit')
  await tasks.update(t.id, { status: 'waiting_on_user', waitingFor: 'approval' })
  const qid = await questions.add({ userId: u.id, taskId: t.id, messageId: 'out1', threadKey: '+919800000001', text: 'Wafers from Blinkit, ₹40', kind: 'purchase' })
  await q(`UPDATE jobs SET done_at = now()`)
  const r = await handleInbound({ id: 'r1', channel: 'whatsapp', from: '+919800000001', threadId: '+919800000001', at: new Date(), kind: 'reaction', emoji: '👍', target: 'out1' }, deps)
  assert.equal(r.action, 'answered')
  assert.equal((await tasks.byId(t.id))!.status, 'running')
  const run = (await jobs.pending(u.id, 'task_run'))[0]!
  assert.match(String(run.payload.resume), new RegExp(`APPROVED.*${qid}`))
  assert.equal((await questions.byId(qid))!.answer, true)
})

test('one waiting-on-you nudge after 30 minutes, never two (R9.10)', opts, async () => {
  const u = await activeUser()
  const t = await tasks.create(u.id, 'Order wafers', 'm0', 'whatsapp')
  await tasks.update(t.id, { status: 'waiting_on_user', waitingFor: 'delivery address and how to pay' })
  await q(`UPDATE tasks SET updated_at = now() - interval '31 minutes' WHERE id = $1`, [t.id])
  // In their day: at night the reminder waits for the morning (tests/quiet-hours.test.ts).
  await q(`UPDATE users SET last_user_msg_at = now() - interval '40 minutes', time_zone = $2 WHERE id = $1`, [u.id, dayZone()])
  await sendNudges()
  await sendNudges()
  const evs = await events.take(u.id)
  assert.deepEqual(evs.map((e) => e.kind), ['nudge'])
})

test('a due schedule becomes a timer event and moves to its next run (R9.2)', opts, async () => {
  const u = await activeUser()
  await q(`INSERT INTO schedules (id, user_id, kind, title, cron, next_run_at, payload) VALUES (gen_random_uuid(), $1, 'cron', 'Market recap', '15 19 * * *', now() - interval '1 minute', '{"instructions":"send a recap"}')`, [u.id])
  assert.equal(await fireSchedules(), 1)
  assert.equal(await fireSchedules(), 0)
  const [ev] = await events.take(u.id)
  assert.equal(ev!.kind, 'timer')
  const [s] = await q<{ next_run_at: Date }>(`SELECT next_run_at FROM schedules`)
  assert.ok(s!.next_run_at > new Date())
})

test('initiative: quiet daytime users are checked at most every 4 hours; only "worth it" wakes the agent (R9.1)', opts, async () => {
  const u = await activeUser()
  const noon = new Date('2026-11-26T06:30:00Z') // 12:00 in India
  await q(`UPDATE users SET last_user_msg_at = $2::timestamptz - interval '7 hours', last_agent_msg_at = $2::timestamptz - interval '7 hours' WHERE id = $1`, [u.id, noon])
  let checks = 0
  assert.equal(await initiative(noon, async () => (checks++, { worth: false, reason: 'nothing' })), 0)
  assert.equal(await initiative(noon, async () => (checks++, { worth: true, reason: 'x' })), 0, 'checked recently')
  assert.equal(checks, 1)
  // Five hours on: they may be considered again. (When someone was last considered is kept on the person.)
  await q(`UPDATE users SET initiative_at = $1::timestamptz - interval '5 hours', next_initiative_at = 'epoch'`, [noon])
  assert.equal(await initiative(noon, async () => ({ worth: true, reason: 'weekend dinner?' })), 1)
  const night = new Date('2026-11-26T18:30:00Z') // 00:00 in India
  await q(`UPDATE users SET initiative_at = $1::timestamptz - interval '5 hours', next_initiative_at = 'epoch'`, [night])
  assert.equal(await initiative(night, async () => ({ worth: true, reason: 'x' })), 0, 'never at night')
})

test('send policy: replies always go; unprompted ones respect night, caps, back-off and the WhatsApp window', () => {
  const base = { channel: 'whatsapp', timeZone: 'Asia/Kolkata', lastUserMsgAt: new Date('2026-11-26T05:00:00Z'), unpromptedToday: 0, hasLink: false }
  const noon = new Date('2026-11-26T06:30:00Z')
  assert.equal(mayDeliver({ ...base, origin: 'reply', now: noon }).ok, true)
  assert.equal(mayDeliver({ ...base, origin: 'checkin', now: noon }).ok, true)
  assert.deepEqual(mayDeliver({ ...base, origin: 'checkin', now: new Date('2026-11-26T18:30:00Z') }), { ok: false, reason: 'quiet_hours' })
  assert.deepEqual(mayDeliver({ ...base, origin: 'checkin', now: noon, unpromptedToday: 8 }), { ok: false, reason: 'daily_cap' })
  assert.deepEqual(mayDeliver({ ...base, origin: 'reminder', now: new Date('2026-11-28T06:30:00Z') }), { ok: false, reason: 'whatsapp_window' })
  assert.equal(mayDeliver({ ...base, channel: 'telegram', origin: 'reminder', now: new Date('2026-11-28T06:30:00Z') }).ok, true)
  assert.deepEqual(mayDeliver({ ...base, channel: 'imessage', origin: 'reply', now: noon, hasLink: true, firstInChat: true }), { ok: false, reason: 'link_in_first_message' })
})

test('which wakes count as replies, task updates, reminders or check-ins', () => {
  const ev = (kind: string, payload = {}) => ({ id: kind, kind, payload, createdAt: new Date() })
  assert.equal(originOf([ev('task_done'), ev('message')]).origin, 'reply')
  assert.equal(originOf([ev('task_done')]).origin, 'task')
  assert.deepEqual(originOf([ev('timer', { kind: 'brief' })]), { origin: 'brief', userScheduled: true })
  assert.equal(originOf([ev('initiative')]).origin, 'checkin')
})

test('pay and order buttons are recognised and gated', () => {
  for (const b of ['Place order', 'Pay ₹412', 'Buy now', 'Complete booking', 'Confirm and pay', 'Proceed to pay']) assert.ok(PAY_BUTTON.test(b), b)
  for (const b of ['Add to cart', 'Search flights', 'Continue', 'Sign in']) assert.ok(!PAY_BUTTON.test(b), b)
})

test('local times are read in the person\'s zone', () => {
  assert.equal(localToDate('2026-11-27 09:30', 'Asia/Kolkata').toISOString(), '2026-11-27T04:00:00.000Z')
  assert.equal(localToDate('2026-11-27 09:30', 'America/New_York').toISOString(), '2026-11-27T14:30:00.000Z')
})

test('a turn that fails keeps its events for the retry; a later one handles them', opts, async () => {
  const u = await activeUser()
  await handleInbound(text('+919800000001', 'book dinner'), deps)
  await assert.rejects(agentTurn(u.id, new Date(), async () => {
    throw new Error('API down')
  }))
  assert.equal((await events.pending(u.id)).length, 1, 'the message survived the failure')
  const r = await agentTurn(u.id, new Date(), async () => ({ text: '', stopReason: 'end_turn', turns: 1, usd: 0 }))
  assert.equal(r.events, 1)
  assert.equal((await events.pending(u.id)).length, 0)
})

test('a wake that failed 5 times does not block new wakes', opts, async () => {
  const u = await activeUser()
  await events.add(u.id, 'message', { text: 'a' })
  await q(`UPDATE jobs SET attempts = 5`)
  await events.add(u.id, 'message', { text: 'b' })
  const runnable = await q(`SELECT id FROM jobs WHERE kind = 'agent_turn' AND done_at IS NULL AND attempts < 5`)
  assert.equal(runnable.length, 1)
})

test('past the fast replies of the day, replies slow down and the person is told once (R14.5)', opts, async () => {
  const { localMidnight } = await import('../src/agent/usage.ts')
  const { slowReplyMs } = await import('../src/agent/turn.ts')
  assert.equal(localMidnight(new Date('2026-11-26T20:00:00Z'), 'Asia/Kolkata').toISOString(), '2026-11-26T18:30:00.000Z')
  const u = await activeUser()
  await users.touch(u.id, 'user')
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd) VALUES (gen_random_uuid(), $1, 'm', 'x', 0, 0, 0, 0, 3)`, [u.id])
  const never = async () => {
    throw new Error('the model must not be called before the wait is over')
  }
  const now = new Date()
  await handleInbound(text('+919800000001', 'one'), deps)
  assert.equal((await agentTurn(u.id, now, never)).skipped, 'slowed')
  await handleInbound(text('+919800000001', 'two'), deps)
  assert.equal((await agentTurn(u.id, now, never)).skipped, 'slowed')
  assert.deepEqual(wa.transcript('+919800000001').filter((t) => /slower until/.test(t)), ["I've used up today's fast replies, so I'll be slower until midnight. Still on it."], 'told once, not per message')
  const waiting = (await jobs.pending(u.id, 'agent_turn')).filter((j) => (j.payload as { slow?: boolean }).slow)
  assert.equal(waiting.length, 1, 'one delayed wake, however many messages arrive')
  assert.equal(await (await import('../src/web/chat.ts')).busy(u.id), true, 'the app shows Impulse working: the reply is on its way')
  const [due] = await q<{ run_at: Date }>(`SELECT run_at FROM jobs WHERE id = $1`, [waiting[0]!.id])
  assert.equal(new Date(due!.run_at).getTime(), now.getTime() + slowReplyMs(), 'it runs after the wait (two minutes by default)')
  assert.equal(slowReplyMs(), 120_000)
  // When the wait is over the same messages are answered: nothing was dropped.
  let shown = ''
  const r = await agentTurn(u.id, new Date(now.getTime() + slowReplyMs()), async (o) => ((shown = String(o.input)), { text: '', stopReason: 'end_turn', turns: 1, usd: 0 }), 1, { waited: true })
  assert.equal(r.skipped, undefined)
  assert.equal(r.events, 2)
  assert.match(shown, /one[\s\S]*two/)
})

test('once the whole day\'s allowance is used, what they write waits for their midnight: told once, nothing dropped, answered after it (R14.5)', opts, async () => {
  const { usage } = await import('../src/agent/usage.ts')
  const u = await activeUser()
  await users.touch(u.id, 'user')
  // From under the slowing point straight past the stop, as one long task can take it.
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd) VALUES (gen_random_uuid(), $1, 'm', 'x', 0, 0, 0, 0, 99)`, [u.id])
  const never = async () => {
    throw new Error('the model must not be called for what they wrote past the stop')
  }
  const now = new Date()
  const { resetsAt } = await usage(u, now)
  await handleInbound(text('+919800000001', 'one'), deps)
  assert.equal((await agentTurn(u.id, now, never)).skipped, 'stopped')
  await handleInbound(text('+919800000001', 'two'), deps)
  assert.equal((await agentTurn(u.id, now, never)).skipped, 'stopped')
  // A wake that waited out the slow-down does not answer them either.
  assert.equal((await agentTurn(u.id, now, never, 1, { waited: true })).skipped, 'stopped')
  assert.deepEqual(wa.transcript('+919800000001').filter((t) => /allowance|slower/.test(t)), ["I've used up today's allowance, so I can't answer new messages until midnight. What you send before then is kept, and I'll answer it then. Reminders and updates still reach you."], 'told once that their messages now wait, and never that replies are slower')
  assert.equal((await events.pending(u.id)).length, 2, 'nothing they sent was dropped')
  const resets = async () => (await jobs.pending(u.id, 'agent_turn')).filter((j) => (j.payload as { reset?: boolean }).reset)
  const waiting = await resets()
  assert.equal(waiting.length, 1, 'one wake at the reset, however many messages arrive')
  const [due] = await q<{ run_at: Date }>(`SELECT run_at FROM jobs WHERE id = $1`, [waiting[0]!.id])
  assert.equal(new Date(due!.run_at).getTime(), resetsAt.getTime() + 60_000, 'it runs a minute past their midnight')
  assert.equal(await (await import('../src/web/chat.ts')).busy(u.id), false, 'the app does not show Impulse working on what waits for midnight')
  // The reset's own wake, run by a copy whose clock is a moment behind, still finds them stopped. It is in the
  // list of waiting wakes while it runs, so it sets the next look itself: what they sent is never left unread.
  const early = new Date(resetsAt.getTime() - 2000)
  assert.equal((await agentTurn(u.id, early, never, 1, { reset: true })).skipped, 'stopped')
  const again = (await resets()).filter((j) => j.id !== waiting[0]!.id)
  assert.equal(again.length, 1, 'another look is set')
  const [next] = await q<{ run_at: Date }>(`SELECT run_at FROM jobs WHERE id = $1`, [again[0]!.id])
  assert.equal(new Date(next!.run_at).getTime(), early.getTime() + 60_000, 'a minute on, not at once')
  // After their midnight everything they sent is answered.
  let shown = ''
  const r = await agentTurn(u.id, new Date(resetsAt.getTime() + 1000), async (o) => ((shown = String(o.input)), { text: '', stopReason: 'end_turn', turns: 1, usd: 0 }))
  assert.equal(r.skipped, undefined)
  assert.equal(r.events, 2)
  assert.match(shown, /one[\s\S]*two/)
})

test('past the stop, what Impulse sends of itself still goes: a reminder, a task\'s result, a check-in, the answer to an approval', opts, async () => {
  const u = await activeUser()
  await users.touch(u.id, 'user')
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd) VALUES (gen_random_uuid(), $1, 'm', 'x', 0, 0, 0, 0, 99)`, [u.id])
  await handleInbound(text('+919800000001', 'are you there'), deps)
  const never = async () => {
    throw new Error('the model must not be called for what they wrote past the stop')
  }
  assert.equal((await agentTurn(u.id, new Date(), never)).skipped, 'stopped')
  /** A wake that runs: what the model was shown as having woken it, and what it was offered while working. */
  const ran = async (opts: { waited?: boolean } = {}) => {
    let woke = ''
    let joined: string | undefined = 'not asked'
    const r = await agentTurn(u.id, new Date(), async (o) => {
      woke = String(o.input).split('## What just happened').pop()!
      joined = await o.interject?.('send_message')
      return { text: '', stopReason: 'end_turn', turns: 1, usd: 0 }
    }, 1, opts)
    return { r, woke, joined }
  }
  // Their own reminder, and the result of work already under way, go at once and without their message.
  for (const [kind, payload] of [['timer', { scheduleId: 's1', kind: 'reminder', title: 'Call the dentist' }], ['task_done', { taskId: 'none', title: 'Order', result: 'Placed QM1' }], ['answer', { questionId: 'q1', yes: true }]] as const) {
    await events.add(u.id, kind, payload)
    const { r, woke, joined } = await ran()
    assert.deepEqual([r.skipped, r.events], [undefined, 1], `${kind} runs`)
    assert.doesNotMatch(woke, /are you there/, `${kind}: their message is not part of the wake`)
    assert.equal(joined, undefined, `${kind}: nor does it join the wake while it works`)
  }
  // A check-in goes as it does past the slowing point: after the wait.
  await events.add(u.id, 'initiative', { reason: 'weekend dinner?' })
  assert.equal((await agentTurn(u.id, new Date(), never)).skipped, 'slowed')
  assert.deepEqual([(await ran({ waited: true })).r.skipped], [undefined])
  const left = await events.pending(u.id)
  assert.deepEqual(left.map((e) => e.kind), ['message'], 'what they wrote still waits for midnight')
  assert.equal(wa.transcript('+919800000001').filter((t) => /can't answer new messages until midnight/.test(t)).length, 1, 'told once')
})

test('the reply that uses up the fast replies, and the one that uses up the day, are each followed by a line saying so', opts, async () => {
  const u = await activeUser()
  await users.touch(u.id, 'user')
  const spent = (usd: number) => q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd) VALUES (gen_random_uuid(), $1, 'm', 'x', 0, 0, 0, 0, $2)`, [u.id, usd])
  /** A reply that costs `usd`, as the ledger would record it. */
  const costing = (usd: number) => async () => (await spent(usd), { text: '', stopReason: 'end_turn' as const, turns: 1, usd })
  const told = () => wa.transcript('+919800000001').filter((t) => /fast replies|allowance/.test(t))
  await spent(1.5)
  await handleInbound(text('+919800000001', 'one'), deps)
  assert.equal((await agentTurn(u.id, new Date(), costing(0.1))).skipped, undefined)
  assert.deepEqual(told(), [], 'nothing to say while there are fast replies left')
  await handleInbound(text('+919800000001', 'two'), deps)
  assert.equal((await agentTurn(u.id, new Date(), costing(0.6))).skipped, undefined)
  assert.deepEqual(told(), ["I've used up today's fast replies, so I'll be slower until midnight."], 'told before the next reply is slowed')
  // The slowed wake says nothing more, and the reply it gives uses up the rest of the day.
  await handleInbound(text('+919800000001', 'three'), deps)
  assert.equal((await agentTurn(u.id, new Date(), costing(0))).skipped, 'slowed')
  assert.equal(told().length, 1, 'not told again when the slowing begins')
  assert.equal((await agentTurn(u.id, new Date(), costing(2), 1, { waited: true })).skipped, undefined)
  assert.deepEqual(told().slice(1), ["I've used up today's allowance, so I can't answer new messages until midnight. What you send before then is kept, and I'll answer it then. Reminders and updates still reach you."], 'told before the next message goes unanswered')
  await handleInbound(text('+919800000001', 'four'), deps)
  assert.equal((await agentTurn(u.id, new Date(), costing(0))).skipped, 'stopped')
  assert.equal(told().length, 2, 'not told again when the stop begins')
})

test('another WhatsApp number joins the same account by sending its one-time code (R1.11)', opts, async () => {
  const u = await activeUser()
  const { createLink } = await import('../src/agent/links.ts')
  const { token } = await createLink(u.id, 'connect_channel', { channel: 'whatsapp' })
  const r = await handleInbound(text('+447700900123', `Connect ${token}`), deps)
  assert.deepEqual(r, { userId: u.id, action: 'linked' })
  assert.equal((await identities.find('whatsapp', '+447700900123'))!.userId, u.id)
  assert.ok((await users.byId(u.id))!.lastUserMsgAt, 'the first message counts as having written, so "Say hi" goes away')
  assert.equal((await handleInbound(text('+447700900999', `Connect ${token}`), deps)).action, 'stranger', 'a code works once')
})

test('arrive and leave watches fire on shared locations (R9.7)', opts, async () => {
  const u = await activeUser()
  const { placeTools } = await import('../src/place/places.ts')
  const watch = placeTools(u).find((x) => x.name === 'watch_place')!
  await watch.run({ name: 'Office', lat: 18.5362, lon: 73.8939, radius_m: 200, on: 'arrive', instructions: 'remind me to call Raj' })
  const at = (lat: number, lon: number) => handleInbound({ id: `loc${lat}`, channel: 'whatsapp', from: '+919800000001', threadId: '+919800000001', at: new Date(), kind: 'location', lat, lon }, deps)
  await at(18.52, 73.85) // far away: sets "outside"
  await events.take(u.id)
  await at(18.5365, 73.8941) // arrives
  const evs = (await events.take(u.id)).map((e) => e.kind)
  assert.ok(evs.includes('timer'), 'arrival fires the watch')
})

test('the first iMessage to someone starts with Impulse\'s contact card (R2.4)', opts, async () => {
  const im = new FakeChannel('imessage')
  setChannels({ get: (k) => (k === 'imessage' ? im : k === 'whatsapp' ? wa : undefined) })
  try {
    const u = await activeUser('+15550007001')
    await identities.upsert(u.id, 'imessage', '+15550007001', { agentAddr: 'chat-im-1' })
    await q(`DELETE FROM identities WHERE user_id = $1 AND channel = 'whatsapp'`, [u.id])
    const { sendToUser } = await import('../src/agent/outbox.ts')
    const fresh = (await users.byId(u.id))!
    await sendToUser(fresh, { kind: 'text', text: 'hello' }, { origin: 'reply' })
    await sendToUser(fresh, { kind: 'text', text: 'again' }, { origin: 'reply' })
    assert.deepEqual(im.sent.map((s) => s.message.kind), ['contact_card', 'text', 'text'])
  } finally {
    setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'telegram' ? tg : undefined) })
  }
})

test('when a waitlist spot opens, the agent is woken to tell them (R1.6)', opts, async () => {
  const { admit } = await import('../src/web/admit.ts')
  const u = await activeUser('+919800000077', 'waitlist')
  assert.equal(await admit(u.id), true)
  assert.equal((await users.byId(u.id))!.status, 'active')
  assert.deepEqual((await events.take(u.id)).map((e) => e.kind), ['admitted'])
  assert.equal(await admit(u.id), false, 'only once')
})

test('a purchase cannot be approved by a stray reaction through record_answer', opts, async () => {
  const u = await activeUser()
  const qid = await questions.add({ userId: u.id, taskId: null, messageId: 'out9', threadKey: '+919800000001', text: 'Wafers ₹40', kind: 'purchase' })
  await handleInbound({ id: 'r9', channel: 'whatsapp', from: '+919800000001', threadId: '+919800000001', at: new Date(), kind: 'reaction', emoji: '👍', target: 'some-other-message' }, deps)
  const { mainTools } = await import('../src/agent/tools.ts')
  const rec = mainTools((await users.byId(u.id))!, { ended: false, sent: 0, origin: 'reply' }).find((x) => x.name === 'record_answer')!
  await assert.rejects(rec.run({ question_id: qid, yes: true }), /written yes/)
  await handleInbound(text('+919800000001', 'yes, buy it'), deps)
  assert.match(String(await rec.run({ question_id: qid, yes: true })), /Recorded/)
})

test('past the fast replies, finished work and answers to approvals still reach the person at once', opts, async () => {
  const u = await activeUser()
  await users.touch(u.id, 'user')
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd) VALUES (gen_random_uuid(), $1, 'm', 'x', 0, 0, 0, 0, 3)`, [u.id])
  await handleInbound(text('+919800000001', 'one more thing'), deps)
  await agentTurn(u.id, new Date(), async () => {
    throw new Error('no model call before the wait is over')
  })
  assert.equal((await jobs.pending(u.id, 'agent_turn')).filter((j) => (j.payload as { slow?: boolean }).slow).length, 1, 'the reply is delayed, not dropped')
  await events.add(u.id, 'task_done', { taskId: 't', title: 'Order', result: 'Placed QM1' })
  let called = false
  await agentTurn(u.id, new Date(), async () => ((called = true), { text: '', stopReason: 'end_turn', turns: 1, usd: 0 }))
  assert.equal(called, true, 'a finished task is reported even while replies are slowed, without waiting')
})

test('spend without asking: only prepaid balances, only within the person\'s limit, only in its currency (R6.13)', async () => {
  const { withinNoAskLimit } = await import('../src/agent/task.ts')
  const inr = { country: 'IN', autopayLimit: 500, autopayCurrency: 'INR' }
  assert.equal(withinNoAskLimit('₹412 incl. delivery', inr), true)
  assert.equal(withinNoAskLimit('Rs. 412', inr), true)
  assert.equal(withinNoAskLimit('₹1,250', inr), false)
  assert.equal(withinNoAskLimit('$12', inr), false, 'a dollar total never counts against a rupee limit')
  assert.equal(withinNoAskLimit('USD 12', inr), false)
  assert.equal(withinNoAskLimit('₹100', { ...inr, autopayLimit: 0 }), false, 'off by default')
  const usd = { country: 'US', autopayLimit: 50, autopayCurrency: 'USD' }
  assert.equal(withinNoAskLimit('$28.40', usd), true)
  assert.equal(withinNoAskLimit('A$28.40', usd), false, 'A$ is not US$')
  assert.equal(withinNoAskLimit('€28', { country: 'DE', autopayLimit: 50, autopayCurrency: 'EUR' }), true)
  assert.equal(withinNoAskLimit('$28', { country: 'DE', autopayLimit: 50, autopayCurrency: 'EUR' }), false)
  // A limit set before currencies were kept is held to the cap of the currency it is read in.
  assert.equal(withinNoAskLimit('$5,000', { country: 'US', autopayLimit: 100_000, autopayCurrency: null }), false)
  assert.equal(withinNoAskLimit('$900', { country: 'US', autopayLimit: 100_000, autopayCurrency: null }), true)
  assert.equal(withinNoAskLimit('₹90,000', { country: 'IN', autopayLimit: 100_000, autopayCurrency: null }), true)
})

test('a burst of messages wakes the agent once, and the context marks what is new', async () => {
  await wipe()
  const { handleInbound } = await import('../src/gateway/inbound.ts')
  const { buildContext } = await import('../src/agent/context.ts')
  const u0 = await users.create('+12025550177', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'burst1@mail.impulse.you' })
  await identities.upsert(u0.id, 'telegram', '777')
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, provider_id, meta, created_at) VALUES (gen_random_uuid(), $1, 'telegram', 'in', 'text', 'Old question', '777:1', NULL, now() - interval '10 minutes'), (gen_random_uuid(), $1, 'telegram', 'out', 'text', 'Old answer', '2', '{"origin":"reply"}', now() - interval '9 minutes')`, [u0.id])
  process.env.IMPULSE_DEBOUNCE_MS = '1500'
  try {
    for (const [n, text] of [[3, 'Does Swiggy have a wallet?'], [4, 'And will you stay logged in?']] as const) {
      await handleInbound({ id: `777:${n}`, channel: 'telegram', from: '777', threadId: '777', at: new Date(), kind: 'text', text })
    }
  } finally {
    process.env.IMPULSE_DEBOUNCE_MS = '0'
  }
  const waiting = (await q<{ run_at: Date }>(`SELECT run_at FROM jobs WHERE user_id = $1 AND kind = 'agent_turn' AND done_at IS NULL`, [u0.id]))
  assert.equal(waiting.length, 1)
  assert.ok(new Date(waiting[0]!.run_at).getTime() > Date.now() + 500, 'the wake waits for more messages')
  const ctx = await buildContext((await users.byId(u0.id))!, await events.pending(u0.id))
  assert.match(ctx, /\[NEW, not answered yet\]: Does Swiggy/)
  assert.match(ctx, /\[NEW, not answered yet\]: And will you stay/)
  assert.doesNotMatch(ctx, /\[NEW, not answered yet\]: Old question/)
})

test('site know-how: one note per site, kept out of ordinary recall, and old observations are pruned', async () => {
  await wipe()
  const { siteKey } = await import('../src/agent/task.ts')
  const { memory } = await import('../src/db/repo.ts')
  const u = await users.create('+12025550178', { country: 'IN', timeZone: 'UTC', status: 'active', agentEmail: 'howto1@mail.impulse.you' })
  assert.equal(siteKey('https://www.Blinkit.com/cart?x=1'), 'blinkit.com')
  await memory.saveHowTo(u.id, 'blinkit.com', 'Log in with phone OTP. Search from the top bar.')
  await memory.saveHowTo(u.id, 'blinkit.com', 'Log in with phone OTP. Address picker opens first.')
  assert.deepEqual(await memory.howToSites(u.id), ['blinkit.com'])
  assert.match((await memory.howTo(u.id, 'blinkit.com'))!.text, /Address picker/)
  for (let i = 0; i < 5; i++) await memory.add(u.id, 'observation', `obs ${i}`, 'google')
  assert.equal(await memory.prune(u.id, 'observation', 3), 2)
  assert.equal(await memory.count(u.id, 'observation'), 3)
  assert.equal(await memory.count(u.id, 'howto'), 1)
})

test('the person\'s own email is answered by email without a safety review', async () => {
  await wipe()
  const { agentTurn, bareEmail } = await import('../src/agent/turn.ts')
  const { buildContext } = await import('../src/agent/context.ts')
  assert.equal(bareEmail('Sam Test <Sam@Example.com>'), 'sam@example.com')
  const u = await users.create('+12025550179', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'own1@mail.impulse.you' })
  await identities.upsert(u.id, 'email', 'sam@example.com')
  await events.add(u.id, 'message', { channel: 'email', providerId: 'email:1', kind: 'text', text: 'Email from sam@example.com\nSubject: Hi\nMessage-ID: <abc@x>\n\nHi' })
  assert.match(await buildContext((await users.byId(u.id))!, await events.pending(u.id)), /emailed you from their own address/)
  let verdict: unknown = 'not called'
  await agentTurn(u.id, new Date(), (async (o: { guard?: (tool: string, input: Record<string, unknown>) => Promise<string | undefined> }) => {
    verdict = await o.guard!('agent_email_send', { to: 'Sam <sam@example.com>', subject: 'Re: Hi', body: 'Hi Sam' })
    return { text: '', stopReason: 'end_turn', turns: 1, usd: 0 }
  }) as never)
  assert.equal(verdict, undefined)
})

test('a connect code is found after a greeting, and a plain greeting from the account\'s number links it', async () => {
  await wipe()
  const { handleInbound } = await import('../src/gateway/inbound.ts')
  const { createLink } = await import('../src/agent/links.ts')
  const u = await users.create('+12025550181', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'wa1@mail.impulse.you' })
  const sent: string[] = []
  const deps = { channel: () => ({ kind: 'whatsapp', capabilities: {}, send: async (_t: string, m: { text?: string }) => (sent.push(m.text ?? ''), { messageId: 'x' }) }) } as never
  const a = await handleInbound({ id: 'w1', channel: 'whatsapp', from: '+12025550181', threadId: '+12025550181', at: new Date(), kind: 'text', text: 'Hey Impulse!' }, deps)
  assert.equal(a.userId, u.id)
  const token = (await createLink(u.id, 'connect_channel', { channel: 'whatsapp' }, { ttlMs: 60_000 })).token
  const b = await handleInbound({ id: 'w2', channel: 'whatsapp', from: '+12025550182', threadId: '+12025550182', at: new Date(), kind: 'text', text: `Hey Impulse! Connect me ${token}` }, deps)
  assert.equal(b.action, 'linked')
  assert.equal(b.userId, u.id)
})

test('which message brought which file is kept, shown in the conversation, and searchable', async () => {
  await wipe()
  const { buildContext } = await import('../src/agent/context.ts')
  const { fileTools } = await import('../src/media/files.ts')
  const { messages } = await import('../src/db/repo.ts')
  const u = await users.create('+12025550183', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'files1@mail.impulse.you' })
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'w1', replyTo: null, kind: 'text', body: 'Here is the Q1 deck', meta: { attachments: [{ url: `r2:inbound/${u.id}/a.pptx`, mime: 'application/vnd.ms-powerpoint', name: 'Q1 plan.pptx' }] }, taskId: null })
  await messages.add({ userId: u.id, groupId: null, channel: 'email', direction: 'in', providerId: 'email:1', replyTo: null, kind: 'email', body: 'From landlord@example.com: November invoice', meta: { from: 'landlord@example.com', attachments: [{ url: `r2:inbound/${u.id}/b.pdf`, mime: 'application/pdf', name: 'invoice-nov.pdf' }] }, taskId: null })
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'w2', kind: 'text', text: 'Summarise the deck I sent' })
  assert.match(await buildContext((await users.byId(u.id))!, await events.pending(u.id)), /Here is the Q1 deck \(files sent with this message: Q1 plan\.pptx r2:inbound/)
  const tool = fileTools(u.id).find((t) => t.name === 'files_sent')!
  const all = String(await tool.run({}))
  assert.match(all, /email from landlord@example\.com \| invoice-nov\.pdf/)
  assert.match(all, /whatsapp \| Q1 plan\.pptx .* with: Here is the Q1 deck/)
  assert.doesNotMatch(String(await tool.run({ search: 'invoice' })), /Q1 plan/)
})

test('a message that arrives mid-turn is read before the reply goes out, and handled with this turn', async () => {
  await wipe()
  const { agentTurn } = await import('../src/agent/turn.ts')
  const u = await users.create('+12025550189', { country: 'IN', timeZone: 'UTC', status: 'active', agentEmail: 'steer1@mail.impulse.you' })
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'w1', kind: 'text', text: 'Order one pack of wafers' })
  const notes: Array<string | undefined> = []
  await agentTurn(u.id, new Date(), (async (o: { interject?: (tool: string) => Promise<string | undefined> }) => {
    notes.push(await o.interject!('send_message')) // nothing new yet: the reply can go
    await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'w2', kind: 'text', text: 'Actually make it two packs' })
    notes.push(await o.interject!('send_message')) // about to reply: the new message comes first
    notes.push(await o.interject!('send_message')) // already read: the reply can go now
    return { text: '', stopReason: 'end_turn', turns: 1, usd: 0 }
  }) as never)
  assert.equal(notes[0], undefined)
  assert.match(notes[1]!, /they sent a new message[\s\S]*Actually make it two packs[\s\S]*send_message call was not made[\s\S]*one reply that covers it all/)
  assert.equal(notes[2], undefined)
  assert.equal((await events.pending(u.id)).length, 0, 'the mid-turn message is handled with this turn, not answered again')
})

test('a reply to a particular message shows the agent that message', async () => {
  await wipe()
  const { buildContext } = await import('../src/agent/context.ts')
  const { messages } = await import('../src/db/repo.ts')
  const u = await users.create('+12025550184', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'reply1@mail.impulse.you' })
  const add = (channel: string, direction: 'in' | 'out', providerId: string, body: string) =>
    messages.add({ userId: u.id, groupId: null, channel, direction, providerId, replyTo: null, kind: 'text', body, meta: null, taskId: null })
  await add('whatsapp', 'out', 'wamid.A1', 'Two options: the 7pm table at Nopa or 8:30 at Zuni. Which one?')
  await add('telegram', 'in', '555:31', 'Add milk to the list')
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'wamid.B2', kind: 'text', text: 'This one', replyTo: 'wamid.A1' })
  await events.add(u.id, 'message', { channel: 'telegram', providerId: '555:40', kind: 'text', text: 'Make it two', replyTo: '31' })
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'wamid.C3', kind: 'text', text: 'And this?', replyTo: 'wamid.GONE' })
  const ctx = await buildContext((await users.byId(u.id))!, await events.pending(u.id))
  assert.match(ctx, /replied to your message from .*: "Two options: the 7pm table at Nopa/)
  assert.match(ctx, /replied to their own message from .*: "Add milk to the list"/)
  assert.match(ctx, /replied to an older message that is no longer on record/)
})

test('a reply to a message that carried files names them for the agent', async () => {
  await wipe()
  const { buildContext } = await import('../src/agent/context.ts')
  const { messages } = await import('../src/db/repo.ts')
  const u = await users.create('+12025550185', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'reply2@mail.impulse.you' })
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'wamid.P1', replyTo: null, kind: 'text', body: '', meta: { attachments: [{ url: `r2:inbound/${u.id}/a.png`, mime: 'image/png', name: 'receipt.png' }, { url: `r2:inbound/${u.id}/b.pptx`, mime: 'application/vnd.ms-powerpoint', name: 'deck.pptx' }] }, taskId: null })
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'wamid.P2', kind: 'text', text: 'Can you claim this?', replyTo: 'wamid.P1' })
  const ctx = await buildContext((await users.byId(u.id))!, await events.pending(u.id))
  assert.match(ctx, /replied to their own message from .*: "\(no text\)"\. It carried 2 files: receipt\.png r2:inbound\/.*; deck\.pptx r2:inbound/)
})


test('a reply to one photo of an album also tells the agent about the rest of the set', async () => {
  await wipe()
  const { buildContext } = await import('../src/agent/context.ts')
  const { messages } = await import('../src/db/repo.ts')
  const u = await users.create('+12025550188', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'album1@mail.impulse.you' })
  const t0 = Date.now() - 3600_000
  const photo = (id: string, name: string, at: number) =>
    q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, provider_id, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'text', '', $2, $3, $4)`, [u.id, id, JSON.stringify({ attachments: [{ url: `r2:inbound/${u.id}/${name}`, mime: 'image/jpeg', name }] }), new Date(at)])
  await photo('wamid.A', 'sofa-1.jpg', t0)
  await photo('wamid.B', 'sofa-2.jpg', t0 + 1000)
  await photo('wamid.C', 'sofa-3.jpg', t0 + 2000)
  await photo('wamid.Z', 'unrelated.jpg', t0 + 600_000)
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'wamid.R', kind: 'text', text: 'Order this one', replyTo: 'wamid.B' })
  const ctx = await buildContext((await users.byId(u.id))!, await events.pending(u.id))
  assert.match(ctx, /It carried 1 file: sofa-2\.jpg/)
  assert.match(ctx, /part of a set with 2 more files .*sofa-1\.jpg.*sofa-3\.jpg/)
  assert.doesNotMatch(ctx.slice(ctx.indexOf('## What just happened')), /unrelated\.jpg/, 'a photo sent ten minutes later is not part of the set')
})

test('a bare WhatsApp message is told about recent albums, since replies to albums carry no link', async () => {
  await wipe()
  const { buildContext } = await import('../src/agent/context.ts')
  const u = await users.create('+12025550193', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'album2@mail.impulse.you' })
  const t0 = Date.now() - 2 * 3600_000
  const photo = (id: string, name: string, at: number, body = '') =>
    q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, provider_id, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'text', $5, $2, $3, $4)`, [u.id, id, JSON.stringify({ attachments: [{ url: `r2:inbound/${u.id}/${name}`, mime: 'image/png', name }] }), new Date(at), body])
  await photo('wamid.A', 'shot-1.png', t0, 'These are screenshots.')
  await photo('wamid.B', 'shot-2.png', t0 + 900)
  await photo('wamid.C', 'single.png', t0 + 3600_000)
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'wamid.R', kind: 'text', text: 'What is this?' })
  const ctx = await buildContext((await users.byId(u.id))!, await events.pending(u.id))
  assert.match(ctx, /may be a reply to one of their recent albums: .*2 files with "These are screenshots\.": shot-1\.png .*; shot-2\.png[\s\S]*Never guess silently\. There is one candidate[\s\S]*say plainly which photos/)
  await photo('wamid.D', 'menu-1.png', t0 + 5400_000)
  await photo('wamid.E', 'menu-2.png', t0 + 5401_000)
  assert.match(await buildContext((await users.byId(u.id))!, await events.pending(u.id)), /more than one candidate, so ask which they mean/)
  assert.doesNotMatch(ctx.slice(ctx.indexOf('## What just happened')), /single\.png/, 'a lone photo is not an album')
  await events.consume((await events.pending(u.id)).map((e) => e.id))
  await events.add(u.id, 'message', { channel: 'telegram', providerId: '9:1', kind: 'text', text: 'What is this?' })
  assert.doesNotMatch(await buildContext((await users.byId(u.id))!, await events.pending(u.id)), /recent albums/, 'only WhatsApp drops the link')
})

test('the agent is told where the person is: home if known, and the last location they shared', async () => {
  await wipe()
  const { buildContext } = await import('../src/agent/context.ts')
  const { memory } = await import('../src/db/repo.ts')
  const u = await users.create('+12025550197', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'where2@mail.impulse.you' })
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'w1', kind: 'text', text: 'hi' })
  const ctx = async () => buildContext((await users.byId(u.id))!, await events.pending(u.id))
  assert.match(await ctx(), /Where they are: home city not known/)
  await memory.add(u.id, 'fact', 'Lives in Ahmedabad, India', 'Home')
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'location', '[location]', '{"lat":23.0225,"lon":72.5714}')`, [u.id])
  assert.match(await ctx(), /Where they are: home: Lives in Ahmedabad, India; last shared location 23\.023, 72\.571 on /)
})

test('a task the assistant starts on its own is marked; one the person asked for or scheduled is not', opts, async () => {
  const u = await activeUser()
  const { mainTools } = await import('../src/agent/tools.ts')
  const { ON_ITS_OWN } = await import('../src/agent/policy.ts')
  const me = (await users.byId(u.id))!
  const start = (state: Parameters<typeof mainTools>[1]) => mainTools(me, state).find((x) => x.name === 'start_task')!
  await start({ ended: false, sent: 0, origin: 'checkin' }).run({ title: 'a own', instructions: 'Fill in and submit the form that is due today.' })
  await start({ ended: false, sent: 0, origin: 'reply' }).run({ title: 'b asked', instructions: 'Order wafers.', reply_to: 'm1' })
  await start({ ended: false, sent: 0, origin: 'reminder', userScheduled: true }).run({ title: 'c scheduled', instructions: 'Send the recap they asked for.' })
  const rows = await q<{ title: string; instructions: string }>(`SELECT title, instructions FROM tasks WHERE user_id = $1 ORDER BY title`, [u.id])
  assert.deepEqual(rows.map((r) => [r.title, r.instructions.includes(ON_ITS_OWN)]), [['a own', true], ['b asked', false], ['c scheduled', false]])
  // The extra caution is given to the self-started task alone, never to an ordinary one or to the worker's standing instructions.
  const { ON_ITS_OWN_RULES } = await import('../src/agent/policy.ts')
  const { TASK_SYSTEM } = await import('../src/agent/prompts.ts')
  assert.deepEqual(rows.map((r) => r.instructions.includes(ON_ITS_OWN_RULES)), [true, false, false])
  assert.ok(!TASK_SYSTEM.includes('started by the assistant on its own'))
})

test('the chat agent is shown each open task\'s own latest progress, and is told to say nothing beyond it', async () => {
  await wipe()
  const { buildContext, progressOf } = await import('../src/agent/context.ts')
  const { MAIN_SYSTEM, TASK_SYSTEM } = await import('../src/agent/prompts.ts')
  assert.equal(progressOf(null), 'no progress recorded yet')
  assert.equal(progressOf('first\nsecond\nthird'), 'its own latest note: second / third (nothing is known of it after that note)')
  assert.match(progressOf('x'.repeat(900)), /^its own latest note: …x{500} \(nothing is known of it after that note\)$/)
  // How old the note is goes with it: "will log in", written eight minutes ago with nothing since, is not "logging in now".
  assert.equal(progressOf('Starting: will log in', new Date(Date.now() - 8 * 60_000)), 'its own latest note, written 8 min ago: Starting: will log in (nothing is known of it after that note)')
  const u = await users.create('+12025550181', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'prog1@mail.impulse.you' })
  const fresh = await tasks.create(u.id, 'Order Maggi on Zepto', null, 'whatsapp', 'Order it')
  const now = new Date(Date.now() + 9 * 60_000)
  assert.match(await buildContext(u, [], now), /Open tasks \(the progress shown is all you know of each; never describe progress beyond it\)\n- [0-9a-f-]+: "Order Maggi on Zepto" — running; started 9 min ago; no progress recorded yet/)
  await tasks.note(fresh.id, 'Search found the 4-pack at ₹80. Not logged in yet.')
  await tasks.note(fresh.id, 'Zepto login: 3 attempts with their number -> "Something went wrong". No code sent.')
  const ctx = await buildContext(u, [], now)
  assert.match(ctx, /started 9 min ago; its own latest note, written 9 min ago: Search found the 4-pack at ₹80\. Not logged in yet\. \/ Zepto login: 3 attempts with their number -> "Something went wrong"\. No code sent\. \(nothing is known of it after that note\)/)
  // The same is on hand when they ask what is being worked on.
  const { mainTools } = await import('../src/agent/tools.ts')
  const list = String(await mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'list_tasks')!.run({}))
  assert.match(list, /— running; its own latest note, written 0 min ago: .*No code sent\./)
  assert.match(MAIN_SYSTEM, /say what its latest progress note says, in your own words, and nothing beyond it\. Look at how old the note is/)
  assert.match(MAIN_SYSTEM, /A task that is running is not a task that is succeeding/)
  assert.match(MAIN_SYSTEM, /A code or answer they send that no task asked for cannot be used/)
  assert.match(TASK_SYSTEM, /they are all the assistant talking to the person knows about how it is going/)
})

test('one person\'s tasks hold at most two workers at once, so other people\'s work is still picked up', async () => {
  await wipe()
  const a = await users.create('+12025550183', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'fair1@mail.impulse.you' })
  const b = await users.create('+12025550184', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'fair2@mail.impulse.you' })
  const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000)
  const a1 = await jobs.add('task_run', a.id, { taskId: 'a1' }, at(1))
  const a2 = await jobs.add('task_run', a.id, { taskId: 'a2' }, at(2))
  const a3 = await jobs.add('task_run', a.id, { taskId: 'a3' }, at(3))
  const b1 = await jobs.add('task_run', b.id, { taskId: 'b1' }, at(4))
  const turn = await jobs.add('agent_turn', a.id, {}, at(5))
  assert.equal((await jobs.claim('w'))?.id, a1)
  assert.equal((await jobs.claim('w'))?.id, a2)
  assert.equal((await jobs.claim('w'))?.id, b1, 'the first person\'s third task waits; the second person is served')
  assert.equal((await jobs.claim('w'))?.id, turn, 'and the first person can still be talked to')
  assert.equal(await jobs.claim('w'), undefined, 'their third task is not started while two are running')
  await jobs.done(a1)
  assert.equal((await jobs.claim('w'))?.id, a3, 'it starts as soon as one of theirs finishes')
  // A task whose worker died does not hold a place for ever.
  const a4 = await jobs.add('task_run', a.id, { taskId: 'a4' }, at(6))
  assert.equal(await jobs.claim('w'), undefined)
  await q(`UPDATE jobs SET heartbeat_at = now() - interval '5 minutes' WHERE id = $1`, [a2])
  assert.equal((await jobs.claim('w'))?.id, a4)
})


test('Impulse never books several places, slots or tables to cancel all but one, in chat or in a task (as Instinct)', async () => {
  const { MAIN_SYSTEM, TASK_SYSTEM } = await import('../src/agent/prompts.ts')
  for (const p of [MAIN_SYSTEM, TASK_SYSTEM]) {
    const rules = p.slice(p.indexOf('What you will not be used for'), p.indexOf('One doubtful request is a no'))
    assert.match(rules, /book several restaurants, slots or tables to hold them and cancel all but one/)
  }
})
