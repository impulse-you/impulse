// Never silent. A message a channel refuses goes by the next way that reaches the person, the people who run
// Impulse hear of every kind of refusal, and a person who wrote is never left without a word. (Instinct's worst
// complaint on Reddit: messages read and no reply for days, after a WhatsApp billing error stopped every text.)
import { hasDb, wipe } from './helpers/testdb.ts'
import { dayZone } from './helpers/zones.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, jobs, messages, tasks, users } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import type { ChannelKind, Outbound } from '../src/gateway/types.ts'
import { sendToUser } from '../src/agent/outbox.ts'
import { mainTools } from '../src/agent/tools.ts'
import { agentTurn, GAVE_UP } from '../src/agent/turn.ts'
import { runJob } from '../src/worker.ts'
import { ON_ITS_OWN } from '../src/agent/policy.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }

/** A channel whose provider refuses every message with `error`, as Meta did during Instinct's billing outage. */
class Refusing extends FakeChannel {
  tries = 0
  error: string
  constructor(kind: ChannelKind, error: string) {
    super(kind)
    this.error = error
  }
  override async send(_threadId: string, _m: Outbound): Promise<{ messageId: string }> {
    this.tries++
    throw new Error(this.error)
  }
}
const BILLING = 'WhatsApp 123/messages 400: (#131042) Business eligibility payment issue'

let wa: FakeChannel = new FakeChannel('whatsapp')
const tg = new FakeChannel('telegram')
const app = new FakeChannel('app')
const mail = new FakeChannel('email')
const use = (w: FakeChannel) => {
  wa = w
  setChannels({ get: (k) => ({ whatsapp: wa, telegram: tg, app, email: mail } as Record<string, FakeChannel>)[k] })
}
const PHONE = '+919800000401'

before(() => {
  process.env.IMPULSE_TYPING_DELAY = '0'
  process.env.IMPULSE_LIMITS = '0'
})
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  for (const c of [tg, app, mail]) c.sent.length = 0
  use(new FakeChannel('whatsapp'))
})
afterEach(() => uninstall())
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

/** Someone on WhatsApp who wrote a minute ago, with whatever else they have. */
async function person(also: Array<'telegram' | 'app' | 'email'> = []) {
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'quiet1@mail.impulse.you' })
  await users.update(u.id, { name: 'Asha Rao' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  if (also.includes('telegram')) await identities.upsert(u.id, 'telegram', 'tg-401')
  if (also.includes('app')) await identities.upsert(u.id, 'app', u.id)
  if (also.includes('email')) await identities.upsert(u.id, 'email', 'asha@example.com')
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'wamid.q1', replyTo: null, kind: 'text', body: 'What time is my dentist on Friday?', meta: {}, taskId: null })
  await users.touch(u.id, 'user')
  return (await users.byId(u.id))!
}
const sendTool = (u: Awaited<ReturnType<typeof person>>) => mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' }).find((t) => t.name === 'send_message')!

test('a reply WhatsApp refuses goes by Telegram, and the agent is told it went that way', opts, async () => {
  const refusing = new Refusing('whatsapp', BILLING)
  use(refusing)
  const u = await person(['telegram'])
  const out = String(await sendTool(u).run({ text: 'Your dentist is at 4 on Friday.' }))
  assert.equal(refusing.tries, 1)
  assert.deepEqual(tg.transcript('tg-401'), ['Your dentist is at 4 on Friday.'])
  assert.match(out, /telegram/, 'the agent learns which way it went')
  assert.match(out, /whatsapp/i, 'and that WhatsApp refused it')
  assert.match(out, /131042/)
  const [row] = await q<{ channel: string; instead: string }>(`SELECT channel, meta->>'insteadOf' AS instead FROM messages WHERE user_id = $1 AND direction = 'out'`, [u.id])
  assert.deepEqual([row!.channel, row!.instead], ['telegram', 'whatsapp'], 'recorded on the channel that carried it, with the one it was meant for')
})

