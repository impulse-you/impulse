import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { events, identities, users, type User } from '../src/db/repo.ts'
import { TRUSTED_ACCESS, accept, canTalk, claimPendingRequests, contacts, introFor, messageAgent, noticeGrantUse, reportProbe, requestConnection, setGrant, setStatus, sharedWith } from '../src/people/people.ts'
import { allMainTools } from '../src/agent/turn.ts'
import '../src/routes.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { memory } from '../src/db/repo.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
before(() => setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) }))
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  wa.sent.length = 0
})
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

let n = 0
async function person(name: string): Promise<User> {
  const phone = `+9198000001${String(++n).padStart(2, '0')}`
  const u = await users.create(phone, { status: 'active', agentEmail: `p${n}xxxx@mail.impulse.you` })
  await users.update(u.id, { name })
  await identities.upsert(u.id, 'whatsapp', phone)
  return (await users.byId(u.id))!
}
const kinds = async (u: User) => (await events.take(u.id)).map((e) => e.kind)

test('a request reaches the other person\'s agent, says whether they know the number, and links both ways on accept (R10.1, R10.2)', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Vikram Rao')
  await memory.add(b.id, 'person', 'Asha is my wife', 'Asha (wife)')
  const r = await requestConnection(a, b.phone)
  assert.equal(r.status, 'sent')
  const [ev] = await events.take(b.id)
  assert.equal(ev!.kind, 'connection_request')
  assert.equal((ev!.payload as { known: boolean }).known, true)
  assert.equal(await canTalk(a, b), false, 'no talking before acceptance')
  await assert.rejects(messageAgent(a, b, 'hi'), /not connected/)
  await accept(b, r.connectionId!)
  assert.equal(await canTalk(a, b), true)
  assert.deepEqual(await kinds(a), ['connection_accepted'])
  const [cb] = await contacts(b)
  assert.equal(cb!.status, 'active')
  // Trusted contacts can coordinate from the start, without either being asked what the other may see.
  assert.equal(cb!.myGrant, TRUSTED_ACCESS.text)
  assert.equal(cb!.theirGrant, TRUSTED_ACCESS.text, 'both ways')
  // What Instinct gives a trusted contact: the basics for settling a plan, as answers, while coordinating.
  for (const must of [/^Only while the two of them are coordinating something, and as answers, never the records themselves/, /whether they are free or busy \(not what is on the calendar, nor why\)/, /timing preferences/, /how far they will travel/, /dietary needs and food preferences/, /activities they enjoy/, /finding times and handling invitations/]) assert.match(TRUSTED_ACCESS.text, must)
  for (const must of [/May not see: event titles or details, their location, messages, mail, documents or files, budgets, payments, bank or card details, logins, or anything about their work or business/, /May not agree to a plan, book or pay for anything/]) assert.match(TRUSTED_ACCESS.text, must)
  assert.doesNotMatch(TRUSTED_ACCESS.text, /trip plans|shopping lists/)
  assert.deepEqual(TRUSTED_ACCESS.categories, ['free_busy', 'timing_preferences', 'areas', 'food', 'activities', 'logistics'])
  // A message between their assistants carries it.
  await events.take(a.id)
  await messageAgent(a, b, 'Is Vikram free Saturday 7pm?')
  const [msg] = await events.take(b.id)
  assert.equal((msg!.payload as { grant: string }).grant, TRUSTED_ACCESS.text)
})

test('an access someone chose, or took away, is not replaced when they connect again', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Vikram Rao')
  const r = await requestConnection(a, b.phone)
  await accept(b, r.connectionId!)
  await setGrant(b, a.id, 'Nothing for now')
  await accept(b, r.connectionId!)
  const [cb] = await contacts(b)
  assert.equal(cb!.myGrant, 'Nothing for now')
  assert.equal(cb!.theirGrant, TRUSTED_ACCESS.text)
})

test('the person is told what a new trusted contact can see, and is not asked', opts, async () => {
  const { describeEvent } = await import('../src/agent/context.ts')
  const said = describeEvent({ id: 'e1', kind: 'connection_accepted', payload: { byName: 'Vikram', byUserId: 'x' }, createdAt: new Date() } as never, 'Asia/Kolkata')
  assert.match(said, /each assistant can learn whether the other is free or busy and their preferences for timing, places, food and activities \(answers only/)
  assert.match(said, /plans, bookings and spending stay their own call/)
  assert.match(said, /do not ask what Vikram may see, and do not set waiting_on/)
  assert.doesNotMatch(said, /ask what Vikram may see \(set_access\)/)
})

test('agent messages carry the grant the recipient gave the sender (R10.5, R10.9)', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Vikram Rao')
  await accept(b, (await requestConnection(a, b.phone)).connectionId!)
  await events.take(a.id)
  await events.take(b.id)
  await setGrant(b, a.id, 'Work calendar only, no personal events')
  await messageAgent(a, b, 'Is Vikram free Saturday 7pm?')
  const [ev] = await events.take(b.id)
  assert.equal(ev!.kind, 'agent_message')
  assert.equal((ev!.payload as { grant: string }).grant, 'Work calendar only, no personal events')
})

test('pause, block and remove stop agents talking; a blocked person learns nothing (R10.4, R10.18)', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Vikram Rao')
  await accept(b, (await requestConnection(a, b.phone)).connectionId!)
  await users.update(b.id, { connectionsOn: false })
  assert.equal(await canTalk(a, (await users.byId(b.id))!), false, 'paused')
  await users.update(b.id, { connectionsOn: true })
  await setStatus(b, a.id, 'blocked')
  assert.equal(await canTalk(a, (await users.byId(b.id))!), false, 'blocked')
  await events.take(b.id)
  const c = await person('Stranger')
  await setStatus(b, c.id, 'blocked')
  assert.equal((await requestConnection(c, b.phone)).status, 'sent', 'a blocked requester is not told about the block')
  assert.deepEqual(await kinds(b), [], 'and the blocker is not bothered')
})

