// The first useful thing Impulse says after a person connects Google. Impulse never writes to someone before
// they have written to it, so for a person who signed up on the web and has not said hi yet, what it noticed in
// their mail and calendar waits, and goes in its reply to their first message. It used to be lost: the turn that
// carried it found no way to reach them and used it up anyway. News held longer than a week is dropped.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { events, identities, users } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { mainTools } from '../src/agent/tools.ts'
import { sendToUser } from '../src/agent/outbox.ts'
import { createLink } from '../src/agent/links.ts'
import '../src/routes.ts'
import type { Inbound } from '../src/gateway/types.ts'
import { ScriptedModel, uninstall, type Call } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const tg = new FakeChannel('telegram')
const pick = (k: string) => (k === 'whatsapp' ? wa : k === 'telegram' ? tg : undefined)
const deps = { channel: pick }
const PHONE = '+12025550461'
let n = 0
const hello = (text = 'Hey Impulse!'): Inbound => ({ id: `fn${++n}`, channel: 'whatsapp', from: PHONE, threadId: PHONE, at: new Date(), kind: 'text', text } as Inbound)
const end: Call = { name: 'end_turn' }
const say = (t: string): Call => ({ name: 'send_message', input: { text: t } })
const NEWS = 'Most useful now: your Airtel bill of Rs 1,499 is due on 8 Dec; I can pay it for you.'

before(() => setChannels({ get: pick }))
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  wa.sent.length = 0
  tg.sent.length = 0
  process.env.IMPULSE_LIMITS = '0'
})
afterEach(() => uninstall())
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

/** Signed up on the web and gave their email; they have not written to Impulse on any app. */
async function newPerson() {
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'fn1@mail.impulse.you' })
  await users.update(u.id, { name: 'Sam Rao' })
  await identities.upsert(u.id, 'email', 'sam@example.com')
  return (await users.byId(u.id))!
}
/** Google is connected, and what observe() found is announced, as it does at the end of its first read. */
async function connectGoogle(userId: string, summary = NEWS) {
  await q(`INSERT INTO connectors (id, user_id, provider, account, sealed) VALUES (gen_random_uuid()::text, $1, 'google', 'sam@example.com', $2) ON CONFLICT DO NOTHING`, [userId, Buffer.from([0])])
  return events.add(userId, 'connection', { provider: 'google', summary })
}
const pendingKinds = async (userId: string) => (await events.pending(userId)).map((e) => e.kind)

test('a new person with no way to reach them connects Google: the news is held, nothing is sent and no model is asked', opts, async () => {
  const u = await newPerson()
  await connectGoogle(u.id)
  // Were the model asked, it would try to tell them. It must not be asked at all.
  const m = new ScriptedModel([{ calls: [say('Your Airtel bill is due on the 8th.'), end] }]).install()
  const r = await agentTurn(u.id)
  assert.equal(m.requests.length, 0, 'no turn is run for news nobody can be told yet')
  assert.equal(r.sent, 0)
  assert.equal(wa.sent.length, 0)
  assert.deepEqual(await pendingKinds(u.id), ['connection'], 'the news is kept for their first message')
  assert.equal((await q(`SELECT 1 FROM messages WHERE user_id = $1`, [u.id])).length, 0)
})

test('one who tapped WhatsApp in "Say hi" but has not written yet is not written to first either', opts, async () => {
  const u = await newPerson()
  // "Say hi" records their number as their WhatsApp before they send anything (server.ts, /api/me/channel).
  await identities.upsert(u.id, 'whatsapp', PHONE)
  await connectGoogle(u.id)
  const m = new ScriptedModel([{ calls: [say('Your Airtel bill is due on the 8th.'), end] }]).install()
  await agentTurn(u.id)
  assert.equal(m.requests.length, 0)
  assert.equal(wa.sent.length, 0)
  assert.deepEqual(await pendingKinds(u.id), ['connection'])
})