test('with no other chat app, a refused reply is kept in the Impulse app for them', opts, async () => {
  use(new Refusing('whatsapp', BILLING))
  const u = await person(['app'])
  const r = await sendToUser(u, { kind: 'text', text: 'Your dentist is at 4 on Friday.' }, { origin: 'reply', channel: 'whatsapp' })
  assert.deepEqual([r.sent, r.channel], [true, 'app'])
  assert.equal(app.sent.length, 1)
})

test('when nothing else reaches them, the agent is told plainly that they have not seen it', opts, async () => {
  use(new Refusing('whatsapp', BILLING))
  const u = await person()
  await assert.rejects(sendTool(u).run({ text: 'Your dentist is at 4 on Friday.' }), (e: Error) => /not delivered/i.test(e.message) && /131042/.test(e.message))
  assert.equal(tg.sent.length + app.sent.length + mail.sent.length, 0)
})

test('a rate limit is not a refusal: it is passed back for the job to try again later, on the same channel', opts, async () => {
  use(new Refusing('whatsapp', 'WhatsApp 123/messages 400: (#131056) Pair rate limit hit'))
  const { pacing } = await import('../src/gateway/deliver.ts')
  const waits = pacing.waitsMs
  pacing.waitsMs = [0, 0, 0]
  try {
    const u = await person(['telegram'])
    await assert.rejects(sendToUser(u, { kind: 'text', text: 'Hi' }, { origin: 'reply', channel: 'whatsapp' }), /131056/)
    assert.equal(tg.sent.length, 0)
  } finally {
    pacing.waitsMs = waits
  }
})

test('a reaction is never moved to another app: its target means nothing there', opts, async () => {
  use(new Refusing('whatsapp', BILLING))
  const u = await person(['telegram'])
  await assert.rejects(sendToUser(u, { kind: 'reaction', emoji: '👍', target: 'wamid.q1' }, { origin: 'reply', channel: 'whatsapp' }))
  assert.equal(tg.sent.length, 0)
})

test("a reaction past WhatsApp's 24 hours is not sent, and does not go round the other apps looking for its message", opts, async () => {
  const u = await person(['telegram', 'app'])
  await q(`UPDATE messages SET created_at = now() - interval '30 hours' WHERE user_id = $1`, [u.id])
  const r = await sendToUser(u, { kind: 'reaction', emoji: '👍', target: 'wamid.q1' }, { origin: 'task' })
  assert.deepEqual([r.sent, r.blocked?.ok === false && r.blocked.reason], [false, 'whatsapp_window'])
  assert.equal(tg.sent.length + app.sent.length, 0)
})

// ---- The people who run Impulse hear of it ----------------------------------------------------------------------

/** An admin who gets alerts on Telegram, with the limiter on (it is what holds an alert to once an hour). */
async function admin() {
  const a = await users.create('+919800000499', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'quiet9@mail.impulse.you' })
  await identities.upsert(a.id, 'telegram', 'tg-admin')
  // In their day: an alert about one person's chat is kept out of the owner's chat at night (tests/quiet-hours.test.ts).
  await q(`UPDATE users SET time_zone = $2 WHERE id = $1`, [a.id, dayZone()])
  process.env.IMPULSE_ADMIN_PHONES = '+919800000499'
  delete process.env.IMPULSE_ALERT_EMAIL
  process.env.IMPULSE_LIMITS = '1'
  return a
}
const alerts = () => tg.transcript('tg-admin')

