// When Impulse messages first, and how a person sets the pace: Instinct's rules as it describes them itself.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, eveningUsers, identities, users } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { mainTools } from '../src/agent/tools.ts'
import { SWITCHES, WHEN_I_WRITE_FIRST, mayRaise, paceLine, prefsOf, type Kind } from '../src/agent/pace.ts'
import { MOST_CHECKINS_A_DAY, mayDeliver } from '../src/agent/policy.ts'
import { MAIN_SYSTEM } from '../src/agent/prompts.ts'
import { EVENING_RULE, INITIATIVE_RULE, evening, initiative } from '../src/worker.ts'
import { WAITING_RULE } from '../src/agent/followthrough.ts'
import { nextMorning } from '../src/memory/patterns.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
before(() => setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) }))
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})
let n = 0
async function person() {
  const phone = `+9198000008${String(++n).padStart(2, '0')}`
  const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `pc${n}@mail.impulse.you` })
  await identities.upsert(u.id, 'whatsapp', phone)
  await q(`UPDATE users SET last_user_msg_at = now() - interval '7 hours', last_agent_msg_at = now() - interval '7 hours' WHERE id = $1`, [u.id])
  return (await users.byId(u.id))!
}
const ALL: Kind[] = ['work', 'time_sensitive', 'mail', 'night_before', 'weekend', 'follow_up', 'idea']
const allowed = (prefs: object) => ALL.filter((k) => mayRaise(k, prefs))

test('the pace decides which kinds may be raised unasked', () => {
  assert.deepEqual(allowed({}), ['work', 'time_sensitive', 'mail', 'night_before', 'weekend', 'follow_up'], 'the default: no habit ideas')
  assert.deepEqual(allowed({ pace: 'less' }), ['work', 'time_sensitive', 'mail'], 'less: no check-ins')
  assert.deepEqual(allowed({ pace: 'urgent' }), ['time_sensitive'], 'only urgent')
  assert.deepEqual(allowed({ pace: 'more' }), ALL)
  // Any one kind can be turned off, including the nightly and the Thursday ones.
  assert.deepEqual(allowed({ off: ['nightly', 'thursday'] }), ['work', 'time_sensitive', 'mail', 'follow_up'])
  assert.deepEqual(allowed({ pace: 'more', off: ['ideas', 'mail'] }), ['work', 'time_sensitive', 'night_before', 'weekend', 'follow_up'])
  assert.deepEqual(Object.keys(SWITCHES), ['nightly', 'thursday', 'mail', 'follow_ups', 'ideas', 'prep_docs', 'morning'])
  // The morning brief and prep docs come at the default pace and above, and each can be turned off on its own.
  for (const kind of ['prep', 'brief'] as const) {
    assert.deepEqual([mayRaise(kind, {}), mayRaise(kind, { pace: 'more' }), mayRaise(kind, { pace: 'less' }), mayRaise(kind, { pace: 'urgent' })], [true, true, false, false], kind)
  }
  assert.equal(mayRaise('brief', { off: ['morning'] }), false)
  assert.equal(mayRaise('prep', { off: ['prep_docs'] }), false)
  // Nonsense stored for a person is the default, not a crash.
  assert.deepEqual(prefsOf({ proactive: { pace: 'loud', off: ['x', 'nightly'] } }), { pace: 'normal', off: ['nightly'] })
  assert.match(paceLine({ pace: 'less', off: ['thursday'] }), /less \(work they asked for and things with a clock on them; no check-ins\)\. Turned off: thursday\./)
})

test('the pace decides which kinds are raised, never how many: the day has one ceiling, far above an ordinary day', () => {
  const base = { origin: 'checkin' as const, channel: 'sms', now: new Date('2026-11-26T06:30:00Z'), timeZone: 'Asia/Kolkata', lastUserMsgAt: new Date('2026-11-26T01:00:00Z'), hasLink: false }
  // Someone who asked for only what is urgent is told every urgent thing, a third and a fifth in a day as well.
  assert.equal(MOST_CHECKINS_A_DAY, 8)
  for (const n of [0, 3, 5, 7]) assert.equal(mayDeliver({ ...base, unpromptedToday: n }).ok, true, String(n))
  assert.deepEqual(mayDeliver({ ...base, unpromptedToday: 8 }), { ok: false, reason: 'daily_cap' })
})

