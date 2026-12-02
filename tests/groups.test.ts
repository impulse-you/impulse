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

test('an app group: today for each member, a request carries the app, who asked and when they last wrote, and a look back is queued (#232)', opts, async () => {
  const { createGroup, joinGroup } = await import('../src/web/chat.ts')
  const { groupContext } = await import('../src/groups/groups.ts')
  const { describeEvent } = await import('../src/agent/context.ts')
  const a = await users.create('+15550005001', { status: 'active', agentEmail: 'a5001@mail.impulse.you', timeZone: 'Asia/Kolkata' })
  const b = await users.create('+15550005002', { status: 'active', agentEmail: 'a5002@mail.impulse.you', timeZone: 'Asia/Kolkata' })
  await orm().update(t.users).set({ name: 'Vivek K' }).where(eq(t.users.id, a.id))
  await orm().update(t.users).set({ name: 'Dipali K' }).where(eq(t.users.id, b.id))
  a.name = 'Vivek K'
  b.name = 'Dipali K'
  const g0 = await createGroup(a, 'Plans')
  await joinGroup(b, g0.externalId)
  // Vivek asks; Dipali wrote a little earlier.
  await orm().insert(t.messages).values({ groupId: g0.id, channel: 'app', direction: 'in', kind: 'text', body: 'Hi', meta: { from: b.id }, createdAt: new Date(Date.now() - 3 * 60_000) })
  await orm().insert(t.messages).values({ groupId: g0.id, channel: 'app', direction: 'in', kind: 'text', body: 'When can we meet tomorrow?', meta: { from: a.id } })
  const [g] = await orm().select().from(t.groups).where(eq(t.groups.id, g0.id))
  const ask = groupTools(g!, { ended: false, sent: 0 }).find((x) => x.name === 'ask_member_agent')!
  await events.take(a.id)
  await events.take(b.id)
  await ask.run({ member: 'Vivek', request: 'free tomorrow evening?' })
  await ask.run({ member: 'Dipali', request: 'free tomorrow evening?' })
  const [ea] = await events.take(a.id)
  const [eb] = await events.take(b.id)
  const pa = ea!.payload as { channel?: string; own?: string }
  const pb = eb!.payload as { channel?: string; own?: string; lastInGroupAt?: string }
  assert.equal(pa.channel, 'app')
  assert.equal(pa.own, 'When can we meet tomorrow?', 'the asker is known')
  assert.equal(pb.own, undefined, 'not the asker')
  assert.ok(pb.lastInGroupAt, 'when Dipali last wrote')
  // What each member's Impulse is told.
  assert.match(describeEvent(ea!, 'Asia/Kolkata'), /no second yes is needed/)
  assert.match(describeEvent(eb!, 'Asia/Kolkata'), /one concrete suggestion/)
  assert.match(describeEvent(eb!, 'Asia/Kolkata'), /wrote in this group 3 minutes ago/)
  assert.match(describeEvent(eb!, 'Asia/Kolkata'), /never with a message to another person's Impulse/)
  // One look back, 30 minutes on, and it does not stop the group's next turn now.
  const later = await orm().select().from(t.jobs).where(eq(t.jobs.kind, 'group_turn'))
  assert.equal(later.filter((j) => j.runAt.getTime() > Date.now() + 20 * 60_000).length, 1)
  // The group's own context: today for them, and who has not answered.
  const ctx = await groupContext(g!)
  assert.match(ctx, /## Now\n.+ for Vivek and Dipali \(Asia\/Kolkata\)/)
  assert.match(ctx, /## Waiting for an answer from\n.*Vivek's Impulse/)
  await answerGroup((await users.byId(b.id))!, g!.id, new Date().toISOString(), 'Free after 6')
  assert.doesNotMatch(await groupContext(g!), /Dipali's Impulse \(asked/)
})
