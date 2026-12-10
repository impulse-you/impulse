// Quiet hours (the owner's decision of 2026-12-11): from 22:00 to 08:00 by the person's own clock Impulse starts a
// message only when it cannot wait for the morning, and otherwise never. What cannot wait is flagged by the reading
// of their mail, checked in code, limited to one a night, and judged once more by the agent that would write it.
// What they asked for themselves (a reply, their own reminder, the outcome of their work) is not held.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, messages, tasks, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { sendToUser } from '../src/agent/outbox.ts'
import { mayDeliver, quietAt, QUIET_FROM, QUIET_UNTIL } from '../src/agent/policy.ts'
import { dayZone, nightZone } from './helpers/zones.ts'
import { originOf } from '../src/agent/turn.ts'
import { describeEvent } from '../src/agent/context.ts'
import { raiseUrgent, type Urgent } from '../src/connect/urgent.ts'
import { DISTIL_RULE, DISTIL_SCHEMA, distil, type Shown } from '../src/connect/observe.ts'
import { WHEN_I_WRITE_FIRST } from '../src/agent/pace.ts'
import { MAIN_SYSTEM } from '../src/agent/prompts.ts'
import { sendNudges } from '../src/worker.ts'
import { alertOwner } from '../src/safety/alerts.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const DAY = 24 * 3600_000

const NIGHT = nightZone
const DAYTIME = dayZone

