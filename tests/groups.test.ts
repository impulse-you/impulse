import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, orm } from '../src/db/pool.ts'
import * as t from '../src/db/schema.ts'
import { events, identities, users } from '../src/db/repo.ts'
import { answerGroup, groupByExternal, groupTools, handleGroupEvent, setGroupTrust } from '../src/groups/groups.ts'
import type { Inbound } from '../src/gateway/types.ts'
import { eq } from 'drizzle-orm'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

let n = 0
const say = (from: string, text: string): Inbound => ({ id: `g${++n}`, channel: 'imessage', from, threadId: 'chatG', groupId: 'chatG', at: new Date(), kind: 'text', text })

async function member(phone: string) {
  const u = await users.create(phone, { status: 'active', agentEmail: `${phone.slice(-6)}@mail.impulse.you` })
  await identities.upsert(u.id, 'imessage', phone)
  return u
}

test('a group message creates the group, links Impulse users among members, and queues one group turn (R11.1)', opts, async () => {
  const u = await member('+15550003001')
  await handleGroupEvent(say('+15550003001', 'trip to Goa in March?'))
  await handleGroupEvent(say('+15550003002', 'in!'))
  const g = (await groupByExternal('imessage', 'chatG'))!
  const ms = await orm().select().from(t.groupMembers).where(eq(t.groupMembers.groupId, g.id))
  assert.deepEqual(ms.map((m) => [m.externalId, m.userId]).sort(), [['+15550003001', u.id], ['+15550003002', null]])
  const turns = await orm().select().from(t.jobs).where(eq(t.jobs.kind, 'group_turn'))
  assert.equal(turns.length, 1, 'one pending turn for both messages')
})

test('the group agent has no account tools (R11.2)', opts, async () => {
  await handleGroupEvent(say('+15550003001', 'hi'))
  const g = (await groupByExternal('imessage', 'chatG'))!
  const names = groupTools(g, { ended: false, sent: 0 }).map((x) => x.name)
  for (const forbidden of ['gmail_search', 'calendar_events', 'fill_from_vault', 'start_task', 'browser_open', 'recall']) assert.ok(!names.includes(forbidden), forbidden)
})

test('it reaches a member\'s own agent only if they trust the group (R11.3, R11.4)', opts, async () => {
  const u = await member('+15550003001')
  await handleGroupEvent(say('+15550003001', 'hi'))
  const g = (await groupByExternal('imessage', 'chatG'))!
  const ask = groupTools(g, { ended: false, sent: 0 }).find((x) => x.name === 'ask_member_agent')!
  assert.match(String(await ask.run({ member: '+15550003001', request: 'free Saturday?' })), /turned off this group/)
  await setGroupTrust(u.id, g.id, true)
  await events.take(u.id)
  assert.match(String(await ask.run({ member: '+15550003001', request: 'free Saturday?' })), /Asked/)
  const [ev] = await events.take(u.id)
  assert.equal(ev!.kind, 'group_request')
})

test('after someone joins, a member agent\'s earlier yes is held until its owner says yes again (R11.6)', opts, async () => {
  const u = await member('+15550003001')
  await handleGroupEvent(say('+15550003001', 'hi'))
  const g = (await groupByExternal('imessage', 'chatG'))!
  await setGroupTrust(u.id, g.id, true)
  const askedAt = new Date(Date.now() - 60_000).toISOString()
  await handleGroupEvent({ id: 'j1', channel: 'imessage', from: '+15550009999', threadId: 'chatG', groupId: 'chatG', at: new Date(), kind: 'member_joined', member: '+15550009999' })
  await assert.rejects(answerGroup((await users.byId(u.id))!, g.id, askedAt, 'Free after 7'), /joined/)
  await answerGroup((await users.byId(u.id))!, g.id, new Date().toISOString(), 'Free after 7')
})

test('in an app group, members made or joined in the app are reached by their first name (owner, 2026-12-03)', opts, async () => {
  const { createGroup, joinGroup } = await import('../src/web/chat.ts')
  const a = await users.create('+15550004001', { status: 'active', agentEmail: 'a4001@mail.impulse.you' })
  const b = await users.create('+15550004002', { status: 'active', agentEmail: 'a4002@mail.impulse.you' })
  await orm().update(t.users).set({ name: 'Vivek K' }).where(eq(t.users.id, a.id))
  await orm().update(t.users).set({ name: 'Dipali K' }).where(eq(t.users.id, b.id))
  a.name = 'Vivek K'
  b.name = 'Dipali K'
  const g0 = await createGroup(a, 'Plans')
  await joinGroup(b, g0.externalId)
  const [g] = await orm().select().from(t.groups).where(eq(t.groups.id, g0.id))
  const ms = await orm().select().from(t.groupMembers).where(eq(t.groupMembers.groupId, g!.id))
  assert.deepEqual(ms.map((m) => m.trusted), [true, true], 'trusted from the start')
  const ask = groupTools(g!, { ended: false, sent: 0 }).find((x) => x.name === 'ask_member_agent')!
  await events.take(b.id)
  assert.match(String(await ask.run({ member: 'Dipali', request: 'free tomorrow evening?' })), /Asked/)
  const [ev] = await events.take(b.id)
  assert.equal(ev!.kind, 'group_request')
  assert.match(String(await ask.run({ member: 'Ria', request: 'free?' })), /No member called Ria/)
  await setGroupTrust(b.id, g!.id, false)
  assert.match(String(await ask.run({ member: 'dipali', request: 'free?' })), /turned off this group/)
})