test('"less", "only urgent" and turning one kind off are saved at once and can be undone', opts, async () => {
  const u = await person()
  const tool = mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' }).find((t) => t.name === 'set_pace')!
  assert.match(String(await tool.run({ pace: 'less' })), /^Saved\. How much they want to hear from you unasked: less/)
  assert.deepEqual((await users.byId(u.id))!.proactive, { pace: 'less' })
  await tool.run({ turn_off: ['nightly', 'thursday'] })
  assert.deepEqual((await users.byId(u.id))!.proactive, { pace: 'less', off: ['nightly', 'thursday'] }, 'the pace is kept when a kind is turned off')
  await tool.run({ pace: 'urgent', turn_on: ['thursday'] })
  assert.deepEqual((await users.byId(u.id))!.proactive, { pace: 'urgent', off: ['nightly'] })
  await tool.run({ pace: 'normal', turn_on: ['nightly'] })
  assert.equal((await users.byId(u.id))!.proactive, null, 'back to the defaults')
})

test('what the unprompted check finds is held back when the person chose not to hear that kind', opts, async () => {
  const u = await person()
  const noon = new Date('2026-11-26T06:30:00Z') // 12:00 in India
  const again = () => q(`UPDATE users SET initiative_at = NULL, next_initiative_at = 'epoch', last_user_msg_at = $1::timestamptz - interval '7 hours', last_agent_msg_at = $1::timestamptz - interval '7 hours'`, [noon])
  await again()
  await users.update(u.id, { proactive: { pace: 'urgent' } })
  assert.equal(await initiative(noon, async () => ({ worth: true, kind: 'follow_up', reason: 'Welcome back' })), 0)
  const [held] = await q<{ payload: { held?: string } }>(`SELECT payload FROM events WHERE kind = 'initiative_check' ORDER BY created_at DESC LIMIT 1`)
  assert.equal(held!.payload.held, 'follow_up', 'noted as held, so it can be seen why nothing was said')
  await again()
  assert.equal(await initiative(noon, async () => ({ worth: true, kind: 'time_sensitive', reason: 'The bill is due tomorrow' })), 1, 'what cannot wait still comes through')
  const [ev] = (await events.take(u.id)).filter((e) => e.kind === 'initiative')
  assert.deepEqual(ev!.payload, { reason: 'The bill is due tomorrow', kind: 'time_sensitive' })
  // An idea is not raised at the default pace, only for someone who asked for more.
  await users.update(u.id, { proactive: null })
  await again()
  assert.equal(await initiative(noon, async () => ({ worth: true, kind: 'idea', reason: 'A new cafe nearby' })), 0)
  await users.update(u.id, { proactive: { pace: 'more' } })
  await again()
  assert.equal(await initiative(noon, async () => ({ worth: true, kind: 'idea', reason: 'A new cafe nearby' })), 1)
})

