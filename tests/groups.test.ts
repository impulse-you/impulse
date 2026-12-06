import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, orm, q } from '../src/db/pool.ts'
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

test('the first time, a member\'s own agent asks them whether the group may reach it; after a no it is not asked (R11.3, R11.4, as Instinct)', opts, async () => {
  const u = await member('+15550003001')
  await handleGroupEvent(say('+15550003001', 'hi'))
  await handleGroupEvent(say('+15550003002', 'free Saturday?'))
  const g = (await groupByExternal('imessage', 'chatG'))!
  const ask = groupTools(g, { ended: false, sent: 0 }).find((x) => x.name === 'ask_member_agent')!
  await events.take(u.id)
  assert.match(String(await ask.run({ member: '+15550003001', request: 'free Saturday?' })), /first time/)
  const [first] = await events.take(u.id)
  assert.equal((first!.payload as { firstTime?: boolean }).firstTime, true)
  const { describeEvent } = await import('../src/agent/context.ts')
  assert.match(describeEvent(first!, 'UTC'), /ask once whether the group .+ may reach you/)
  // They say no: the group is told, and it does not ask again.
  const { declineGroup } = await import('../src/groups/groups.ts')
  await declineGroup((await users.byId(u.id))!, g.id)
  const said = await orm().select().from(t.messages).where(eq(t.messages.kind, 'member_agent'))
  assert.match(said[0]!.body!, /would rather not have this group reach their Impulse/)
  assert.match(String(await ask.run({ member: '+15550003001', request: 'free Saturday?' })), /turned off this group/)
  // Turned back on under Connections: asked without the first-time question.
  await setGroupTrust(u.id, g.id, true)
  await events.take(u.id)
  assert.match(String(await ask.run({ member: '+15550003001', request: 'free Saturday?' })), /^Asked;/)
  const [ev] = await events.take(u.id)
  assert.equal(ev!.kind, 'group_request')
  assert.equal((ev!.payload as { firstTime?: boolean }).firstTime, undefined)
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
  assert.deepEqual(ms.map((m) => m.trusted), [false, false], 'their Impulse asks them first')
  const ask = groupTools(g!, { ended: false, sent: 0 }).find((x) => x.name === 'ask_member_agent')!
  await events.take(b.id)
  assert.match(String(await ask.run({ member: 'Dipali', request: 'free tomorrow evening?' })), /Asked/)
  const [ev] = await events.take(b.id)
  assert.equal(ev!.kind, 'group_request')
  assert.equal((ev!.payload as { firstTime?: boolean }).firstTime, true)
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
  // Vivek made the group a minute before Dipali joined, so the two never join in the same millisecond.
  await orm().update(t.groupMembers).set({ joinedAt: new Date(Date.now() - 60_000) }).where(eq(t.groupMembers.userId, a.id))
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
  assert.equal((pa as { firstTime?: boolean }).firstTime, undefined, 'asking is their yes to connecting')
  const [ma] = await orm().select().from(t.groupMembers).where(eq(t.groupMembers.userId, a.id))
  assert.equal(ma!.trusted, true)
  assert.equal(pb.own, undefined, 'not the asker')
  assert.equal((pb as { firstTime?: boolean }).firstTime, true)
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
  await setGroupTrust(b.id, g!.id, true)
  await answerGroup((await users.byId(b.id))!, g!.id, new Date().toISOString(), 'Free after 6')
  assert.doesNotMatch(await groupContext(g!), /Dipali's Impulse \(asked/)
})

test('the group gets a picture and a name for the plan, and a member\'s own "book it" is their yes to doing it (as Instinct)', opts, async () => {
  const { createGroup } = await import('../src/web/chat.ts')
  const { describeEvent } = await import('../src/agent/context.ts')
  const { emojiImage, GROUP_SYSTEM } = await import('../src/groups/groups.ts')
  const a = await users.create('+15550006001', { status: 'active', agentEmail: 'a6001@mail.impulse.you' })
  await orm().update(t.users).set({ name: 'Alex M' }).where(eq(t.users.id, a.id))
  a.name = 'Alex M'
  const g0 = await createGroup(a, 'Weekend')
  const [g] = await orm().select().from(t.groups).where(eq(t.groups.id, g0.id))
  const tools = groupTools(g!, { ended: false, sent: 0 })
  const pic = tools.find((x) => x.name === 'set_group_picture')!
  assert.equal(await pic.run({ emoji: 'hike' }), 'Give one emoji.')
  assert.equal(await pic.run({ emoji: '🥾🌲' }), 'Give one emoji.')
  assert.equal(await pic.run({ emoji: '🥾' }), 'Set.')
  await tools.find((x) => x.name === 'name_group')!.run({ name: 'Saturday hike' })
  const [named] = await orm().select().from(t.groups).where(eq(t.groups.id, g0.id))
  assert.deepEqual([named!.name, named!.picture], ['Saturday hike', '🥾'])
  assert.match(emojiImage('🥾'), /\/1f97e\.png$/)
  assert.match(emojiImage('🏖️'), /\/1f3d6\.png$/)
  assert.match(GROUP_SYSTEM, /send the plan/)
  // "Book it" from Alex: their Impulse is asked with their words, and told that is the go-ahead.
  await orm().insert(t.messages).values({ groupId: g0.id, channel: 'app', direction: 'in', kind: 'text', body: 'Book it', meta: { from: a.id } })
  await events.take(a.id)
  await tools.find((x) => x.name === 'ask_member_agent')!.run({ member: 'Alex', request: 'Book the SUV for four on Saturday, $84 for the day' })
  const [ev] = await events.take(a.id)
  assert.equal((ev!.payload as { own?: string }).own, 'Book it')
  const told = describeEvent(ev!, 'UTC')
  assert.match(told, /that is their yes to doing it/)
  assert.match(told, /request_purchase_approval as always/)
})

test('a group sets a time for itself: it comes as a turn in that group with what was set, and any member can list and cancel it (as Instinct)', opts, async () => {
  const { groupContext } = await import('../src/groups/groups.ts')
  const { fireSchedules } = await import('../src/worker.ts')
  const { schedules } = await import('../src/db/repo.ts')
  const u = await member('+15550003001')
  await orm().update(t.users).set({ timeZone: 'Asia/Kolkata' }).where(eq(t.users.id, u.id))
  // Someone who does not use Impulse asks; the time is kept under the member who does, in their time zone.
  await handleGroupEvent(say('+15550003001', 'shall we go to the Coldplay show?'))
  await handleGroupEvent(say('+15550003002', 'tickets go on sale Friday 10am, remind us'))
  const g = (await groupByExternal('imessage', 'chatG'))!
  const tools = Object.fromEntries(groupTools(g, { ended: false, sent: 0 }).map((x) => [x.name, x]))
  const set = String(await tools.schedule_group!.run({ title: 'Ticket sale', instructions: 'Tickets are on sale now. Tell the group and offer to have a member\'s Impulse buy them.', at: '2030-01-04 10:00' }))
  assert.match(set, /^Set \(id [\w-]+\) for .*Asia\/Kolkata/)
  const id = set.match(/id ([\w-]+)/)![1]!
  assert.match(String(await tools.schedule_group!.run({ title: 'x', instructions: 'y', cron: '* * * * *' })), /once an hour at most/)
  assert.match(String(await tools.schedule_group!.run({ title: 'x', instructions: 'y', at: '2001-01-01 10:00' })), /has passed/)
  assert.match(String(await tools.schedule_group!.run({ title: 'x', instructions: 'y', cron: '0 9 30 2 *' })), /never comes/, 'a time that never comes is refused, with the reason')
  assert.match(String(await tools.list_group_schedules!.run({})), /Ticket sale/)
  // It is the group's, not the member's: their own Impulse neither lists it nor is woken by it, and Settings does
  // not show it among their reminders. Their data export has it, named for what it is.
  assert.deepEqual(await schedules.active(u.id), [])
  const { listSchedules } = await import('../src/schedule/list.ts')
  assert.deepEqual(await listSchedules((await users.byId(u.id))!), [])
  const { exportOf } = await import('./helpers/export.ts')
  const kept = (await exportOf(u.id)).table('lists/reminders-and-routines.csv').rows.find((r) => r.Reminder === 'Ticket sale (group chat time)')
  assert.deepEqual([kept?.['When it goes off'], kept?.['Where it stands']], [kept?.['When it goes off'], 'Waiting to go off'], 'only in their export')
  assert.match(kept!['When it goes off'], /^Once, on 2030-01-04 /)
  assert.match(kept!['What Impulse does'], /^Tickets are on sale now\./)
  await orm().delete(t.jobs)
  await events.take(u.id)
  await fireSchedules(new Date('2030-01-04T05:00:00Z'))
  const turns = await orm().select().from(t.jobs).where(eq(t.jobs.kind, 'group_turn'))
  assert.equal(turns.length, 1, 'one turn in that group')
  const due = (turns[0]!.payload as { groupId: string; due?: { scheduleId: string; title: string; instructions: string } })
  assert.deepEqual([due.groupId, due.due?.scheduleId, due.due?.title], [g.id, id, 'Ticket sale'])
  assert.deepEqual(await events.take(u.id), [], 'no word to the member it is kept under')
  assert.match(await groupContext(g, due.due), /## Due now\n[\s\S]*Ticket sale[\s\S]*Tickets are on sale now/)
  assert.doesNotMatch(String(await tools.list_group_schedules!.run({})), /Ticket sale/, 'a time set once is gone once it has come')
  // Any member can have one cancelled; a time of another group's, or a member's own reminder, is not this group's.
  const { schedules: s } = await import('../src/db/repo.ts')
  const own = await s.add({ userId: u.id, kind: 'reminder', title: 'Dentist', cron: null, nextRunAt: new Date(Date.now() + 86400_000), instructions: 'dentist at 5' })
  assert.match(String(await tools.cancel_group_schedule!.run({ id: own })), /No time with that id/)
  const other = String(await tools.schedule_group!.run({ title: 'Rent', instructions: 'Remind everyone rent is due.', cron: '0 9 1 * *' }))
  assert.match(other, /^Set .*then again on "0 9 1 \* \*"/)
  assert.match(String(await tools.list_group_schedules!.run({})), /Rent.*repeats/)
  const rent = other.match(/id ([\w-]+)/)![1]!
  assert.equal(await tools.cancel_group_schedule!.run({ id: rent }), 'Cancelled.')
  assert.match(String(await tools.list_group_schedules!.run({})), /Nothing is set/)
  assert.equal((await s.active(u.id)).length, 1, 'their own reminder stays')
})

test('a group time is not kept when nobody in it uses Impulse, and its turn counts against the group\'s daily turns', opts, async () => {
  await handleGroupEvent(say('+15550003009', 'remind us Friday'))
  const g = (await groupByExternal('imessage', 'chatG'))!
  const tools = Object.fromEntries(groupTools(g, { ended: false, sent: 0 }).map((x) => [x.name, x]))
  assert.match(String(await tools.schedule_group!.run({ title: 'x', instructions: 'y', at: '2030-01-04 10:00' })), /Nobody in this group uses Impulse/)
  const u = await member('+15550003001')
  await handleGroupEvent(say('+15550003001', 'I do'))
  assert.match(String(await tools.schedule_group!.run({ title: 'Friday', instructions: 'Remind the group.', at: '2030-01-04 10:00' })), /^Set/)
  const saved = { limits: process.env.IMPULSE_LIMITS, turns: process.env.IMPULSE_GROUP_TURNS_PER_DAY }
  delete process.env.IMPULSE_LIMITS
  process.env.IMPULSE_GROUP_TURNS_PER_DAY = '1'
  try {
    // The group has had its one turn for the day.
    const { allow, used, windows } = await import('../src/safety/limits.ts')
    await allow(`group:${g.id}`, 1, windows.DAY)
    await orm().delete(t.jobs)
    const { fireSchedules } = await import('../src/worker.ts')
    await fireSchedules(new Date('2030-01-05T00:00:00Z'))
    // Past the group's ceiling the time is not dropped: its turn waits for the group's day to reopen.
    assert.equal((await orm().select().from(t.jobs).where(eq(t.jobs.kind, 'group_turn'))).length, 0, 'no turn now, so the group does not show its Impulse typing')
    const waiting = await orm().select().from(t.jobs).where(eq(t.jobs.kind, 'group_due_wait'))
    assert.equal(waiting.length, 1, 'it waits')
    assert.ok(waiting[0]!.runAt.getTime() > Date.now() + 23 * 3600_000, 'not before the ceiling allows it')
    const w = waiting[0]!.payload as { groupId: string; due?: { title: string; dueAt?: string } }
    assert.deepEqual([w.groupId, w.due?.title, w.due?.dueAt], [g.id, 'Friday', '2030-01-04T10:00:00.000Z'])
    assert.deepEqual(await events.take(u.id), [])
    const { dueInGroup, groupContext } = await import('../src/groups/groups.ts')
    // Still over the ceiling when it comes round (the group used its turns again): it waits again.
    await orm().delete(t.jobs)
    await dueInGroup(g.id, w.due as never)
    assert.deepEqual((await orm().select().from(t.jobs)).map((j) => j.kind), ['group_due_wait'])
    // Once the day reopens it is the group's turn, counted in the new day, and told it comes late.
    await orm().delete(t.jobs)
    await q(`UPDATE limits SET reset_at = now() - interval '1 second' WHERE key = $1`, [`group:${g.id}`])
    await dueInGroup(g.id, w.due as never)
    const turn = await orm().select().from(t.jobs).where(eq(t.jobs.kind, 'group_turn'))
    assert.deepEqual(turn.map((j) => (j.payload as { due?: { title: string } }).due?.title), ['Friday'])
    assert.equal((await orm().select().from(t.jobs).where(eq(t.jobs.kind, 'group_due_wait'))).length, 0)
    assert.equal(await used(`group:${g.id}`), 1)
    const hoursAgo = (h: number) => ({ ...w.due, dueAt: new Date(Date.now() - h * 3600_000).toISOString() }) as never
    assert.match(await groupContext(g, hoursAgo(3)), /## Due now\n[\s\S]*Friday[\s\S]*This comes late: it was due 3 hours ago\. If you tell them about it, say so/)
    assert.doesNotMatch(await groupContext(g, hoursAgo(0.05)), /late/, 'a few minutes behind is on time')
  } finally {
    for (const [k, v] of [['IMPULSE_LIMITS', saved.limits], ['IMPULSE_GROUP_TURNS_PER_DAY', saved.turns]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
})