test('their first "Hey Impulse!" on WhatsApp is answered with the held news, which is then used up', opts, async () => {
  const u = await newPerson()
  await connectGoogle(u.id)
  new ScriptedModel([{ calls: [say('Your Airtel bill is due on the 8th.'), end] }]).install()
  await agentTurn(u.id)
  uninstall()

  await handleInbound(hello(), deps)
  const m = new ScriptedModel([{ calls: [say("Hi Sam, I'm Impulse. One thing from your inbox: your Airtel bill of Rs 1,499 is due on the 8th. I can pay it for you."), end] }]).install()
  const r = await agentTurn(u.id)
  m.done()
  assert.equal(r.sent, 1)
  const shown = m.shown()
  assert.ok(shown.includes(NEWS), 'the first reply is given what was noticed')
  assert.match(shown, /Held since then: they have not heard this yet/, 'and told it is still news to them')
  const happened = shown.slice(shown.indexOf('## What just happened'))
  assert.ok(happened.indexOf(NEWS) >= 0 && happened.indexOf(NEWS) < happened.indexOf('Hey Impulse!'), 'shown with their message, in the order it happened')
  assert.match(shown, /## This is your first conversation with them/)
  assert.match(shown, /already connected Google/, 'it is not asked to suggest connecting Google again')
  assert.doesNotMatch(shown, /suggest connecting their email and calendar/)
  assert.deepEqual(wa.transcript(PHONE), ["Hi Sam, I'm Impulse. One thing from your inbox: your Airtel bill of Rs 1,499 is due on the 8th. I can pay it for you."])
  assert.deepEqual(await pendingKinds(u.id), [], 'the news is used up with that reply')

  // It is not told again on the next message.
  await handleInbound(hello('yes please'), deps)
  const m2 = new ScriptedModel([{ calls: [say('On it.'), end] }]).install()
  await agentTurn(u.id)
  m2.done()
  assert.ok(!m2.shown().includes('have not heard this'))
})

test('linking Telegram from "Say hi" (its /start) counts as their first message, and its reply carries the news', opts, async () => {
  const u = await newPerson()
  await connectGoogle(u.id)
  new ScriptedModel([{ calls: [say('Your Airtel bill is due on the 8th.'), end] }]).install()
  await agentTurn(u.id)
  uninstall()
  assert.deepEqual(await pendingKinds(u.id), ['connection'])

  const { token } = await createLink(u.id, 'connect_telegram')
  await handleInbound({ id: `fn${++n}`, channel: 'telegram', from: 'tg-461', threadId: 'tg-461', at: new Date(), kind: 'text', text: `/start ${token}` } as Inbound, deps)
  assert.deepEqual(tg.transcript('tg-461'), ["You're connected. Text me here any time."])
  const m = new ScriptedModel([{ calls: [say("I'm Impulse. One thing from your inbox: your Airtel bill of Rs 1,499 is due on the 8th."), end] }]).install()
  await agentTurn(u.id)
  m.done()
  assert.ok(m.shown().includes(NEWS))
  assert.match(m.shown(), /Held since then: they have not heard this yet/)
  assert.equal(tg.transcript('tg-461').at(-1), "I'm Impulse. One thing from your inbox: your Airtel bill of Rs 1,499 is due on the 8th.")
  assert.deepEqual(await pendingKinds(u.id), [])
})

test('a person who has already written gets the news at once, as before, and is not told it was held', opts, async () => {
  // They write first; observe() finishes after Impulse has greeted them.
  const u = await newPerson()
  await handleInbound(hello(), deps)
  const m1 = new ScriptedModel([{ calls: [say("Hi Sam, I'm Impulse."), end] }]).install()
  await agentTurn(u.id)
  m1.done()
  await connectGoogle(u.id)
  const m2 = new ScriptedModel([{ calls: [say('Your Airtel bill of Rs 1,499 is due on the 8th. I can pay it for you.'), end] }]).install()
  const r = await agentTurn(u.id)
  m2.done()
  assert.equal(r.sent, 1)
  assert.ok(m2.shown().includes(NEWS))
  assert.ok(!m2.shown().includes('have not heard this'))
  assert.deepEqual(wa.transcript(PHONE).at(-1), 'Your Airtel bill of Rs 1,499 is due on the 8th. I can pay it for you.')
  assert.deepEqual(await pendingKinds(u.id), [])
})

test('news held more than 7 days is dropped, not told; news held less is still told', opts, async () => {
  const u = await newPerson()
  const OLD = 'Most useful now: your flight to Goa on 20 Nov needs web check-in.'
  const old = await connectGoogle(u.id, OLD)
  await q(`UPDATE events SET created_at = now() - interval '8 days' WHERE id = $1`, [old])
  const recent = await connectGoogle(u.id, NEWS)
  await q(`UPDATE events SET created_at = now() - interval '6 days' WHERE id = $1`, [recent])

  await handleInbound(hello(), deps)
  const m = new ScriptedModel([{ calls: [say("Hi Sam, I'm Impulse. Your Airtel bill is due on the 8th."), end] }]).install()
  await agentTurn(u.id)
  m.done()
  assert.ok(!m.shown().includes(OLD), 'stale news is worse than none')
  assert.ok(m.shown().includes(NEWS))
  assert.deepEqual(await pendingKinds(u.id), [], 'both are used up: one told, one dropped')
})

test('a send with no channel at all says so: no_channel, not whatsapp_window', opts, async () => {
  const u = await newPerson()
  const r = await sendToUser(u, { kind: 'text', text: 'Hello' }, { origin: 'reply' })
  assert.deepEqual([r.sent, r.blocked?.ok === false && r.blocked.reason], [false, 'no_channel'])
  // The agent's own tool reads the same name back.
  const tool = mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'send_message')!
  assert.match(String(await tool.run({ text: 'Hello' })), /^Not sent: no_channel\./)
  // A WhatsApp number they have not written from yet is a real closed window, and keeps that name.
  await identities.upsert(u.id, 'whatsapp', PHONE)
  const wr = await sendToUser(u, { kind: 'text', text: 'Hello' }, { origin: 'reply' })
  assert.deepEqual([wr.sent, wr.blocked?.ok === false && wr.blocked.reason], [false, 'whatsapp_window'])
  assert.equal(wa.sent.length, 0)
})