test('once, a person who has used Impulse for a few days is told they can bring the people they plan with', opts, async () => {
  const u = await person()
  const { tasks } = await import('../src/db/repo.ts')
  const noon = new Date('2026-11-26T06:30:00Z') // 12:00 in India
  const again = () => q(`UPDATE users SET initiative_at = NULL, next_initiative_at = 'epoch', last_user_msg_at = $1::timestamptz - interval '7 hours', last_agent_msg_at = $1::timestamptz - interval '7 hours'`, [noon])
  const nothing = async () => ({ worth: false, reason: 'nothing to raise' })
  const said = async () => (await events.take(u.id)).filter((e) => e.kind === 'initiative').map((e) => e.payload as { kind?: string; reason?: string })
  // A new account, with nothing asked of it yet: not the moment.
  await q(`UPDATE users SET created_at = $1::timestamptz - interval '4 days' WHERE id = $2`, [noon, u.id])
  await again()
  assert.equal(await initiative(noon, nothing), 0, 'not before they have asked Impulse to do anything')
  await tasks.create(u.id, 'Find a hotel', null, 'whatsapp', 'Find a hotel.')
  await q(`UPDATE users SET created_at = $1::timestamptz - interval '1 day' WHERE id = $2`, [noon, u.id])
  await again()
  assert.equal(await initiative(noon, nothing), 0, 'not in their first days')
  // Someone who chose to hear less is not told now, and it is not counted as said.
  await q(`UPDATE users SET created_at = $1::timestamptz - interval '4 days' WHERE id = $2`, [noon, u.id])
  await users.update(u.id, { proactive: { pace: 'less' } })
  await again()
  assert.equal(await initiative(noon, nothing), 0)
  await users.update(u.id, { proactive: null })
  // What they are waiting for comes first: the suggestion takes a quiet moment only when nothing else is due.
  await again()
  assert.equal(await initiative(noon, async () => ({ worth: true, kind: 'work', reason: 'The hotel search stalled' })), 1)
  assert.deepEqual((await said()).map((e) => e.kind), ['work'])
  await again()
  assert.equal(await initiative(noon, nothing), 1)
  const [first] = await said()
  assert.equal(first!.kind, 'people')
  assert.match(first!.reason!, /start with "btw"\).*people they plan things with most, like family and close friends.*on its own line after a blank line: https:\/\/\S+\/(c|j)\/[\w-]+$/)
  const link = first!.reason!.split(' ').pop()!
  // Being woken to say it is not saying it. Nothing went out (held back by the day's limit, say), so it is
  // still owed: not again the same day, then once a day, and three times at most.
  // (Events are stamped with the real clock; the test's clock is `noon`, so they are placed against it.)
  const ago = (hours: number) => q(`UPDATE events SET created_at = $2::timestamptz - ($3 || ' hours')::interval WHERE user_id = $1 AND kind = 'initiative' AND payload->>'kind' = 'people'`, [u.id, noon, String(hours)])
  const dayPasses = () => ago(25)
  await ago(1)
  await again()
  assert.equal(await initiative(noon, nothing), 0, 'not twice in a day')
  await dayPasses()
  await again()
  assert.equal(await initiative(noon, nothing), 1, 'tried again the next day')
  assert.deepEqual((await said()).map((e) => e.kind), ['people'])
  // This time it reaches them. From then on it is never said again.
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', $2)`, [u.id, `btw, I could be even more useful...\n\n${link}`])
  await dayPasses()
  await again()
  assert.equal(await initiative(noon, nothing), 0)
  const [noted] = await q<{ n: string }>(`SELECT count(*) n FROM events WHERE user_id = $1 AND kind = 'people_nudge'`, [u.id])
  assert.equal(Number(noted!.n), 1, 'noted as said once a message with their link has gone out')
})

test('the suggestion is given up after three tries that never reached them', opts, async () => {
  const noon = new Date('2026-11-26T06:30:00Z')
  const { peopleNudge } = await import('../src/people/nudge.ts')
  const { tasks } = await import('../src/db/repo.ts')
  const u = await person()
  await q(`UPDATE users SET created_at = $1::timestamptz - interval '9 days', last_user_msg_at = $1::timestamptz - interval '5 hours' WHERE id = $2`, [noon, u.id])
  await tasks.create(u.id, 'Find a hotel', null, 'whatsapp', 'Find a hotel.')
  for (let i = 0; i < 3; i++) {
    assert.match((await peopleNudge((await users.byId(u.id))!, noon))!, /^Tell them, once and lightly/)
    await q(`INSERT INTO events (id, user_id, kind, payload, created_at, consumed_at) VALUES (gen_random_uuid(), $1, 'initiative', '{"kind":"people"}', $2::timestamptz - ($3 || ' days')::interval, now())`, [u.id, noon, String(3 - i)])
  }
  assert.equal(await peopleNudge((await users.byId(u.id))!, noon), undefined)
})