test('the owner hears of a refusal once an hour for each code on each channel, never with the words that were sent', opts, async () => {
  const refusing = new Refusing('whatsapp', BILLING)
  use(refusing)
  await admin()
  try {
    const u = await person()
    for (const words of ['Your dentist is at 4 on Friday.', 'And the cleaning is extra.']) await sendToUser(u, { kind: 'text', text: words }, { origin: 'reply', channel: 'whatsapp' }).catch(() => {})
    assert.equal(refusing.tries, 2)
    assert.equal(alerts().length, 1, 'one alert for the same code in the same hour')
    assert.match(alerts()[0]!, /whatsapp/i)
    assert.match(alerts()[0]!, /131042/)
    assert.doesNotMatch(alerts()[0]!, /dentist|cleaning/, 'never the words that were sent')
    // Another code on the same channel is news of its own.
    refusing.error = 'WhatsApp 123/messages 400: (#131026) Message undeliverable'
    await sendToUser(u, { kind: 'text', text: 'Hello?' }, { origin: 'reply', channel: 'whatsapp' }).catch(() => {})
    assert.equal(alerts().length, 2)
    assert.match(alerts()[1]!, /131026/)
    // An hour on, the first code is told again if it is still happening.
    await q(`UPDATE limits SET reset_at = now() - interval '1 second' WHERE key LIKE 'alert:%'`)
    refusing.error = BILLING
    await sendToUser(u, { kind: 'text', text: 'Still there?' }, { origin: 'reply', channel: 'whatsapp' }).catch(() => {})
    assert.equal(alerts().length, 3)
  } finally {
    process.env.IMPULSE_LIMITS = '0'
    delete process.env.IMPULSE_ADMIN_PHONES
  }
})

test("every channel's refusals carry a code: Telegram's and Twilio's own, Meta's even when its words leave it out", async () => {
  const { errorCode } = await import('../src/gateway/deliver.ts')
  const { TelegramChannel } = await import('../src/gateway/adapters/telegram.ts')
  const { TwilioChannel } = await import('../src/gateway/adapters/twilio.ts')
  const { WhatsAppChannel } = await import('../src/gateway/adapters/whatsapp.ts')
  const answer = (body: unknown, status: number) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
  const why = async (p: Promise<unknown>) => errorCode(String(await p.then(() => '', (e: Error) => e.message)))
  assert.equal(await why(new TelegramChannel('t', answer({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }, 403)).send('1', { kind: 'text', text: 'hi' })), '403')
  assert.equal(await why(new TwilioChannel({ sid: 's', token: 't', from: '+1', fetch: answer({ code: 21610, message: 'Attempt to send to unsubscribed recipient' }, 400) } as never).sms('+15550001111', 'hi')), '21610')
  assert.equal(await why(new WhatsAppChannel({ token: 't', phoneNumberId: '1', fetch: answer({ error: { message: 'Business eligibility payment issue', code: 131042 } }, 400) }).send('+15550001111', { kind: 'text', text: 'hi' })), '131042')
})

test('an alert that cannot be delivered is not itself alerted about', opts, async () => {
  const refusing = new Refusing('whatsapp', BILLING)
  use(refusing)
  const a = await admin()
  await q(`DELETE FROM identities WHERE user_id = $1`, [a.id])
  await identities.upsert(a.id, 'whatsapp', '+919800000499')
  await users.touch(a.id, 'user') // they wrote lately, so WhatsApp's 24 hours are open and the alert is tried there
  process.env.IMPULSE_LIMITS = '0'
  try {
    const u = await person()
    await sendToUser(u, { kind: 'text', text: 'Hi' }, { origin: 'reply', channel: 'whatsapp' }).catch(() => {})
    assert.equal(refusing.tries, 2, "the person's message, then the one alert, and no alert about the alert")
  } finally {
    delete process.env.IMPULSE_ADMIN_PHONES
  }
})

// ---- Email, the last resort, only for what they asked for ---------------------------------------------------------

/** A WhatsApp-only person who last wrote 30 hours ago, so WhatsApp will not carry anything to them now. */
async function quietOnWhatsApp(also: Array<'app' | 'email'> = ['email']) {
  const u = await person(also)
  await q(`UPDATE messages SET created_at = now() - interval '30 hours' WHERE user_id = $1`, [u.id])
  await q(`UPDATE users SET last_user_msg_at = now() - interval '30 hours' WHERE id = $1`, [u.id])
  return (await users.byId(u.id))!
}

