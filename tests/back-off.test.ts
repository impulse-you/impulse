// The back-off. When the last check-ins went unanswered, Impulse stops piling more on. Two things it got wrong on
// the owner's account (2026-12-10): one check-in sent as a text and its link counted as two unanswered, so a single
// check-in silenced the rest of the day; and what it silenced included the note the evening before an event and a
// deadline, which are about a date and not about whether the last message was answered. The other assistant, read
// and not replied to all day as well, sent both.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, messages, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { heldBack, sendToUser } from '../src/agent/outbox.ts'
import { BACK_OFF_AFTER, mayDeliver } from '../src/agent/policy.ts'
import { originOf } from '../src/agent/turn.ts'
import { considerEvening, considerInitiative } from '../src/worker.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const tg = new FakeChannel('telegram')
// Noon and eight in the evening in India, a Thursday.
const NOON = new Date('2026-12-10T06:30:00Z')
const EVENING = new Date('2026-12-10T14:30:00Z')

async function person(): Promise<User> {
  const u = await users.create('+919800000601', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'backoff1@mail.impulse.you' })
  await identities.upsert(u.id, 'telegram', 'tg-601')
  await q(`UPDATE users SET last_user_msg_at = $2 WHERE id = $1`, [u.id, new Date(NOON.getTime() - 20 * 3600_000)])
  return (await users.byId(u.id))!
}
/** A check-in that went out at `at`, in `bubbles` messages of one wake (`job`), or of none on record. */
async function checkedIn(u: User, at: Date, bubbles: number, job?: string) {
  for (let i = 0; i < bubbles; i++) {
    const id = await messages.add({ userId: u.id, groupId: null, channel: 'telegram', direction: 'out', providerId: `out-${job ?? 'none'}-${at.getTime()}-${i}`, replyTo: null, kind: 'text', body: i ? 'https://example.com/login' : 'Today is the day to verify the domain.', meta: { origin: 'checkin', ...(job ? { job } : {}) }, taskId: null })
    await q(`UPDATE messages SET created_at = $2 WHERE id = $1`, [id, new Date(at.getTime() + i * 1000)])
  }
}
const raised = (userId: string) => q<{ payload: { reason?: string; kind?: string } }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'initiative' ORDER BY created_at`, [userId])
const noted = (userId: string) => q<{ payload: { reason?: string; evening?: boolean } }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'initiative_check' ORDER BY created_at`, [userId])

before(() => {
  process.env.IMPULSE_TYPING_DELAY = '0'
  process.env.IMPULSE_LIMITS = '0'
})
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  tg.sent.length = 0
  setChannels({ get: (k) => ({ telegram: tg } as Record<string, FakeChannel>)[k] })
})
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

test('a check-in counts once however many messages it went out in, for the back-off and for the day\'s share', opts, async () => {
  const u = await person()
  assert.equal(BACK_OFF_AFTER, 2)
  // One check-in, sent as a text and its link: one unanswered, not two.
  await checkedIn(u, new Date(NOON.getTime() - 3 * 3600_000), 2, 'job-a')
  assert.equal(await heldBack(u, NOON), undefined)
  // A second one they did not answer either: now it backs off.
  await checkedIn(u, new Date(NOON.getTime() - 2 * 3600_000), 3, 'job-b')
  assert.equal(await heldBack(u, NOON), 'back_off')
  // They write: nothing is unanswered, and the two check-ins are two of the day's three, not five.
  await q(`UPDATE users SET last_user_msg_at = $2 WHERE id = $1`, [u.id, new Date(NOON.getTime() - 3600_000)])
  assert.equal(await heldBack((await users.byId(u.id))!, NOON), undefined)
  await checkedIn(u, new Date(NOON.getTime() - 1800_000), 2, 'job-c')
  assert.equal(await heldBack((await users.byId(u.id))!, NOON), 'daily_cap')
  // A message with no wake on record (one from before wakes were recorded) counts as one of its own, as before.
  await q(`DELETE FROM messages WHERE user_id = $1`, [u.id])
  await checkedIn(u, new Date(NOON.getTime() - 1500_000), 2)
  assert.equal(await heldBack((await users.byId(u.id))!, NOON), 'back_off')
})