test('someone who already has a trusted person, or has connections turned off, is not told about them', opts, async () => {
  const noon = new Date('2026-11-26T06:30:00Z')
  const { peopleNudge } = await import('../src/people/nudge.ts')
  const { tasks } = await import('../src/db/repo.ts')
  const u = await person()
  await q(`UPDATE users SET created_at = $1::timestamptz - interval '4 days', last_user_msg_at = $1::timestamptz - interval '5 hours' WHERE id = $2`, [noon, u.id])
  await tasks.create(u.id, 'Find a hotel', null, 'whatsapp', 'Find a hotel.')
  await q(`INSERT INTO connections (id, from_user_id, to_phone, status) VALUES (gen_random_uuid(), $1, '+15550001999', 'requested')`, [u.id])
  assert.equal(await peopleNudge((await users.byId(u.id))!, noon), undefined, 'they have already invited someone')
  await q(`DELETE FROM connections`)
  await q(`UPDATE users SET connections_on = false WHERE id = $1`, [u.id])
  assert.equal(await peopleNudge((await users.byId(u.id))!, noon), undefined, 'they turned connections off')
  await q(`UPDATE users SET connections_on = true, last_user_msg_at = $1::timestamptz - interval '2 days' WHERE id = $2`, [noon, u.id])
  assert.equal(await peopleNudge((await users.byId(u.id))!, noon), undefined, 'they have not written for two days: it could not be delivered on WhatsApp, and it is said once')
  await q(`UPDATE users SET last_user_msg_at = $1::timestamptz - interval '5 hours' WHERE id = $2`, [noon, u.id])
  assert.match((await peopleNudge((await users.byId(u.id))!, noon))!, /^Tell them, once and lightly/)
  // They asked for their link themselves at some point: the suggestion has nothing left to tell them.
  const { connectLink } = await import('../src/people/people.ts')
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', $2)`, [u.id, `Here is your link: ${await connectLink(u.id)}`])
  assert.equal(await peopleNudge((await users.byId(u.id))!, noon), undefined, 'they already have their link')
})

test('the evening pass: once a night at their 8pm, the weekend only on a Thursday, and never what they turned off', opts, async () => {
  const u = await person()
  const thursday8pm = new Date('2026-11-26T14:40:00Z') // Thursday 20:10 in India
  const friday8pm = new Date('2026-11-27T14:40:00Z')
  const friday3pm = new Date('2026-11-27T09:40:00Z')
  assert.deepEqual(await eveningUsers(friday3pm), [], 'not in the afternoon')
  // The test's clock goes back a day from here: what the pass set for Friday evening is forgotten.
  await q(`UPDATE users SET next_evening_at = 'epoch'`)
  let asked = 0
  assert.equal(await evening(thursday8pm, async () => (asked++, { worth: true, kind: 'weekend', reason: 'Any plans for the weekend?' })), 1)
  assert.equal(await evening(thursday8pm, async () => (asked++, { worth: true, kind: 'weekend', reason: 'again' })), 0, 'once a night')
  assert.equal(asked, 1)
  assert.deepEqual((await events.take(u.id)).filter((e) => e.kind === 'initiative').map((e) => e.payload), [{ reason: 'Any plans for the weekend?', kind: 'weekend' }])
  // The model may not make every evening a Thursday.
  assert.equal(await evening(friday8pm, async () => ({ worth: true, kind: 'weekend', reason: 'Any plans?' })), 0)
  // The note the night before something is on.
  await q(`UPDATE users SET evening_at = NULL, next_evening_at = 'epoch'`)
  assert.equal(await evening(friday8pm, async () => ({ worth: true, kind: 'night_before', reason: 'Dentist at 10 tomorrow' })), 1)
  // Turned off: they are not even looked at.
  await q(`UPDATE users SET evening_at = NULL, next_evening_at = 'epoch'`)
  await users.update(u.id, { proactive: { off: ['nightly', 'thursday'] } })
  asked = 0
  assert.equal(await evening(thursday8pm, async () => (asked++, { worth: true, kind: 'night_before', reason: 'x' })), 0)
  assert.equal(asked, 0)
  await q(`UPDATE users SET evening_at = NULL, next_evening_at = 'epoch'`)
  await users.update(u.id, { proactive: { off: ['nightly'] } })
  assert.equal(await evening(thursday8pm, async () => ({ worth: true, kind: 'night_before', reason: 'x' })), 0, 'the nightly note is off')
  await q(`UPDATE users SET evening_at = NULL, next_evening_at = 'epoch'`)
  assert.equal(await evening(thursday8pm, async () => ({ worth: true, kind: 'weekend', reason: 'Weekend?' })), 1, 'the Thursday one is still on')
})

