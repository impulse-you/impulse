// Check-ins that went unanswered hold nothing back (the owner's decision of 2026-12-11). There used to be a
// back-off: after two unanswered check-in messages Impulse started nothing more until the person wrote. On the
// owner's account (2026-12-10) one check-in, sent as a text and its link, was those two messages, and it silenced
// a deadline and the note about the next day's event. Most check-ins need no answer, so not replying is not
// ignoring, and the product being matched has no such pause. What holds check-ins is the day's share, counted by
// check-in and not by message, and the quiet hours.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, messages, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { heldBack, sendToUser } from '../src/agent/outbox.ts'
import { DAILY_UNPROMPTED_CAP, mayDeliver } from '../src/agent/policy.ts'
import { considerEvening, considerInitiative } from '../src/worker.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const tg = new FakeChannel('telegram')
// Noon and eight in the evening in India, a Thursday.
const NOON = new Date('2026-12-10T06:30:00Z')
const EVENING = new Date('2026-12-10T14:30:00Z')
const DAY = 24 * 3600_000

async function person(): Promise<User> {
  const u = await users.create('+919800000601', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'unanswered1@mail.impulse.you' })
  await identities.upsert(u.id, 'telegram', 'tg-601')
  // They last wrote three days ago, and have answered nothing since.
  await q(`UPDATE users SET last_user_msg_at = $2 WHERE id = $1`, [u.id, new Date(NOON.getTime() - 3 * DAY)])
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

test('check-ins nobody answered hold back nothing: the next one is decided, raised and sent, whatever its kind', opts, async () => {
  const u = await person()
  // Four check-ins over the last two days, none answered, two of them today.
  await checkedIn(u, new Date(NOON.getTime() - DAY - 5 * 3600_000), 2, 'job-a')
  await checkedIn(u, new Date(NOON.getTime() - DAY - 2 * 3600_000), 1, 'job-b')
  await checkedIn(u, new Date(NOON.getTime() - 3 * 3600_000), 2, 'job-c')
  await checkedIn(u, new Date(NOON.getTime() - 2 * 3600_000), 1, 'job-d')
  assert.equal(await heldBack(u, NOON), undefined)
  // A thing with a date and a thing with none are raised alike.
  for (const kind of ['time_sensitive', 'follow_up', 'mail'] as const) assert.equal(await considerInitiative(u.id, NOON, async () => ({ worth: true, kind, reason: `Something of kind ${kind}` })), true, kind)
  assert.deepEqual((await raised(u.id)).map((e) => e.payload.kind), ['time_sensitive', 'follow_up', 'mail'])
  // And sent: nothing in the send rule looks at whether they answered.
  assert.equal((await sendToUser(u, { kind: 'text', text: 'The insurer needs the inspection before the cover ends on the 24th.' }, { origin: 'checkin', now: NOON })).sent, true)
  assert.deepEqual(mayDeliver({ origin: 'checkin', channel: 'telegram', timeZone: 'Asia/Kolkata', lastUserMsgAt: null, unpromptedToday: 2, hasLink: false, now: NOON }), { ok: true })
})

test('the evening before something they are told, answered or not, and a held evening leaves a note of why', opts, async () => {
  const u = await person()
  await checkedIn(u, new Date(EVENING.getTime() - 9 * 3600_000), 2, 'job-a')
  await checkedIn(u, new Date(EVENING.getTime() - 7 * 3600_000), 1, 'job-b')
  assert.equal(await considerEvening(u, EVENING, async () => ({ worth: true, kind: 'night_before', reason: 'Tomorrow, 4 to 7 PM, the AI Cafe at House of Starts.' })), true)
  assert.deepEqual((await raised(u.id)).map((e) => e.payload.kind), ['night_before'])
  // A third check-in today uses the day's share: now the evening is held, without asking any model, and says so.
  await checkedIn(u, new Date(EVENING.getTime() - 3600_000), 1, 'job-c')
  let asked = 0
  assert.equal(await considerEvening(u, EVENING, async () => (asked++, { worth: true, kind: 'night_before', reason: 'x' })), false)
  assert.equal(asked, 0)
  const last = (await noted(u.id)).at(-1)!.payload
  assert.deepEqual([last.evening, last.reason], [true, 'held back (daily_cap)'])
})

test('a check-in counts once in the day\'s share, however many messages it went out in', opts, async () => {
  const u = await person()
  assert.equal(DAILY_UNPROMPTED_CAP, 3)
  // Two check-ins today, as five messages: two of the day's three, not five.
  await checkedIn(u, new Date(NOON.getTime() - 3 * 3600_000), 2, 'job-a')
  await checkedIn(u, new Date(NOON.getTime() - 2 * 3600_000), 3, 'job-b')
  assert.equal(await heldBack(u, NOON), undefined)
  await checkedIn(u, new Date(NOON.getTime() - 3600_000), 2, 'job-c')
  assert.equal(await heldBack(u, NOON), 'daily_cap')
  assert.deepEqual((await sendToUser(u, { kind: 'text', text: 'One more thing.' }, { origin: 'checkin', now: NOON })).blocked, { ok: false, reason: 'daily_cap' })
  // Yesterday's do not count today, and a message with no wake on record counts as one of its own, as before.
  await q(`DELETE FROM messages WHERE user_id = $1`, [u.id])
  await checkedIn(u, new Date(NOON.getTime() - DAY), 4, 'job-y')
  await checkedIn(u, new Date(NOON.getTime() - 1800_000), 2)
  assert.equal(await heldBack(u, NOON), undefined)
  await checkedIn(u, new Date(NOON.getTime() - 900_000), 1)
  assert.equal(await heldBack(u, NOON), 'daily_cap')
})