test('a reminder they set, due past WhatsApp\'s 24 hours, reaches a WhatsApp-only person by email', opts, async () => {
  const u = await quietOnWhatsApp()
  const r = await sendToUser(u, { kind: 'text', text: 'Time to take your evening medicine.' }, { origin: 'reminder', userScheduled: true })
  assert.deepEqual([r.sent, r.channel], [true, 'email'])
  assert.equal(mail.sent.length, 1)
  assert.equal(mail.sent[0]!.threadId, 'asha@example.com', 'to the address they signed up with')
  const sent = mail.sent[0]!.message
  assert.ok(sent.kind === 'text' && /^Subject: /.test(sent.text) && sent.text.includes('Time to take your evening medicine.'))
  assert.equal(wa.sent.length, 0)
  const [row] = await q<{ channel: string }>(`SELECT channel FROM messages WHERE user_id = $1 AND direction = 'out'`, [u.id])
  assert.equal(row!.channel, 'email', 'recorded as sent by email')
})

test('a follow-up Impulse sends unprompted never goes by email, in the same case', opts, async () => {
  const u = await quietOnWhatsApp()
  for (const origin of ['nudge', 'checkin', 'finding', 'reminder'] as const) {
    // A 'reminder' that is not userScheduled is one Impulse planned ahead on its own.
    const r = await sendToUser(u, { kind: 'text', text: "Whenever you're ready, send the address." }, { origin })
    assert.equal(r.sent, false, origin)
  }
  assert.equal(mail.sent.length, 0)
})

test('the result of a task they started reaches them by email when no chat app can; one Impulse began by itself does not', opts, async () => {
  const u = await quietOnWhatsApp()
  const theirs = await tasks.create(u.id, 'Book the dentist', 'wamid.q1', 'whatsapp', 'Book a cleaning at Smile Dental.')
  await events.add(u.id, 'task_done', { taskId: theirs.id, title: theirs.title, result: 'Booked for Friday at 4.' })
  new ScriptedModel([{ calls: [{ name: 'send_message', input: { text: 'Booked your cleaning for Friday at 4.' } }, { name: 'end_turn' }] }]).install()
  await agentTurn(u.id)
  assert.equal(mail.sent.length, 1)
  const own = await tasks.create(u.id, 'Renew the passport', null, null, `Fill in the renewal form.\n\n${ON_ITS_OWN}`)
  await events.add(u.id, 'task_done', { taskId: own.id, title: own.title, result: 'Form filled in.' })
  new ScriptedModel([{ calls: [{ name: 'send_message', input: { text: 'I filled in your passport renewal form.' } }, { name: 'end_turn' }] }]).install()
  await agentTurn(u.id)
  assert.equal(mail.sent.length, 1, 'nothing more by email')
})

test('a WhatsApp refusal of a reminder they set goes by email when nothing else reaches them', opts, async () => {
  use(new Refusing('whatsapp', BILLING))
  const u = await person(['email'])
  const r = await sendToUser(u, { kind: 'text', text: 'Time to take your evening medicine.' }, { origin: 'reminder', userScheduled: true })
  assert.deepEqual([r.sent, r.channel, r.refused?.code], [true, 'email', '131042'])
})

// ---- A turn that gives up says so ---------------------------------------------------------------------------------

test('the one line has no colons, semicolons or dashes, as Impulse writes', () => {
  assert.doesNotMatch(GAVE_UP, /[:;—–]/)
})

test('a turn that keeps failing tells the person once, on its last try, and lets that message go', opts, async () => {
  const u = await person()
  await events.add(u.id, 'message', { text: 'What time is my dentist on Friday?', channel: 'whatsapp', providerId: 'wamid.q1' })
  // No model is installed (afterEach): every call fails, as during an outage.
  for (let i = 1; i <= 5; i++) {
    await q(`UPDATE jobs SET run_at = now() - interval '1 second'`)
    const job = await jobs.claim('copy-a')
    assert.equal(job?.attempts, i, `try ${i}`)
    await runJob(job!)
    assert.deepEqual(wa.transcript(PHONE), i < 5 ? [] : [GAVE_UP], `after try ${i}`)
  }
  await q(`UPDATE jobs SET run_at = now() - interval '1 second'`)
  assert.equal(await jobs.claim('copy-a'), undefined, 'and then it stops')
  assert.equal((await events.pending(u.id)).length, 0, 'what it held is let go: they were asked to send it again')
  // Their next message is a wake of its own, which does not repeat the line.
  await events.add(u.id, 'message', { text: 'What time is my dentist on Friday?', channel: 'whatsapp', providerId: 'wamid.q2' })
  new ScriptedModel([{ calls: [{ name: 'send_message', input: { text: 'Friday at 4.' } }, { name: 'end_turn' }] }]).install()
  await runJob((await jobs.claim('copy-a'))!)
  assert.deepEqual(wa.transcript(PHONE), [GAVE_UP, 'Friday at 4.'])
})