test('backed off, what has a date is still raised, and what has none is held with a note of why', opts, async () => {
  const u = await person()
  await checkedIn(u, new Date(NOON.getTime() - 3 * 3600_000), 1, 'job-a')
  await checkedIn(u, new Date(NOON.getTime() - 2 * 3600_000), 1, 'job-b')
  assert.equal(await heldBack(u, NOON), 'back_off')
  // A reply nobody is waiting on any more, a new mail, an idea: held, as before, and noted.
  for (const kind of ['follow_up', 'mail', 'idea', 'work'] as const) assert.equal(await considerInitiative(u.id, NOON, async () => ({ worth: true, kind, reason: `Something of kind ${kind}` })), false, kind)
  assert.equal((await raised(u.id)).length, 0)
  assert.match((await noted(u.id)).at(-1)!.payload.reason ?? '', /held back \(back_off\)/)
  // Their car's cover runs out and the insurer wants an inspection first: that is about the date, not about them.
  assert.equal(await considerInitiative(u.id, NOON, async () => ({ worth: true, kind: 'time_sensitive', reason: 'The insurer needs the inspection before the cover ends on the 24th.' })), true)
  assert.deepEqual((await raised(u.id)).map((e) => e.payload.kind), ['time_sensitive'])
  // The day's share is a different matter: past it nothing is decided at all.
  await q(`UPDATE users SET last_user_msg_at = $2 WHERE id = $1`, [u.id, new Date(NOON.getTime() - 600_000)])
  await checkedIn(u, new Date(NOON.getTime() - 300_000), 1, 'job-c')
  assert.equal(await heldBack((await users.byId(u.id))!, NOON), 'daily_cap')
  let asked = 0
  assert.equal(await considerInitiative(u.id, NOON, async () => (asked++, { worth: true, kind: 'time_sensitive', reason: 'x' })), false)
  assert.equal(asked, 0)
})

test('backed off, the note the evening before something still goes, the weekend one does not, and a held evening is noted', opts, async () => {
  const u = await person()
  await checkedIn(u, new Date(EVENING.getTime() - 9 * 3600_000), 2, 'job-a')
  await checkedIn(u, new Date(EVENING.getTime() - 7 * 3600_000), 1, 'job-b')
  assert.equal(await heldBack(u, EVENING), 'back_off')
  // Thursday evening: the weekend question is a light one, and waits until they are answering again.
  assert.equal(await considerEvening(u, EVENING, async () => ({ worth: true, kind: 'weekend', reason: 'Any plans for the weekend?' })), false)
  const last = (await noted(u.id)).at(-1)!.payload
  assert.deepEqual([last.evening, /held back \(back_off\)/.test(last.reason ?? '')], [true, true], 'it can be seen why the evening said nothing')
  // Tomorrow has something on it: they are told the evening before, answered or not.
  assert.equal(await considerEvening(u, EVENING, async () => ({ worth: true, kind: 'night_before', reason: 'Tomorrow, 4 to 7 PM, the AI Cafe at House of Starts.' })), true)
  assert.deepEqual((await raised(u.id)).map((e) => e.payload.kind), ['night_before'])
})

test('a wake for what has a date is sent though backed off, within the day\'s share and never at night', opts, async () => {
  const ev = (kind: string, payload: unknown) => ({ id: 'e', userId: 'u', kind, payload, createdAt: new Date(), consumedAt: null }) as never
  assert.deepEqual(originOf([ev('initiative', { reason: 'x', kind: 'night_before' })]), { origin: 'checkin', userScheduled: false, dated: true })
  assert.deepEqual(originOf([ev('initiative', { reason: 'x', kind: 'time_sensitive' })]), { origin: 'checkin', userScheduled: false, dated: true })
  for (const kind of ['mail', 'follow_up', 'idea', 'weekend', 'work', 'people']) assert.deepEqual(originOf([ev('initiative', { reason: 'x', kind })]), { origin: 'checkin', userScheduled: false }, kind)
  const base = { channel: 'telegram', timeZone: 'Asia/Kolkata', lastUserMsgAt: null, unpromptedToday: 0, hasLink: false, origin: 'checkin' as const }
  assert.deepEqual(mayDeliver({ ...base, now: NOON, unansweredUnprompted: 5 }), { ok: false, reason: 'back_off' })
  assert.deepEqual(mayDeliver({ ...base, now: NOON, unansweredUnprompted: 5, dated: true }), { ok: true })
  assert.deepEqual(mayDeliver({ ...base, now: NOON, unansweredUnprompted: 5, unpromptedToday: 3, dated: true }), { ok: false, reason: 'daily_cap' })
  assert.deepEqual(mayDeliver({ ...base, now: new Date('2026-12-10T20:30:00Z'), unansweredUnprompted: 0, dated: true }), { ok: false, reason: 'quiet_hours' })
  if (!hasDb) return
  const u = await person()
  await checkedIn(u, new Date(Date.now() - 3 * 3600_000), 1, 'job-a')
  await checkedIn(u, new Date(Date.now() - 2 * 3600_000), 1, 'job-b')
  const day = new Date('2026-12-10T06:30:00Z')
  await q(`UPDATE messages SET created_at = $2::timestamptz - interval '2 hours' WHERE user_id = $1`, [u.id, day])
  await q(`UPDATE users SET last_user_msg_at = $2::timestamptz - interval '20 hours' WHERE id = $1`, [u.id, day])
  const who = (await users.byId(u.id))!
  assert.deepEqual((await sendToUser(who, { kind: 'text', text: 'Any plans this weekend?' }, { origin: 'checkin', now: day })).blocked, { ok: false, reason: 'back_off' })
  assert.equal((await sendToUser(who, { kind: 'text', text: 'Tomorrow, 4 to 7 PM, the AI Cafe at House of Starts.' }, { origin: 'checkin', dated: true, now: day })).sent, true)
})