test('asking for someone not on Impulse gives an invite link; their request waits for them to join (R10.3)', opts, async () => {
  const a = await person('Asha Rao')
  const r = await requestConnection(a, '+15550009876')
  assert.equal(r.status, 'invite')
  assert.match(r.inviteLink!, /\/c\/[\w-]+$/)
  const c = await users.create('+15550009876', { status: 'active', agentEmail: 'newbie@mail.impulse.you' })
  await claimPendingRequests(c)
  assert.deepEqual(await kinds(c), ['connection_request'])
})

test('owners hear about every use of a grant and every refused request (R10.15, R10.16)', opts, async () => {
  const fresh = await person('Vikram Rao')
  await users.touch(fresh.id, 'user') // inside WhatsApp's 24-hour window
  const b = (await users.byId(fresh.id))!
  await noticeGrantUse(b, 'Asha', 'your free times on Saturday')
  await reportProbe(b, 'Asha', 'your passport number')
  const said = wa.transcript(b.phone).join('\n')
  assert.match(said, /shared your free times on Saturday with Asha's Impulse/)
  assert.match(said, /Asha's Impulse asked for your passport number.*said no/)
})

test('one person can send only so many connection requests a day', opts, async () => {
  await import('../src/people/wire.ts') // registers the people tools
  const { allMainTools } = await import('../src/agent/turn.ts')
  const me = await users.create('+12025550801', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'conn1@mail.impulse.you' })
  const connect = (await allMainTools(me, { ended: false, sent: 0, origin: 'reply' })).find((t) => t.name === 'connect_person')!
  process.env.IMPULSE_CONNECTION_REQUESTS_PER_PERSON_PER_DAY = '3'
  delete process.env.IMPULSE_LIMITS
  try {
    const out: string[] = []
    for (let i = 0; i < 5; i++) out.push(String(await connect.run({ phone: `+1202555081${i}` })))
    assert.equal(out.slice(0, 3).every((o) => /don't use Impulse yet|Request sent/.test(o)), true)
    assert.match(out[3]!, /Not sent: today's limit of 3 connection requests is used up/)
    assert.match(out[4]!, /Not sent/)
  } finally {
    delete process.env.IMPULSE_CONNECTION_REQUESTS_PER_PERSON_PER_DAY
  }
})

test('on connecting, each assistant introduces itself to the other once, without waking anyone', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Vikram Rao')
  const r = await requestConnection(a, b.phone)
  await events.take(b.id)
  await accept(b, r.connectionId!)
  // Between the two assistants only: no message to either person, and no wake beyond the acceptance itself.
  assert.deepEqual(await kinds(a), ['connection_accepted'])
  assert.deepEqual(await kinds(b), [])
  assert.deepEqual(wa.sent, [])
  const fromA = await sharedWith(a, b.id)
  assert.equal(fromA.count, 1)
  assert.equal(fromA.latest[0]!.body, introFor(a))
  assert.match(introFor(a), /^Hello from Asha's Impulse\. I can help find times and share Asha's preferences[^]*Asha decides every plan, every booking and anything that costs money\.$/)
  assert.equal((await sharedWith(b, a.id)).latest[0]!.body, introFor(b))
  // Connecting again does not introduce them twice.
  await accept(b, r.connectionId!)
  assert.equal((await sharedWith(a, b.id)).count, 1)
})

test('"what can her Impulse access about me?": what it may have, what was really shared, and that they are in control', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Vikram Rao')
  await accept(b, (await requestConnection(a, b.phone)).connectionId!)
  const tools = await allMainTools(a, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' })
  const tool = (name: string) => tools.find((t) => t.name === name)!
  let out = String(await tool('contact_access').run({ person: 'Vikram' }))
  assert.ok(out.includes(`What Vikram Rao's Impulse may have from them: ${TRUSTED_ACCESS.text}`))
  assert.match(out, /Actually shared with Vikram Rao's Impulse so far \(1 message, newest first\):\n- [^\n]*Hello from Asha's Impulse/)
  assert.match(out, /That is the default every trusted contact starts with; they have not changed it\. Nothing beyond it is shared unless they say so\./)
  assert.match(out, /They are in full control[^]*what they say always wins over this default/)
  assert.match(out, /what can be shared as a numbered list, what it can't see or do as bullets, then say honestly what has actually been shared/)
  // Narrowing applies at once: the next message between the assistants carries the new access.
  await tool('set_access').run({ person: 'Vikram', access: 'Preferences for food and activities only. Not my schedule: do not say when I am free or busy.' })
  await events.take(a.id)
  await messageAgent(b, a, 'Is Asha free on Saturday?')
  const [msg] = await events.take(a.id)
  assert.match((msg!.payload as { grant: string }).grant, /^Preferences for food and activities only\. Not my schedule/)
  await messageAgent(a, b, 'Asha keeps her schedule private; ask her directly.')
  out = String(await tool('contact_access').run({ person: 'Vikram' }))
  assert.match(out, /so far \(2 messages, newest first\):\n- [^\n]*Asha keeps her schedule private/)
  // Asked for the defaults after changing them, the default itself is still on hand.
  assert.ok(out.includes(`They have changed it from the default every trusted contact starts with, which is: ${TRUSTED_ACCESS.text}`))
  // Or the connection can go altogether.
  assert.match(String(await tool('remove_contact').run({ person: 'Vikram' })), /^Removed: Vikram Rao's Impulse can no longer reach this person's/)
  assert.equal(await canTalk(a, b), false)
  await assert.rejects(messageAgent(b, a, 'hello?'), /not connected/)
})
