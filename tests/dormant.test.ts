// Impulse's own background work (habits, check-ins, the evening look) is for people who used it recently: a dormant
// account costs nothing. The passes move a dormant person a week on in the same statement and queue nothing, and
// the moment they write again they are back at once. A check-in that the send would block anyway wakes nobody.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { queueEvening, queueHabits, queueQuiet, users } from '../src/db/repo.ts'
import { considerInitiative } from '../src/worker.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
afterEach(() => {})
after(async () => {
  if (hasDb) await closeDb()
})

/** Half past the current hour, so a test that crosses the top of an hour still sees one clock. */
const T = new Date(Math.floor(Date.now() / 3600_000) * 3600_000 + 30 * 60_000)
const DAY = 86400_000
/** A zone where it is `hour` o'clock at T. */
function zoneAt(hour: number): string {
  let off = hour - T.getUTCHours()
  if (off > 14) off -= 24
  if (off < -12) off += 24
  return off === 0 ? 'Etc/GMT' : `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`
}
let n = 0
/** Someone who last wrote `wrote` days before T (null: never), quiet since, in a zone where it is `hour` o'clock. */
async function person(wrote: number | null, hour = 14) {
  const u = await users.create(`+4479000015${String(++n).padStart(2, '0')}`, { status: 'active', timeZone: zoneAt(hour), agentEmail: `dm${n}@mail.impulse.you` })
  const at = wrote === null ? null : new Date(T.getTime() - wrote * DAY - 5 * 3600_000)
  await q(`UPDATE users SET last_user_msg_at = $2, last_agent_msg_at = $2, created_at = $3 WHERE id = $1`, [u.id, at, new Date(T.getTime() - 90 * DAY)])
  return u.id
}
const row = async (id: string) => (await q<{ next_habits_at: Date; next_initiative_at: Date; next_evening_at: Date }>(`SELECT next_habits_at, next_initiative_at, next_evening_at FROM users WHERE id = $1`, [id]))[0]!
const jobsFor = async (kind: string) => (await q<{ user_id: string }>(`SELECT user_id FROM jobs WHERE kind = $1 ORDER BY user_id`, [kind])).map((j) => j.user_id)
const week = (at: Date) => at.getTime() >= T.getTime() + 6 * DAY

test('the habits pass takes only people who wrote this month; the rest are moved a week on and cost nothing', opts, async () => {
  const recent = await person(2)
  const dormant = await person(40)
  const never = await person(null)
  assert.deepEqual(await queueHabits(T, 10, 6 * 3600_000), { taken: 3, queued: 1 })
  assert.deepEqual(await jobsFor('habits'), [recent])
  assert.equal((await row(recent)).next_habits_at.getTime(), T.getTime() + 6 * 3600_000)
  for (const id of [dormant, never]) assert.ok(week((await row(id)).next_habits_at), 'a week on')
  assert.deepEqual(await queueHabits(T, 10, 6 * 3600_000), { taken: 0, queued: 0 }, 'and not read again meanwhile')
})

test('the check-in pass takes only people who wrote this month', opts, async () => {
  const recent = await person(2)
  const dormant = await person(40)
  const never = await person(null)
  const before = new Date(T.getTime() - 4 * 3600_000)
  assert.deepEqual(await queueQuiet(before, T, 10), { taken: 3, queued: 1 })
  assert.deepEqual(await jobsFor('initiative'), [recent])
  for (const id of [dormant, never]) assert.ok(week((await row(id)).next_initiative_at), 'a week on')
  assert.ok(!week((await row(recent)).next_initiative_at), 'the one taken comes round a quiet spell later')
})

test('the evening pass takes only people who wrote this month', opts, async () => {
  const recent = await person(2, 20)
  const dormant = await person(40, 20)
  const never = await person(null, 20)
  assert.deepEqual(await queueEvening(T, 10), { taken: 3, queued: 1 })
  assert.deepEqual(await jobsFor('evening'), [recent])
  for (const id of [dormant, never]) assert.ok(week((await row(id)).next_evening_at), 'a week on')
  assert.ok(!week((await row(recent)).next_evening_at), 'the one taken comes round tomorrow evening')
})

test('a dormant person who writes again is back at once in every pass', opts, async () => {
  const dormant = await person(40)
  await queueHabits(T, 10, 6 * 3600_000)
  await queueQuiet(new Date(T.getTime() - 4 * 3600_000), T, 10)
  await queueEvening(T, 10)
  const away = await row(dormant)
  assert.ok(week(away.next_habits_at) && week(away.next_initiative_at) && week(away.next_evening_at))
  await users.touch(dormant, 'user')
  const back = await row(dormant)
  for (const at of [back.next_habits_at, back.next_initiative_at, back.next_evening_at]) assert.ok(at.getTime() <= Date.now(), 'due now')
  // Someone who wrote this month keeps their place: a message changes nothing of when the passes come.
  const recent = await person(2)
  await q(`UPDATE users SET next_habits_at = $2 WHERE id = $1`, [recent, new Date(T.getTime() + 3 * 3600_000)])
  await users.touch(recent, 'user')
  assert.equal((await row(recent)).next_habits_at.getTime(), T.getTime() + 3 * 3600_000)
})