test('giving up lets go of their message only: a task result or a reminder in the same wake still waits for the next', opts, async () => {
  const u = await person()
  await events.add(u.id, 'message', { text: 'What time is my dentist on Friday?', channel: 'whatsapp', providerId: 'wamid.q1' })
  await events.add(u.id, 'task_done', { taskId: 'x', title: 'Book the dentist', result: 'Booked for Friday at 4.' })
  await events.add(u.id, 'answer', { questionId: 'q', answer: true })
  await q(`UPDATE jobs SET attempts = 4`)
  await runJob((await jobs.claim('copy-a'))!)
  assert.deepEqual(wa.transcript(PHONE), [GAVE_UP])
  assert.deepEqual((await events.pending(u.id)).map((e) => e.kind).sort(), ['answer', 'task_done'])
})

test('an answer alone (a 👍 on a question) is not asked for again', opts, async () => {
  const u = await person()
  await events.add(u.id, 'answer', { questionId: 'q', answer: true })
  await q(`UPDATE jobs SET attempts = 4`)
  await runJob((await jobs.claim('copy-a'))!)
  assert.equal(wa.sent.length, 0)
})

test('a wake held up by a busy model for over half an hour also says so on its last counted try', opts, async () => {
  const { setModelClient } = await import('../src/agent/claude.ts')
  const busy = async () => {
    throw Object.assign(new Error('429 {"type":"error","error":{"type":"rate_limit_error"}}'), { status: 429, headers: { 'retry-after': '1' } })
  }
  setModelClient({ beta: { messages: { create: busy } }, messages: { create: busy } })
  const u = await person()
  await events.add(u.id, 'message', { text: 'What time is my dentist on Friday?', channel: 'whatsapp', providerId: 'wamid.q1' })
  // Past the half hour in which waiting out a provider costs no tries.
  await q(`UPDATE jobs SET created_at = now() - interval '40 minutes', attempts = 4`)
  await runJob((await jobs.claim('copy-a'))!)
  assert.deepEqual(wa.transcript(PHONE), [GAVE_UP])
})

test('a wake nobody is waiting on (a check-in) fails quietly: there is nothing to send again', opts, async () => {
  const u = await person()
  await events.add(u.id, 'initiative', {})
  for (let i = 1; i <= 5; i++) {
    await q(`UPDATE jobs SET run_at = now() - interval '1 second'`)
    await runJob((await jobs.claim('copy-a'))!)
  }
  assert.equal(wa.sent.length, 0)
})

test('a reply that no way can carry ends with the one line, by email', opts, async () => {
  use(new Refusing('whatsapp', BILLING))
  const u = await person(['email'])
  await events.add(u.id, 'message', { text: 'What time is my dentist on Friday?', channel: 'whatsapp', providerId: 'wamid.q1' })
  const reply = { calls: [{ name: 'send_message', input: { text: 'Friday at 4.' } }, { name: 'end_turn' }] }
  const m = new ScriptedModel([reply, reply]).install()
  await agentTurn(u.id)
  m.done()
  assert.equal(mail.sent.length, 1)
  const sent = mail.sent[0]!.message
  assert.ok(sent.kind === 'text' && sent.text.endsWith(GAVE_UP))
})

// ---- What WhatsApp's 24 hours kept from them waits for their next message ---------------------------------------

