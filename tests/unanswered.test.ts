// Check-ins that went unanswered hold nothing back (the owner's decision of 2026-12-11). There used to be a
// back-off: after two unanswered check-in messages Impulse started nothing more until the person wrote. On the
// owner's account (2026-12-10) one check-in, sent as a text and its link, was those two messages, and it silenced
// a deadline and the note about the next day's event. Most check-ins need no answer, so not replying is not
// ignoring, and the product being matched has no such pause.
//
// Nor is there a share of the day (the same decision, a little later): a count that does not know what matters
// held a deadline behind three lighter things, and the product being matched sent five that day. What is left is
// one ceiling far above an ordinary day, there to stop a fault from flooding someone, counted by check-in and not
// by message. Reaching it is told to the people who run Impulse.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, messages, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { heldBack, sendToUser } from '../src/agent/outbox.ts'
import { MOST_CHECKINS_A_DAY, mayDeliver } from '../src/agent/policy.ts'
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
  assert.deepEqual(mayDeliver({ origin: 'checkin', channel: 'telegram', timeZone: 'Asia/Kolkata', lastUserMsgAt: null, unpromptedToday: 4, hasLink: false, now: NOON }), { ok: true })
})

test('the evening before something they are told, answered or not, on a day that already had several check-ins', opts, async () => {
  const u = await person()
  // Five check-ins today already, as the other assistant sent the owner on 10 December.
  for (let i = 0; i < 5; i++) await checkedIn(u, new Date(EVENING.getTime() - (10 - i) * 3600_000), 2, `job-${i}`)
  assert.equal(await heldBack(u, EVENING), undefined)
  assert.equal(await considerEvening(u, EVENING, async () => ({ worth: true, kind: 'night_before', reason: 'Tomorrow, 4 to 7 PM, the AI Cafe at House of Starts.' })), true)
  assert.deepEqual((await raised(u.id)).map((e) => e.payload.kind), ['night_before'])
  assert.deepEqual(mayDeliver({ origin: 'checkin', channel: 'telegram', timeZone: 'Asia/Kolkata', lastUserMsgAt: null, unpromptedToday: 6, hasLink: false, now: EVENING }), { ok: true })
})

test('one ceiling far above an ordinary day stops a fault from flooding someone, counts a check-in once, and is told to the owner', opts, async () => {
  const u = await person()
  assert.equal(MOST_CHECKINS_A_DAY, 8)
  // Seven check-ins today as fifteen messages: seven, not fifteen.
  for (let i = 0; i < 7; i++) await checkedIn(u, new Date(NOON.getTime() - (3 - i * 0.25) * 3600_000), i === 0 ? 3 : 2, `job-${i}`)
  assert.equal(await heldBack(u, NOON), undefined)
  // The eighth is the ceiling: nothing more is decided, sent or left without a trace, and the owner hears once.
  await checkedIn(u, new Date(NOON.getTime() - 600_000), 1, 'job-7')
  assert.equal(await heldBack(u, NOON), 'daily_cap')
  const said: string[] = []
  const was = console.error
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(' '))
  let asked = 0
  try {
    assert.equal(await considerInitiative(u.id, NOON, async () => (asked++, { worth: true, kind: 'time_sensitive', reason: 'x' })), false)
    assert.equal(await considerEvening(u, EVENING, async () => (asked++, { worth: true, kind: 'night_before', reason: 'x' })), false)
  } finally {
    console.error = was
  }
  assert.equal(asked, 0)
  assert.deepEqual((await noted(u.id)).map((e) => [e.payload.reason, e.payload.evening ?? false]), [['held back (daily_cap)', false], ['held back (daily_cap)', true]])
  const alerts = said.filter((l) => l.startsWith('[alert]'))
  assert.match(alerts[0] ?? '', /reached the ceiling of 8 check-ins in a day for one person/)
  assert.doesNotMatch((alerts[0] ?? '').replace('[alert] ', ''), /[:;—]/, 'copy the owner reads')
  assert.deepEqual((await sendToUser(u, { kind: 'text', text: 'One more thing.' }, { origin: 'checkin', now: NOON })).blocked, { ok: false, reason: 'daily_cap' })
  // Yesterday's do not count today, and a message with no wake on record counts as one of its own, as before.
  await q(`DELETE FROM messages WHERE user_id = $1`, [u.id])
  await checkedIn(u, new Date(NOON.getTime() - DAY), 20, 'job-y')
  for (let i = 0; i < 7; i++) await checkedIn(u, new Date(NOON.getTime() - (i + 1) * 300_000), 1)
  assert.equal(await heldBack(u, NOON), undefined)
  await checkedIn(u, new Date(NOON.getTime() - 60_000), 1)
  assert.equal(await heldBack(u, NOON), 'daily_cap')
})

test('no check-in is decided for someone whose replies have stopped for the day', opts, async () => {
  const u = await person()
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd, created_at) VALUES (gen_random_uuid(), $1, 'm', 'x', 0, 0, 0, 0, 99, $2)`, [u.id, new Date(NOON.getTime() - 3600_000)])
  let asked = 0
  assert.equal(await considerInitiative(u.id, NOON, async () => (asked++, { worth: true, kind: 'time_sensitive', reason: 'x' })), false)
  assert.equal(await considerEvening(u, EVENING, async () => (asked++, { worth: true, kind: 'night_before', reason: 'x' })), false)
  assert.equal(asked, 0, 'the model is not asked')
  assert.equal((await events.pending(u.id)).length, 0, 'and nothing is raised')
  // The next day it is decided as ever.
  assert.equal(await considerInitiative(u.id, new Date(NOON.getTime() + 86400_000), async () => (asked++, { worth: true, kind: 'time_sensitive', reason: 'x' })), true)
})