test('a check-in the send would hold back (two unanswered already) wakes nobody, unless it is about a date', opts, async () => {
  const id = await person(0)
  const lastWrote = (await users.byId(id))!.lastUserMsgAt!
  for (const m of [1, 2]) await q(`INSERT INTO messages (id, user_id, direction, channel, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'out', 'whatsapp', 'text', $2, '{"origin":"checkin"}', $3)`, [id, `Check-in ${m}`, new Date(lastWrote.getTime() + m * 60_000)])
  let asked = 0
  const check = (kind: 'follow_up' | 'night_before') => async () => {
    asked++
    return { worth: true, reason: kind === 'night_before' ? 'their flight is tomorrow' : 'they never said which hotel', kind }
  }
  // Backed off, the check is still made, since only it can tell whether there is a date in it (tests/back-off.test.ts).
  assert.equal(await considerInitiative(id, T, check('follow_up')), false)
  assert.equal(asked, 1)
  assert.deepEqual(await q(`SELECT 1 FROM events WHERE user_id = $1 AND kind = 'initiative'`, [id]), [], 'no turn is woken')
  // Once they answer, it goes on as before.
  await q(`UPDATE users SET last_user_msg_at = now() WHERE id = $1`, [id])
  assert.equal(await considerInitiative(id, T, check('follow_up')), true)
  assert.equal(asked, 2)
})

/** When they last used Impulse, and when they last wrote to it (what the back-off and nudges read). */
const marks = async (id: string) => (await q<{ used: Date | null; wrote: Date | null }>(`SELECT last_used_at AS used, last_user_msg_at AS wrote FROM users WHERE id = $1`, [id]))[0]!
const justNow = (d: Date | null) => !!d && d.getTime() > Date.now() - 60_000

test('ringing Impulse from a number the network vouches for, or writing in a group, counts as using it', opts, async () => {
  const { ringing, claimCall } = await import('../src/voice/calls.ts')
  const { handleGroupEvent } = await import('../src/groups/groups.ts')
  const caller = await person(40)
  await queueHabits(T, 10, 6 * 3600_000)
  const user = (await users.byId(caller))!
  const wroteBefore = (await marks(caller)).wrote
  await claimCall(await ringing(user, user.phone, true))
  assert.ok(justNow((await marks(caller)).used), 'a verified caller has used it')
  assert.equal((await marks(caller)).wrote?.getTime(), wroteBefore?.getTime(), 'but has not written: what waits on an answer still waits')
  assert.ok((await row(caller)).next_habits_at.getTime() <= Date.now(), 'and is back in the passes at once')
  // A caller the network could not vouch for may not be them: nothing changes.
  const unsure = await person(40)
  const u2 = (await users.byId(unsure))!
  await claimCall(await ringing(u2, u2.phone, false))
  assert.equal((await marks(unsure)).used, null)
  // A message in an app group from someone with an account.
  const member = await person(40)
  await handleGroupEvent({ id: 'g-msg-1', channel: 'app', groupId: 'fam-1', from: member, threadId: 'fam-1', kind: 'text', text: 'Who is cooking tonight?', at: new Date() } as never)
  assert.ok(justNow((await marks(member)).used), 'a group message counts as use')
  assert.ok(!justNow((await marks(member)).wrote), 'not as writing to Impulse')
  // Someone who only calls or only uses groups is not dormant: the passes take them.
  // Due a minute before the pass runs. T is half past the hour, so it is still ahead of the clock in the first
  // half of every hour, and a time measured from T would not be due yet then.
  const now = new Date()
  await q(`UPDATE users SET next_habits_at = $2 WHERE id = ANY($1)`, [[caller, member], new Date(now.getTime() - 60_000)])
  await q(`DELETE FROM jobs`)
  await queueHabits(now, 10, 6 * 3600_000)
  assert.deepEqual(await jobsFor('habits'), [caller, member].sort())
})

test('two check-ins left unanswered stay unanswered when they post in a group; a message to Impulse answers them', opts, async () => {
  const { handleGroupEvent } = await import('../src/groups/groups.ts')
  const id = await person(0)
  const lastWrote = (await users.byId(id))!.lastUserMsgAt!
  for (const m of [1, 2]) await q(`INSERT INTO messages (id, user_id, direction, channel, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'out', 'whatsapp', 'text', $2, '{"origin":"checkin"}', $3)`, [id, `Check-in ${m}`, new Date(lastWrote.getTime() + m * 60_000)])
  let asked = 0
  const check = async () => {
    asked++
    return { worth: true, reason: 'they never said which hotel', kind: 'follow_up' as const }
  }
  await handleGroupEvent({ id: 'g-msg-2', channel: 'app', groupId: 'fam-2', from: id, threadId: 'fam-2', kind: 'text', text: 'Dinner at 8?', at: new Date() } as never)
  assert.equal(await considerInitiative(id, T, check), false, 'the back-off still holds')
  assert.equal(asked, 1, 'asked, since only the check can tell whether it is about a date, and held')
  await users.touch(id, 'user')
  assert.equal(await considerInitiative(id, T, check), true, 'writing to Impulse answers it')
})
