// Never silent. A message a channel refuses goes by the next way that reaches the person, the people who run
// Impulse hear of every kind of refusal, and a person who wrote is never left without a word. (Instinct's worst
// complaint on Reddit: messages read and no reply for days, after a WhatsApp billing error stopped every text.)
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, messages, users } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import type { ChannelKind, Outbound } from '../src/gateway/types.ts'
import { sendToUser } from '../src/agent/outbox.ts'
import { mainTools } from '../src/agent/tools.ts'
import { uninstall } from './helpers/model.ts'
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

// ---- The people who run Impulse hear of it ----------------------------------------------------------------------

/** An admin who gets alerts on Telegram, with the limiter on (it is what holds an alert to once an hour). */
async function admin() {
  const a = await users.create('+919800000499', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'quiet9@mail.impulse.you' })
  await identities.upsert(a.id, 'telegram', 'tg-admin')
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
