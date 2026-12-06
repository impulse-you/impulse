// The nightly day job (memory/day.ts), Instinct's timeline: each local day a person wrote or had a task is kept once
// as short lines with times and apps, how they deal with Impulse is noted by subject, their active days are counted,
// and the first day writes the first profile. Everything is real but the model, which is scripted.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { jobs, memory, users, type Job } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { cleanDay, DAY_RULE, dayBefore, dayBounds, dayFor, dayJob, daysBehind, queueDayJobs } from '../src/memory/day.ts'
import { PROFILE_RULE } from '../src/memory/profile.ts'
import { ScriptedModel, uninstall, type Request } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0
beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
})
afterEach(() => uninstall())
after(async () => {
  if (hasDb) await closeDb()
})

async function person(timeZone = 'Asia/Kolkata') {
  const u = await users.create(`+9198000091${String(++n).padStart(2, '0')}`, { country: 'IN', timeZone, status: 'active', agentEmail: `day${n}@mail.impulse.you` })
  await users.update(u.id, { name: 'Mira Shah' })
  return u.id
}
const msg = (userId: string, at: string, direction: 'in' | 'out', body: string, channel = 'whatsapp') =>
  q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, created_at) VALUES (gen_random_uuid()::text, $1, $2, $3, 'text', $4, $5)`, [userId, channel, direction, body, new Date(at)])
const dayAnswer = (over: Record<string, unknown> = {}) => ({ day: '- 09:12 on WhatsApp. They asked for a table for four. Impulse booked one at 20:00.', style: [], profile: false, ...over })
const rows = (userId: string) => q<{ day: string; text: string }>(`SELECT to_char(day, 'YYYY-MM-DD') AS day, text FROM days WHERE user_id = $1 ORDER BY day`, [userId])
const input = (r: Request) => String((r.messages[0]!.content as string))

test('a day is the local day, even for someone far from UTC, and is kept once', opts, async () => {
  // Kiritimati is 14 hours ahead: its 5 December runs from 10:00 on the 4th to 10:00 on the 5th, UTC.
  const u = await person('Pacific/Kiritimati')
  assert.deepEqual(await dayBounds('2026-12-05', 'Pacific/Kiritimati'), { start: new Date('2026-12-04T10:00:00Z'), end: new Date('2026-12-05T10:00:00Z') })
  await msg(u, '2026-12-04T09:59:00Z', 'in', 'late on the 4th')
  await msg(u, '2026-12-04T10:30:00Z', 'in', 'book a table for four on Friday')
  await msg(u, '2026-12-04T10:31:00Z', 'out', 'Booked Olive at 20:00.')
  await msg(u, '2026-12-05T09:30:00Z', 'in', 'thanks, perfect', 'telegram')
  await msg(u, '2026-12-05T10:01:00Z', 'in', 'early on the 6th')
  const m = new ScriptedModel([], [dayAnswer(), { profile: 'Mira asked Impulse to book dinners (in their words).' }]).install()
  const out = await dayFor(u, '2026-12-05', { now: new Date('2026-12-06T00:00:00Z') })
  m.done()
  assert.equal(out.status, 'written')
  const asked = m.decisions[0]!
  assert.equal(asked.model, config.models.fast)
  assert.equal(asked.system, DAY_RULE)
  const shown = input(asked)
  assert.match(shown, /\[00:30 whatsapp\] Them: book a table for four on Friday/)
  assert.match(shown, /\[00:31 whatsapp\] Impulse: Booked Olive at 20:00\./)
  assert.match(shown, /\[23:30 telegram\] Them: thanks, perfect/)
  assert.doesNotMatch(shown, /late on the 4th|early on the 6th/)
  assert.match(shown, /Saturday, 5 December 2026, times in Pacific\/Kiritimati/)
  assert.deepEqual(await rows(u), [{ day: '2026-12-05', text: dayAnswer().day }])
  // Again: the row is there, so nothing is asked and nothing changes.
  new ScriptedModel([], []).install()
  assert.equal((await dayFor(u, '2026-12-05')).status, 'kept')
  assert.equal((await rows(u)).length, 1)
})

test('a day they neither wrote nor had a task asks nothing and keeps nothing; a task alone is enough', opts, async () => {
  const u = await person('America/New_York')
  await msg(u, '2026-12-05T15:00:00Z', 'out', 'Your reminder to call the bank.')
  new ScriptedModel([], []).install()
  assert.equal((await dayFor(u, '2026-12-05')).status, 'quiet')
  assert.deepEqual(await rows(u), [])
  await q(`INSERT INTO tasks (id, user_id, title, status, result, created_at, updated_at) VALUES ('t1', $1, 'Renew the car insurance', 'done', 'Renewed with the same insurer.', $2, $2)`, [u, new Date('2026-12-05T16:00:00Z')])
  const m = new ScriptedModel([], [dayAnswer({ day: '- 11:00. Impulse renewed their car insurance.' }), { profile: 'Has a car (from a task).' }]).install()
  assert.equal((await dayFor(u, '2026-12-05')).status, 'written')
  assert.match(input(m.decisions[0]!), /Tasks Impulse worked on that day:\n- "Renew the car insurance", started 11:00, done: Renewed with the same insurer\./)
})

test('active days are the distinct local days they wrote in the last 30, counted whatever the day held', opts, async () => {
  const u = await person('Asia/Kolkata')
  const now = new Date('2026-12-06T12:00:00Z')
  // 1 Dec twice, 3 Dec (19:00 UTC on the 2nd is 00:30 on the 3rd in India), 5 Dec; one 40 days ago; one day only Impulse wrote.
  await msg(u, '2026-12-01T04:00:00Z', 'in', 'a')
  await msg(u, '2026-12-01T09:00:00Z', 'in', 'b')
  await msg(u, '2026-12-02T19:00:00Z', 'in', 'c')
  await msg(u, '2026-12-05T04:00:00Z', 'in', 'd')
  await msg(u, '2026-10-27T04:00:00Z', 'in', 'old')
  await msg(u, '2026-12-04T04:00:00Z', 'out', 'nudge')
  new ScriptedModel([], []).install()
  const out = await dayFor(u, '2026-11-20', { now })
  assert.deepEqual([out.status, out.activeDays], ['quiet', 3])
  const row = (await users.byId(u))!
  assert.deepEqual([row.activeDays, row.activeAt?.toISOString()], [3, now.toISOString()])
})

test('how they deal with Impulse is noted by subject, rewritten in place, and a forgotten subject never comes back', opts, async () => {
  const u = await person()
  await memory.add(u, 'profile', 'Mira runs a bakery (in their words).')
  await msg(u, '2026-12-04T05:00:00Z', 'in', 'how do payments work? do you keep my card?')
  await msg(u, '2026-12-05T05:00:00Z', 'in', 'and how do payments work again?')
  const first = new ScriptedModel([], [dayAnswer({ style: [{ subject: 'before paying', text: 'Asked how payments work before the first order, 4 Dec.' }, { subject: 'waiting', text: 'Asked twice within a minute whether it was done.' }] })]).install()
  await dayFor(u, '2026-12-04')
  first.done()
  const style = async () => (await memory.ofKinds(u, ['style'])).map((x) => [x.subject, x.text, x.basis]).sort()
  assert.deepEqual(await style(), [['before paying', 'Asked how payments work before the first order, 4 Dec.', 'inferred'], ['waiting', 'Asked twice within a minute whether it was done.', 'inferred']])
  // They delete the note on waiting; the next day, the known note is shown to be updated, and the forgotten one is named.
  const waiting = (await memory.ofKinds(u, ['style'])).find((x) => x.subject === 'waiting')!
  await memory.forget(u, waiting.id)
  const second = new ScriptedModel([], [dayAnswer({ style: [{ subject: 'Before Paying', text: 'Asked how payments work on 4 and 5 Dec. Wants to know before the first order.' }, { subject: 'waiting', text: 'Asked again whether it was done.' }] })]).install()
  await dayFor(u, '2026-12-05')
  second.done()
  assert.match(input(second.decisions[0]!), /- before paying: Asked how payments work before the first order, 4 Dec\./)
  assert.match(input(second.decisions[0]!), /Forgotten subjects, never to be written again: waiting/)
  assert.deepEqual(await style(), [['before paying', 'Asked how payments work on 4 and 5 Dec. Wants to know before the first order.', 'inferred']])
})

test('the first day kept writes the first profile at once; later days only mark it due when the day changed it', opts, async () => {
  const u = await person()
  await memory.add(u, 'goal', 'Wants more customers for the bakery', 'work', 'said')
  await msg(u, '2026-12-04T05:00:00Z', 'in', 'find me a printer for flyers')
  const m = new ScriptedModel([], [dayAnswer(), { profile: 'Mira runs a bakery and wants more customers (in their words).' }]).install()
  const out = await dayFor(u, '2026-12-04')
  m.done()
  assert.equal(out.profile, 'written')
  const asked = m.decisions[1]!
  assert.deepEqual([asked.model, asked.system], [config.models.main, PROFILE_RULE])
  assert.match(input(asked), /Wants more customers for the bakery/)
  assert.match(input(asked), /Their last days with the assistant, newest first:\n.*04 Dec 2026\n- 09:12 on WhatsApp/)
  assert.equal((await memory.ofKinds(u, ['profile']))[0]!.text, 'Mira runs a bakery and wants more customers (in their words).')
  // A day that changed nothing about them leaves it; one that did marks it due, with no model call for it now.
  await msg(u, '2026-12-05T05:00:00Z', 'in', 'thanks')
  await msg(u, '2026-12-06T05:00:00Z', 'in', 'we are opening a second shop in March')
  const later = new ScriptedModel([], [dayAnswer(), dayAnswer({ profile: true })]).install()
  assert.equal((await dayFor(u, '2026-12-05')).profile, undefined)
  assert.equal((await users.byId(u))!.profileDueAt, null)
  assert.equal((await dayFor(u, '2026-12-06')).profile, 'due')
  later.done()
  assert.ok((await users.byId(u))!.profileDueAt)
})

test('a day keeps no code or sensitive line, and stays within its bounds', () => {
  const cleaned = cleanDay('09:00 on WhatsApp. They sent the code 482913 for the bank.\n- 10:00. Impulse booked a cab.\n- 11:00. Their card 4111 1111 1111 1111 was used.\n- 12:00. They mentioned their insulin dose.')
  assert.equal(cleaned, '- 09:00 on WhatsApp. They sent the code [a code] for the bank.\n- 10:00. Impulse booked a cab.')
  assert.ok(cleanDay(Array.from({ length: 200 }, (_, i) => `- ${i}:00. Something happened.`).join('\n')).length <= 2500)
  assert.equal(dayBefore('2026-03-01'), '2026-02-28')
})

test('the nightly pass takes those whose night has come, marks them on to their next 03:00, and keeps the day before', opts, async () => {
  const wrote = await person('Asia/Kolkata')
  const silent = await person('Asia/Kolkata')
  await users.update(silent, { activeAt: new Date('2026-12-01T00:00:00Z') })
  // 03:10 on 6 Dec in India; they wrote on the 5th.
  const now = new Date('2026-12-05T21:40:00Z')
  await q(`UPDATE users SET last_user_msg_at = $2 WHERE id = $1`, [wrote, new Date('2026-12-05T06:00:00Z')])
  await q(`UPDATE users SET last_user_msg_at = $2 WHERE id = $1`, [silent, new Date('2026-11-20T06:00:00Z')])
  assert.equal(await daysBehind(now), 2)
  assert.equal(await queueDayJobs(now, 10), 1)
  const queued = await jobs.pending(wrote, 'day')
  assert.deepEqual(queued.map((j) => j.payload), [{ at: now.getTime() }])
  assert.deepEqual(await jobs.pending(silent, 'day'), [])
  const next = await q<{ id: string; next: Date }>(`SELECT id, next_day_at AS next FROM users WHERE id = ANY($1) ORDER BY id`, [[wrote, silent]])
  assert.ok(next.every((r) => r.next.toISOString() === '2026-12-06T21:30:00.000Z'), 'both at their next 03:00')
  assert.equal(await daysBehind(now), 0)
  // The job keeps the 5th, from the claim's moment, whenever it runs.
  await msg(wrote, '2026-12-05T06:00:00Z', 'in', 'order more flour')
  const m = new ScriptedModel([], [dayAnswer(), { profile: 'Mira orders flour.' }]).install()
  await dayJob({ ...queued[0]!, kind: 'day' } as Job)
  m.done()
  assert.deepEqual((await rows(wrote)).map((r) => r.day), ['2026-12-05'])
})

test('someone who wrote in the last month but whose active days were never counted is taken once to count them', opts, async () => {
  const u = await person('Europe/London')
  const now = new Date('2026-12-06T03:30:00Z')
  await q(`UPDATE users SET last_user_msg_at = $2 WHERE id = $1`, [u, new Date('2026-11-25T10:00:00Z')])
  await msg(u, '2026-11-25T10:00:00Z', 'in', 'hello')
  assert.equal(await queueDayJobs(now, 10), 1)
  const [job] = await jobs.pending(u, 'day')
  new ScriptedModel([], []).install()
  await dayJob(job!)
  assert.equal((await users.byId(u))!.activeDays, 1)
  assert.deepEqual(await rows(u), [])
})

test('the day pass falling behind shows on its capacity gauge, as hours to reach everyone due', opts, async () => {
  const { gauges } = await import('../src/capacity.ts')
  const gauge = gauges.find((g) => g.name === 'Nightly day pass')!
  for (let i = 0; i < 3; i++) await person()
  process.env.IMPULSE_DAY_BATCH = '1'
  try {
    const r = (await gauge.read({ since: new Date(), now: new Date() } as never))!
    // Three people due at one a minute: three minutes, a twentieth of an hour.
    assert.deepEqual([r.used, r.limit, r.unit, r.note], [0.1, 6, 'hours to reach everyone due', '3 person(s) due'])
  } finally {
    delete process.env.IMPULSE_DAY_BATCH
  }
})