test('an offer planned for late at night waits for the morning', () => {
  const tz = 'Asia/Kolkata'
  const local = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(d)
  assert.equal(nextMorning(new Date('2026-11-30T06:30:00Z'), tz), undefined, 'noon is their day already')
  assert.equal(local(nextMorning(new Date('2026-11-30T16:35:00Z'), tz)!), 'Tue 08:30', '22:05 on Monday')
  assert.equal(local(nextMorning(new Date('2026-11-30T20:00:00Z'), tz)!), 'Tue 08:30', '01:30 on Tuesday')
  assert.equal(local(nextMorning(new Date('2026-11-30T15:30:00Z'), tz)!), 'Tue 08:30', '21:00 is already late')
  assert.equal(nextMorning(new Date('2026-11-30T15:29:00Z'), tz), undefined, '20:59 is not')
})

test('the rules say what Instinct says: seven reasons to write first, and what never is one', () => {
  for (const must of [/Reminders they asked for, at the time they set/, /when it is done, or when you are blocked and need their answer/, /Things they asked you to watch/, /a real person who is waiting on a reply or an action by a date soon, or a bill due soon\. Only that/, /waiting would cost them money, a deadline or their reputation, like a notice that something of theirs will be suspended, cancelled or lost unless they act by a date\. These are raised whatever the pace, and with mail turned off/, /Connection requests/, /weekend plans on Thursday evenings, and a short note the night before/]) assert.match(WHEN_I_WRITE_FIRST, must)
  for (const must of [/newsletters, promotions, digests, shipping and delivery alerts/, /routine updates with nothing for them to do/, /unsent drafts or old threads/, /money or accounts beyond what they asked you to do/, /late at night \(22:00 to 08:00 their time\), unless it cannot wait for the morning/, /sends, books or pays: you always ask first/, /space your follow-ups out, then drop it and say so once/, /"less", "more" or "only urgent"/, /mail, follow-ups, ideas and the light check-ins can each be turned off, including the nightly and the Thursday ones/]) assert.match(WHEN_I_WRITE_FIRST, must)
  assert.ok(MAIN_SYSTEM.includes(WHEN_I_WRITE_FIRST), 'the assistant answers from the same text')
  assert.match(MAIN_SYSTEM, /set it with set_pace at once and confirm in a line/)
  // The checks: no offers from habit, and the two light check-ins belong to the evening.
  assert.match(INITIATIVE_RULE, /Never a guess from habit that they might want to order or buy something \("snack run tonight\?"\)/)
  assert.match(INITIATIVE_RULE, /Their weekend plans and a note about what tomorrow holds are handled separately, in the evening/)
  assert.match(INITIATIVE_RULE, /an optional offer of yours they did not take up/)
  assert.match(EVENING_RULE, /There are only these two/)
  assert.match(EVENING_RULE, /weekend: only when today is Thursday/)
  // An optional offer is not something to chase them for.
  assert.match(WAITING_RULE, /"should I move the coffee to 4:30\?", "want me to remove the duplicate\?"/)
})