/** The person writes on WhatsApp, which opens its 24 hours again, and their agent is woken. */
async function writes(userId: string, text: string, id: string) {
  await messages.add({ userId, groupId: null, channel: 'whatsapp', direction: 'in', providerId: id, replyTo: null, kind: 'text', body: text, meta: {}, taskId: null })
  await users.touch(userId, 'user')
  await events.add(userId, 'message', { text, channel: 'whatsapp', providerId: id })
}
const keptFor = async (userId: string) => (await q<{ payload: { text: string }; consumed: boolean }>(`SELECT payload, consumed_at IS NOT NULL AS consumed FROM events WHERE user_id = $1 AND kind = 'held' ORDER BY created_at`, [userId]))

test("a follow-up WhatsApp's 24 hours refuse, with no other way to reach them, is kept, not lost, and wakes nobody", opts, async () => {
  const u = await quietOnWhatsApp([])
  const out = String(await mainTools(u, { ended: false, sent: 0, origin: 'nudge' }).find((t) => t.name === 'send_message')!.run({ text: "Whenever you're ready, send the delivery address." }))
  assert.match(out, /kept/i, 'the agent learns it is kept, so it does not try again')
  assert.equal(wa.sent.length + mail.sent.length, 0)
  assert.deepEqual((await keptFor(u.id)).map((k) => [k.payload.text, k.consumed]), [["Whenever you're ready, send the delivery address.", false]])
  assert.equal((await q(`SELECT 1 FROM jobs WHERE user_id = $1`, [u.id])).length, 0, 'it wakes nobody')
})

test('what was kept is listed in the wake for their next message, and only that wake, then let go', opts, async () => {
  const u = await quietOnWhatsApp([])
  await sendToUser(u, { kind: 'text', text: 'Your passport renewal form is ready to sign.' }, { origin: 'checkin' })
  // A wake that is not their message (Impulse's own check-in) neither shows it nor lets it go.
  await events.add(u.id, 'initiative', { reason: 'their flight is tomorrow' })
  const m1 = new ScriptedModel([{ calls: [{ name: 'end_turn' }] }]).install()
  await agentTurn(u.id)
  assert.match(m1.shown(), /passport renewal form/, 'shown among what was already raised, so it is not raised again')
  assert.doesNotMatch(m1.shown(), /kept until they wrote/)
  assert.equal((await keptFor(u.id))[0]!.consumed, false)
  // They write.
  await writes(u.id, 'Hi, anything new?', 'wamid.q9')
  const m2 = new ScriptedModel([{ calls: [{ name: 'send_message', input: { text: 'Your passport form is ready to sign.' } }, { name: 'end_turn' }] }]).install()
  await agentTurn(u.id)
  assert.match(m2.shown(), /kept until they wrote[\s\S]*passport renewal form is ready to sign/)
  assert.equal((await keptFor(u.id))[0]!.consumed, true, 'told once, then let go')
})

test('anything kept more than 7 days is dropped unseen', opts, async () => {
  const u = await quietOnWhatsApp([])
  await sendToUser(u, { kind: 'text', text: 'Your passport renewal form is ready to sign.' }, { origin: 'checkin' })
  await q(`UPDATE events SET created_at = now() - interval '8 days' WHERE kind = 'held'`)
  await writes(u.id, 'Hi', 'wamid.q9')
  const m = new ScriptedModel([{ calls: [{ name: 'send_message', input: { text: 'Hi Asha.' } }, { name: 'end_turn' }] }]).install()
  await agentTurn(u.id)
  assert.doesNotMatch(m.shown(), /passport/)
  assert.equal((await keptFor(u.id))[0]!.consumed, true)
})

test('nothing is kept when another app carries it, and a reply is never kept', opts, async () => {
  const u = await quietOnWhatsApp([])
  await identities.upsert(u.id, 'telegram', 'tg-401')
  const r = await sendToUser(u, { kind: 'text', text: 'Your passport renewal form is ready to sign.' }, { origin: 'checkin' })
  assert.equal(r.channel, 'telegram')
  await q(`DELETE FROM identities WHERE channel = 'telegram'`)
  const reply = await sendToUser(u, { kind: 'text', text: 'Here you go.' }, { origin: 'reply' })
  assert.equal(reply.sent, false)
  assert.equal((await keptFor(u.id)).length, 0)
})