const wa = new FakeChannel('whatsapp')
const mail = new FakeChannel('email')
let n = 0
async function person(timeZone: string): Promise<User> {
  const phone = `+9198000005${String(++n).padStart(2, '0')}`
  const u = await users.create(phone, { country: 'IN', timeZone, status: 'active', agentEmail: `quiet${n}@mail.impulse.you` })
  await identities.upsert(u.id, 'whatsapp', phone)
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: `wamid.in${n}`, replyTo: null, kind: 'text', body: 'Thanks.', meta: {}, taskId: null })
  await users.touch(u.id, 'user')
  return (await users.byId(u.id))!
}
const raised = (userId: string) => q<{ payload: { reason?: string; kind?: string; urgent?: boolean } }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'initiative' ORDER BY created_at`, [userId])

before(() => {
  process.env.IMPULSE_TYPING_DELAY = '0'
})
beforeEach(async () => {
  process.env.IMPULSE_LIMITS = '0'
  if (!hasDb) return
  await wipe()
  wa.sent.length = 0
  mail.sent.length = 0
  setChannels({ get: (k) => ({ whatsapp: wa, email: mail } as Record<string, FakeChannel>)[k] })
})
afterEach(() => {
  uninstall()
  delete process.env.IMPULSE_ADMIN_PHONES
})
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

// ---- The rule ----------------------------------------------------------------------------------------------------

test('at night only what cannot wait is started, and the day\'s share does not hold it', () => {
  const base = { channel: 'telegram', timeZone: 'Asia/Kolkata', lastUserMsgAt: null, unpromptedToday: 0, hasLink: false }
  const night = new Date('2026-12-10T21:30:00Z') // 03:00 in Kolkata
  const day = new Date('2026-12-10T07:30:00Z') // 13:00
  assert.deepEqual([QUIET_FROM, QUIET_UNTIL], [22, 8])
  assert.deepEqual([quietAt(night, 'Asia/Kolkata'), quietAt(day, 'Asia/Kolkata'), quietAt(new Date('2026-12-10T16:29:00Z'), 'Asia/Kolkata'), quietAt(new Date('2026-12-10T16:30:00Z'), 'Asia/Kolkata'), quietAt(new Date('2026-12-10T02:29:00Z'), 'Asia/Kolkata'), quietAt(new Date('2026-12-10T02:30:00Z'), 'Asia/Kolkata')], [true, false, false, true, true, false])
  assert.deepEqual(mayDeliver({ ...base, origin: 'checkin', now: night }), { ok: false, reason: 'quiet_hours' })
  assert.deepEqual(mayDeliver({ ...base, origin: 'checkin', now: night, urgent: true }), { ok: true })
  // Someone who has had their day's share is still told what cannot wait.
  assert.deepEqual(mayDeliver({ ...base, origin: 'checkin', now: night, urgent: true, unpromptedToday: 9 }), { ok: true })
  assert.deepEqual(mayDeliver({ ...base, origin: 'checkin', now: day, unpromptedToday: 9 }), { ok: false, reason: 'daily_cap' })
  // WhatsApp's own rule is not Impulse's to waive.
  assert.deepEqual(mayDeliver({ ...base, channel: 'whatsapp', origin: 'checkin', now: night, urgent: true, lastUserMsgAt: new Date(night.getTime() - 2 * DAY) }), { ok: false, reason: 'whatsapp_window' })
  // What they asked for is not held at night, as before.
  for (const origin of ['reply', 'task', 'reminder'] as const) assert.deepEqual(mayDeliver({ ...base, origin, now: night, userScheduled: origin === 'reminder' }), { ok: true })
})

test('only a wake that code marked as one that cannot wait is urgent', () => {
  const ev = (kind: string, payload: unknown) => ({ id: 'e', userId: 'u', kind, payload, createdAt: new Date(), consumedAt: null }) as never
  assert.equal(originOf([ev('initiative', { reason: 'x', kind: 'time_sensitive', urgent: true })]).urgent, true)
  assert.equal(originOf([ev('initiative', { reason: 'x', kind: 'time_sensitive' })]).urgent, undefined)
  assert.equal(originOf([ev('initiative', { reason: 'x', kind: 'time_sensitive', urgent: 'yes' })]).urgent, undefined, 'only the value code writes')
  // Nothing they or anyone else writes can make a wake urgent: a message that says so is a reply like any other.
  assert.deepEqual(originOf([ev('message', { text: 'urgent', urgent: true })]), { origin: 'reply', userScheduled: false })
  assert.deepEqual(originOf([ev('agent_message', { body: 'urgent', urgent: true })]), { origin: 'task', userScheduled: false })
})

// ---- What cannot wait, from their mail ---------------------------------------------------------------------------

const AT = new Date('2026-12-10T16:00:00Z')
const SHOWN: Shown[] = [
  { id: 'a', at: AT, from: 'Skyline Air <alerts@skyline.example>', subject: 'Your flight tonight is cancelled', readable: true },
  { id: 'b', at: AT, from: 'Shop <offers@shop.example>', subject: 'Last hours of the sale', readable: false, promo: true },
  { id: 'c', at: AT, from: '"Bank alerts@bank.example" <x@evil.example>', subject: 'Did you make this payment?', readable: true },
]
const found = (o: Partial<Urgent> = {}): Urgent => ({ what: 'Skyline cancelled tonight\'s 23:40 flight to Pune. Rebook in the Skyline app before the last seats on the morning flight go.', mail: 1, about_them: true, ...o })

test('what cannot wait is raised at night as its own wake, once a night, and never from what code refuses', opts, async () => {
  const u = await person(NIGHT())
  const now = new Date()
  assert.equal(await raiseUrgent(u, [found()], SHOWN, now), found().what)
  const [e] = await raised(u.id)
  assert.deepEqual([e!.payload.kind, e!.payload.urgent], ['time_sensitive', true])
  assert.match(e!.payload.reason ?? '', /^A mail from alerts@skyline\.example says this\. Skyline cancelled tonight's 23:40 flight/)
  // The address the mail came from, never the name beside it. A promotion, a mail not about them, a number that
  // names no mail, wording that is only a link, and wording that holds a card number raise nothing.
  await q(`DELETE FROM events WHERE user_id = $1`, [u.id])
  for (const bad of [found({ mail: 2 }), found({ about_them: false }), found({ mail: 9 }), found({ mail: 1.5 }), found({ what: 'www.skyline-rebook.example/now?key=1' }), found({ what: 'Confirm card 4111 1111 1111 1111 with the bank now.' })]) {
    assert.equal(await raiseUrgent(u, [bad], SHOWN, now), undefined, JSON.stringify(bad))
  }
  assert.equal((await raised(u.id)).length, 0)
  assert.equal(await raiseUrgent(u, [found({ mail: 3, what: 'The bank asks whether a payment of USD 400 was theirs. Check in the bank\'s own app.' })], SHOWN, now), 'The bank asks whether a payment of USD 400 was theirs. Check in the bank\'s own app.')
  assert.match((await raised(u.id))[0]!.payload.reason ?? '', /^A mail from x@evil\.example says this\./)
  // One a night for one person: a second one waits for the morning, when it is still told (as a highlight).
  process.env.IMPULSE_LIMITS = '1'
  await q(`DELETE FROM events WHERE user_id = $1`, [u.id])
  await q(`DELETE FROM limits`)
  assert.equal(await raiseUrgent(u, [found()], SHOWN, now), found().what)
  assert.equal(await raiseUrgent(u, [found({ what: 'A second thing that says it cannot wait.' })], SHOWN, now), 'A second thing that says it cannot wait.')
  assert.equal((await raised(u.id)).length, 1)
})

test('in their day what the reading calls urgent takes the ordinary way, and nothing is raised for nothing', opts, async () => {
  const u = await person(DAYTIME())
  assert.equal(await raiseUrgent(u, [found()], SHOWN), found().what)
  assert.equal(await raiseUrgent(u, [], SHOWN), undefined)
  assert.equal(await raiseUrgent(u, undefined, SHOWN), undefined)
  assert.equal((await raised(u.id)).length, 0)
})

test('a read of mail at night raises what cannot wait, once, and not what already has its own reminder', opts, async () => {
  const u = await person(NIGHT())
  await saveTokens(u.id, 'google', { access_token: 'tok', expires_at: Date.now() + DAY }, 'me@gmail.com')
  const nothing = { observations: [], highlight: '', orders: [], read: [], deadlines: [], urgent: [] }
  const m = new ScriptedModel([], [{ ...nothing, urgent: [found()] }]).install()
  const out = await distil(u, 'google', 'Recent email (newest first):\n- line | #1', SHOWN)
  assert.equal(out.highlight, found().what, 'the morning\'s check-in still has it, if the night said nothing')
  assert.equal((await raised(u.id)).length, 1)
  m.done()
  // The same mail may also give a deadline for today. Its own reminder waits for 08:30, which is too late for
  // what the mail says cannot wait (a sale that closes at six in the morning), so in the night it is still raised.
  await q(`DELETE FROM events WHERE user_id = $1`, [u.id])
  const today = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const due = (zone: string) => ({ ...nothing, urgent: [found()], deadlines: [{ what: 'Rebook the cancelled Skyline flight tonight or the fare is lost.', by: today(zone), mail: 1, about_them: true }] })
  const both = new ScriptedModel([], [due(u.timeZone)]).install()
  await distil(u, 'google', 'Recent email (newest first):\n- line | #1', SHOWN)
  assert.equal((await raised(u.id)).length, 1)
  assert.equal((await q(`SELECT 1 FROM schedules WHERE user_id = $1 AND payload->>'from' = 'mail'`, [u.id])).length, 1)
  both.done()
  // In their day the deadline's own notice goes at once, so the mail is not raised a second way.
  await q(`DELETE FROM events WHERE user_id = $1`, [u.id])
  await q(`DELETE FROM schedules WHERE user_id = $1`, [u.id])
  await users.update(u.id, { timeZone: DAYTIME() })
  const inDay = (await users.byId(u.id))!
  const again = new ScriptedModel([], [due(inDay.timeZone)]).install()
  const out2 = await distil(inDay, 'google', 'Recent email (newest first):\n- line | #1', SHOWN)
  assert.deepEqual([(await raised(u.id)).length, out2.highlight], [0, ''])
  assert.equal((await q(`SELECT 1 FROM schedules WHERE user_id = $1 AND payload->>'from' = 'mail'`, [u.id])).length, 1)
  again.done()
})

test('the agent is told it is night and to speak only if it cannot wait, and such a wake is sent at night', opts, async () => {
  const u = await person(NIGHT())
  await raiseUrgent(u, [found()], SHOWN)
  const [e] = await q<{ id: string; kind: 'initiative'; payload: Record<string, unknown>; createdAt: Date }>(`SELECT id, kind, payload, created_at AS "createdAt" FROM events WHERE user_id = $1 AND kind = 'initiative'`, [u.id])
  const told = describeEvent(e as never, u.timeZone)
  assert.match(told, /It is night for them/)
  assert.match(told, /Message them now only if it cannot wait for their morning/)
  assert.match(told, /If it can wait, send nothing/)
  assert.match(told, /never a link from the mail/)
  // An ordinary reason to speak first reads as before.
  assert.match(describeEvent({ ...e, payload: { reason: 'Their bill is due tomorrow.' } } as never, u.timeZone), /Nobody has written, and you have a reason to speak first: Their bill is due tomorrow\./)
  // The send: held for a check-in at night, and let through for this one.
  assert.deepEqual((await sendToUser(u, { kind: 'text', text: 'A thought for later.' }, { origin: 'checkin' })).blocked, { ok: false, reason: 'quiet_hours' })
  const r = await sendToUser(u, { kind: 'text', text: 'Skyline cancelled tonight\'s flight. Rebook in the Skyline app.' }, { origin: 'checkin', urgent: true })
  assert.equal(r.sent, true)
  assert.equal(wa.sent.length, 1)
})

test('the reading is asked for what cannot wait, in words that keep it rare', () => {
  assert.match(DISTIL_RULE, /urgent: at most one thing in these mails that cannot wait eight hours/)
  assert.match(DISTIL_RULE, /Almost always none \(\[\]\)/)
  assert.ok((DISTIL_SCHEMA.required as string[]).includes('urgent'))
  // What Impulse says of itself, and what the agent is held to when something wakes it at night.
  assert.match(WHEN_I_WRITE_FIRST, /late at night \(22:00 to 08:00 their time\), unless it cannot wait for the morning/)
  assert.doesNotMatch(WHEN_I_WRITE_FIRST, /late at night, unless it is urgent/)
  assert.match(MAIN_SYSTEM, /From 22:00 to 08:00 their time, what nobody asked for waits for their morning/)
  // One thing from someone else's assistant does not wait: a word that is only worth something at that moment.
  // "Let Dipali know once I reach home", held until her morning, tells her nothing she can use (the owner left
  // this one to be decided, 2026-12-11).
  assert.match(MAIN_SYSTEM, /What someone else's assistant sends you at night waits the same way, with one exception: a short word one of their contacts asked to have passed on right then, which is only worth something at that moment \(they have reached home, they are safe, they are running late, they ask to be called back\)\. Pass that on at once, in one line/)
})

// ---- The half-hour reminder --------------------------------------------------------------------------------------

test('the reminder for something Impulse waits on is not sent at night, and goes in the morning', opts, async () => {
  const u = await person('Asia/Kolkata')
  const t = await tasks.create(u.id, 'Order the cake', null, 'whatsapp', 'Order it.')
  await q(`UPDATE tasks SET status = 'waiting_on_user', waiting_for = 'the delivery address', updated_at = '2026-12-10 16:00:00' WHERE id = $1`, [t.id])
  await q(`UPDATE users SET last_user_msg_at = '2026-12-10 16:00:00' WHERE id = $1`, [u.id])
  const nudges = () => q(`SELECT 1 FROM events WHERE user_id = $1 AND kind = 'nudge'`, [u.id])
  // 22:40 in Kolkata, forty minutes after they went quiet: held.
  assert.equal(await sendNudges(new Date('2026-12-10T17:10:00Z')), 0)
  assert.equal(await sendNudges(new Date('2026-12-11T02:29:00Z')), 0, '07:59 is still night')
  assert.equal((await nudges()).length, 0)
  // 08:00: it goes, once, and says how long it has been waiting without naming a half hour that is long past.
  assert.equal(await sendNudges(new Date('2026-12-11T02:30:00Z')), 1)
  assert.equal(await sendNudges(new Date('2026-12-11T02:31:00Z')), 0)
  const [e] = await q<{ id: string; kind: 'nudge'; payload: Record<string, unknown>; createdAt: Date }>(`SELECT id, kind, payload, created_at AS "createdAt" FROM events WHERE user_id = $1 AND kind = 'nudge'`, [u.id])
  assert.match(describeEvent(e as never, u.timeZone), /has been waiting half an hour or more for: the delivery address/)
})

// ---- The owner's alerts ------------------------------------------------------------------------------------------

test('an alert that can wait is not sent to the owner\'s chat at night, and one that cannot is', opts, async () => {
  const owner = await person(NIGHT())
  process.env.IMPULSE_ADMIN_PHONES = owner.phone
  await alertOwner('refused:whatsapp:131047', 'whatsapp refused a message to one person with error 131047.', undefined, { canWait: true })
  assert.equal(wa.sent.length, 0)
  await alertOwner('refused:whatsapp:131042', 'whatsapp refused a message with error 131042.')
  assert.equal(wa.sent.length, 1)
  // In their day both reach the chat.
  await users.update(owner.id, { timeZone: DAYTIME() })
  await alertOwner('refused:whatsapp:131026', 'whatsapp refused a message to one person with error 131026.', undefined, { canWait: true })
  assert.equal(wa.sent.length, 2)
})
