// Impulse's text line (Linq) reaches an iPhone as iMessage and every other phone as SMS or RCS. The agent was told
// only "imessage", so it wrote "I'm here on iMessage" to someone on Android (the owner's report, 2026-12-11). How a
// person's texts arrive is kept from each one, and the line is named to the agent by it.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { buildContext, lineName } from '../src/agent/context.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const line = new FakeChannel('imessage')
const wa = new FakeChannel('whatsapp')
const deps = { channel: () => line }
const PHONE = '+919800000801'

before(() => {
  process.env.IMPULSE_TYPING_DELAY = '0'
  process.env.IMPULSE_DEBOUNCE_MS = '0'
  process.env.IMPULSE_LIMITS = '0'
})
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  setChannels({ get: (k) => (k === 'imessage' ? line : k === 'whatsapp' ? wa : undefined) })
})
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function person(): Promise<User> {
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'line1@mail.impulse.you' })
  await users.update(u.id, { name: 'Dipali Shah' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  await identities.upsert(u.id, 'imessage', PHONE, { agentAddr: 'chat-1' })
  return (await users.byId(u.id))!
}
let n = 0
const texts = (service: 'iMessage' | 'SMS' | 'RCS' | undefined, text = 'Hiii') => handleInbound({ id: `linq-${++n}`, channel: 'imessage', from: PHONE, threadId: 'chat-1', at: new Date(), kind: 'text', text, ...(service ? { service } : {}) }, deps)
const shown = async (u: User) => buildContext((await users.byId(u.id))!, await events.pending(u.id))

test('the line is named by how their texts arrive', () => {
  assert.equal(lineName('imessage', 'iMessage'), 'iMessage')
  assert.equal(lineName('imessage', 'SMS'), 'text message (SMS)')
  assert.equal(lineName('imessage', 'RCS'), 'text message (RCS)')
  // Not known yet (someone who has not texted since this was kept): a name that is true either way.
  assert.equal(lineName('imessage', undefined), 'text message')
  assert.equal(lineName('whatsapp', 'SMS'), 'whatsapp')
})

test('someone who texts from a phone without iMessage is never told the line is iMessage', opts, async () => {
  const u = await person()
  await texts('SMS')
  const [row] = await q<{ service: string }>(`SELECT meta->>'service' AS service FROM messages WHERE user_id = $1 AND direction = 'in'`, [u.id])
  assert.equal(row!.service, 'SMS')
  const c = await shown(u)
  assert.match(c, /The person wrote on text message \(SMS\)/)
  assert.match(c, /Reachable on: [^\n]*text message \(SMS\)/)
  assert.match(c, /Their texts reach you as SMS, from a phone that is not on iMessage: call it text messages, never iMessage/)
  assert.match(c, /Reactions, message effects and voice memos do not reach them there/)
  // Nowhere else is iMessage named to the agent: only the sentence that says it is not, and what its tools call the line.
  assert.match(c, /In your tools that line is still named imessage\./)
  const rest = c.replace('In your tools that line is still named imessage.', '').replace('from a phone that is not on iMessage: call it text messages, never iMessage', '')
  assert.deepEqual(rest.split('\n').filter((l) => /imessage/i.test(l)).map((l) => l.slice(Math.max(0, l.search(/imessage/i) - 80), l.search(/imessage/i) + 60)), [])
})

test('someone on an iPhone still has it named iMessage, and a change of phone is followed', opts, async () => {
  const u = await person()
  await texts('iMessage')
  let c = await shown(u)
  assert.match(c, /The person wrote on iMessage/)
  assert.match(c, /Reachable on: [^\n]*iMessage/)
  assert.doesNotMatch(c, /never iMessage/)
  // They move to another phone: the newest text decides.
  await texts('RCS', 'new phone')
  c = await shown(u)
  assert.match(c, /Reachable on: [^\n]*text message \(RCS\)/)
  assert.match(c, /Their texts reach you as RCS/)
})