/** What was written to the log while `f` ran: the alerts to the owner are among it. */
async function logged(f: () => Promise<unknown>): Promise<string[]> {
  const said: string[] = []
  const was = console.error
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(' '))
  try {
    await f()
  } finally {
    console.error = was
  }
  return said
}

test('a refusal reported later is logged with the provider\'s own reason, and the owner is told when it is about one person', opts, async () => {
  const { failedLater } = await import('../src/agent/outbox.ts')
  const u = await person(['telegram'])
  await sendToUser(u, { kind: 'text', text: 'Your dentist is at 4 on Friday.' }, { origin: 'reply', channel: 'whatsapp' })
  const [row] = await q<{ provider_id: string }>(`SELECT provider_id FROM messages WHERE user_id = $1 AND direction = 'out'`, [u.id])
  // Meta once refused one person's replies with this, seconds after they wrote, while everyone else's went through.
  // The alert said people on WhatsApp may not be getting messages, and Meta's reason was kept nowhere.
  const why = 'Re-engagement message. Message failed to send because more than 24 hours have passed since the customer last replied to this number.'
  const said = await logged(() => failedLater('whatsapp', row!.provider_id, '131047', why))
  const line = said.find((l) => l.startsWith('[outbox] whatsapp reported'))
  assert.match(line ?? '', new RegExp(`a text to ${u.id} \\(reply\\) failed after it was taken \\(#131047\\): Re-engagement message\\. Message failed to send because more than 24 hours`))
  const alert = said.find((l) => l.startsWith('[alert]')) ?? ''
  assert.match(alert, /whatsapp refused a message to one person with error 131047 \(Re-engagement message\. Message failed to send because more than 24 hours/)
  assert.match(alert, /That code is about their chat and not the account/)
  assert.doesNotMatch(alert, /People on whatsapp may not be getting messages/)
  // Never what was sent, in the log or in the alert.
  assert.doesNotMatch(said.join('\n'), /dentist/)
  // No colons, semicolons or em dashes in what the owner reads, beyond the provider's own words in the brackets.
  assert.doesNotMatch(alert.replace(/^\[alert\] /, '').replace(/\([^)]*\)/, ''), /[:;—]/)
})

test('a refusal of something not on record keeps the account wording, with the reason and no number from it', opts, async () => {
  const { failedLater } = await import('../src/agent/outbox.ts')
  await person()
  // A reaction, or a sign-in code: no message row carries its id.
  const said = await logged(() => failedLater('whatsapp', 'wamid.unknown', '100', 'Invalid parameter. The number 919876543210 cannot take this.'))
  assert.match(said.find((l) => l.startsWith('[outbox] whatsapp reported')) ?? '', /something not on record failed after it was taken \(#100\): Invalid parameter/)
  const alert = said.find((l) => l.startsWith('[alert]')) ?? ''
  assert.match(alert, /whatsapp refused a message with error 100 \(Invalid parameter\. The number … cannot take this\.\)\. People on whatsapp may not be getting messages/)
  assert.doesNotMatch(said.join('\n'), /919876543210/)
})

test('a message reported failed later shows in the conversation as never reaching them, and their question as unanswered', opts, async () => {
  const { failedLater } = await import('../src/agent/outbox.ts')
  const { buildContext } = await import('../src/agent/context.ts')
  const u = await person()
  await sendToUser(u, { kind: 'text', text: 'Your dentist is at 4 on Friday.' }, { origin: 'reply', channel: 'whatsapp' })
  const [row] = await q<{ provider_id: string }>(`SELECT provider_id FROM messages WHERE user_id = $1 AND direction = 'out'`, [u.id])
  await failedLater('whatsapp', row!.provider_id, '131042', 'Business eligibility payment issue')
  const shown = await buildContext(u, [])
  assert.match(shown, /Your dentist is at 4 on Friday\.[^\n]*never reached them[^\n]*131042/)
  assert.match(shown, /What time is my dentist on Friday\?/)
  assert.match(shown, /\[NEW, not answered yet\]: What time is my dentist/)
})
