// "Read 3:18 am" under the person's last message in the Android app (issue #348): the moment Impulse first took
// the message up. It is kept once, on the message, when a turn starts on it, so the line says the same time
// while Impulse is still working, after it has answered, and on another phone. A later turn that sees the same
// message again (a retry) does not move it, and nobody is shown a read time on a message Impulse has not started on.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, messages, users } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { history } from '../src/web/chat.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const app = new FakeChannel('app')

before(() => {
  process.env.IMPULSE_TYPING_DELAY = '0'
  process.env.IMPULSE_LIMITS = '0'
})
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  app.sent.length = 0
  setChannels({ get: (k) => (k === 'app' ? app : undefined) })
})
afterEach(() => uninstall())
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function person() {
  const u = await users.create('+12025550190', { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: 'read@mail.impulse.you' })
  await q(`UPDATE users SET name = 'Asha Rao', email = 'asha@example.com', app_seen_at = now() WHERE id = $1`, [u.id])
  await identities.upsert(u.id, 'app', u.id)
  return (await users.byId(u.id))!
}
/** A message written in the app, stored and told to the agent as web/chat.ts and gateway/inbound.ts do. */
async function wrote(userId: string, text: string) {
  const providerId = `${userId}:${crypto.randomUUID()}`
  await messages.put({ userId, channel: 'app', direction: 'in', providerId, kind: 'text', body: text })
  await events.add(userId, 'message', { channel: 'app', providerId, kind: 'text', text })
  return providerId
}
const mine = async (userId: string) => (await history(userId)).items.filter((i) => i.from === 'me')

test('a message has no read time until Impulse starts on it, then keeps the time the turn began', opts, async () => {
  const u = await person()
  await wrote(u.id, 'Find me a dentist near home')
  assert.equal((await mine(u.id))[0]!.readAt, undefined)

  const started = new Date()
  new ScriptedModel([{ calls: [{ name: 'send_message', input: { text: 'On it.' } }, { name: 'end_turn' }] }]).install()
  await agentTurn(u.id)
  const [m] = await mine(u.id)
  assert.ok(m!.readAt, 'the time is kept on the message')
  const at = new Date(m!.readAt!).getTime()
  assert.ok(at >= started.getTime() - 1000 && at <= Date.now(), 'when the turn took it up')
  // Impulse's own messages carry none: the line is about what the person sent.
  assert.equal((await history(u.id)).items.find((i) => i.from === 'impulse')!.readAt, undefined)
})

test('the time is set once: taking the same message up again does not move it, and only the named messages get it', opts, async () => {
  const u = await person()
  const first = await wrote(u.id, 'One')
  const second = await wrote(u.id, 'Two')
  const t1 = new Date('2026-12-11T03:18:00.000Z')
  await messages.taken(u.id, [first], t1)
  await messages.taken(u.id, [first, second], new Date('2026-12-11T03:25:00.000Z'))
  const list = await mine(u.id)
  assert.equal(list.find((i) => i.text === 'One')!.readAt, t1.toISOString())
  assert.equal(list.find((i) => i.text === 'Two')!.readAt, '2026-12-11T03:25:00.000Z')
  // Another person's message with the same id is not touched: the write is theirs alone.
  const other = await users.create('+12025550191', { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: 'other@mail.impulse.you' })
  await messages.put({ userId: other.id, channel: 'app', direction: 'in', providerId: 'shared-id', kind: 'text', body: 'Theirs' })
  await messages.taken(u.id, ['shared-id'], t1)
  assert.equal((await mine(other.id))[0]!.readAt, undefined)
  // Nothing named, nothing written.
  await messages.taken(u.id, [], t1)
})

test('a message on WhatsApp gets no read time from here: that app shows its own', opts, async () => {
  const u = await person()
  const wa = new FakeChannel('whatsapp')
  setChannels({ get: (k) => (k === 'app' ? app : k === 'whatsapp' ? wa : undefined) })
  await identities.upsert(u.id, 'whatsapp', u.phone)
  await messages.put({ userId: u.id, channel: 'whatsapp', direction: 'in', providerId: 'wamid.1', kind: 'text', body: 'Hello' })
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'wamid.1', kind: 'text', text: 'Hello' })
  new ScriptedModel([{ calls: [{ name: 'send_message', input: { text: 'Hi.' } }, { name: 'end_turn' }] }]).install()
  await agentTurn(u.id)
  assert.equal((await mine(u.id))[0]!.readAt, undefined)
})
