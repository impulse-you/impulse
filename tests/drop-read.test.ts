// What the year-long Google read stored is dropped (memory/dropread.ts, scripts/drop-read-data.ts): its notes, the
// old mail history, the birthday reminders it planned, and the profile written partly from them, which is written
// again from what is left. What the person said, orders, copies of mail and calendar, the regular look and
// everything learned in chat stay.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { dropAllReadData, dropReadData } from '../src/memory/dropread.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

let n = 0
const someone = async () => (await users.create(`+4479000014${String(++n).padStart(2, '0')}`, { status: 'active', timeZone: 'Europe/London', agentEmail: `dr${n}@mail.impulse.you` })).id
const note = (userId: string, kind: string, text: string, o: { subject?: string; source?: string; basis?: string } = {}) =>
  q(`INSERT INTO memory_notes (id, user_id, kind, subject, text, source, basis) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)`, [userId, kind, o.subject ?? null, text, o.source ?? null, o.basis ?? null])
const notes = async (userId: string) => (await q<{ text: string }>(`SELECT text FROM memory_notes WHERE user_id = $1 ORDER BY text`, [userId])).map((r) => r.text)
const birthdays = async (userId: string) => (await q<{ title: string }>(`SELECT title FROM schedules WHERE user_id = $1 ORDER BY title`, [userId])).map((r) => r.title)

/** A person with what the read left, and what must stay. */
async function readPerson() {
  const u = await someone()
  // What the read stored.
  await note(u, 'person', 'Writes to Anjali Rao most weeks', { subject: 'Anjali Rao', source: 'google:sent:me@gmail.com' })
  await note(u, 'fact', 'Yoga every Tuesday at 19:00', { subject: 'routine', source: 'google:calendar:me@gmail.com' })
  await note(u, 'observation', 'Ordered groceries on 3 Nov', { subject: 'history', source: 'google:mail:me@gmail.com' })
  await note(u, 'observation', 'Open to-do in Google Tasks: "Renew passport"', { subject: 'to-do', source: 'google:tasks:me@gmail.com' })
  await note(u, 'summary', 'Close to Anjali. Does yoga on Tuesdays.', { source: 'google:summary' })
  await note(u, 'preference', 'Signs off emails as "Cheers, V"', { subject: 'email sign-off', source: 'google:sent:me@gmail.com' })
  // The old mail history, from before sources were kept.
  await note(u, 'observation', 'Flew to Lisbon on 2 Feb', { subject: 'history' })
  // A read note the person has since confirmed: theirs now.
  await note(u, 'fact', 'Works at the studio on Fridays', { subject: 'work', source: 'google:calendar:me@gmail.com', basis: 'said' })
  // What stays.
  await note(u, 'preference', 'Likes window seats', { basis: 'said' })
  await note(u, 'observation', 'A dentist booking came in for Friday', { subject: 'google' })
  await note(u, 'observation', 'Said the train was late', { subject: 'chat' })
  await note(u, 'profile', 'Tom does yoga on Tuesdays (from their calendar).')
  await q(`INSERT INTO schedules (id, user_id, kind, title, payload) VALUES (gen_random_uuid(), $1, 'birthday', 'Anjali birthday', '{"source":"google:contacts:me@gmail.com"}'),
    (gen_random_uuid(), $1, 'birthday', 'Mum birthday', '{"name":"Mum"}'), (gen_random_uuid(), $1, 'reminder', 'Call mum', NULL)`, [u])
  await q(`INSERT INTO orders (id, user_id, item, seller, status, ordered_at, source) VALUES (gen_random_uuid(), $1, 'Groceries', 'Fresh Mart', 'placed', now(), 'mail')`, [u])
  return u
}
const KEPT = ['A dentist booking came in for Friday', 'Likes window seats', 'Said the train was late', 'Works at the studio on Fridays']

test('the read\'s notes, history, planned birthdays and the profile go; what they said and everything else stays', opts, async () => {
  const u = await readPerson()
  const out = await dropReadData(u)
  assert.deepEqual(out, { notes: { observation: 3, person: 1, fact: 1, summary: 1, preference: 1 }, keptSaid: 1, profile: 1, birthdays: 1 })
  assert.deepEqual(await notes(u), KEPT)
  assert.deepEqual(await birthdays(u), ['Call mum', 'Mum birthday'], 'a birthday they set themselves stays')
  assert.equal((await q(`SELECT 1 FROM orders WHERE user_id = $1`, [u])).length, 1, 'orders stay')
  assert.ok((await users.byId(u))!.profileDueAt, 'the profile is written again from what is left')
})

test('a dry run says what it would drop and changes nothing, and a second run changes nothing', opts, async () => {
  const u = await readPerson()
  const dry = await dropReadData(u, { dryRun: true })
  assert.deepEqual(dry, { notes: { observation: 3, person: 1, fact: 1, summary: 1, preference: 1 }, keptSaid: 1, profile: 1, birthdays: 1 })
  assert.equal((await notes(u)).length, 12)
  assert.equal((await birthdays(u)).length, 3)
  assert.equal((await users.byId(u))!.profileDueAt, null)
  await dropReadData(u)
  const due = (await users.byId(u))!.profileDueAt
  assert.deepEqual(await dropReadData(u), { notes: {}, keptSaid: 1, profile: 0, birthdays: 0 })
  assert.deepEqual(await notes(u), KEPT)
  assert.equal((await users.byId(u))!.profileDueAt?.getTime(), due?.getTime(), 'not marked due again')
})

test('someone the read never touched is left as they are, profile included', opts, async () => {
  const u = await someone()
  await note(u, 'profile', 'Tom likes window seats (in their words).')
  await note(u, 'preference', 'Likes window seats', { basis: 'said' })
  assert.deepEqual(await dropReadData(u), { notes: {}, keptSaid: 0, profile: 0, birthdays: 0 })
  assert.equal((await notes(u)).length, 2)
  assert.equal((await users.byId(u))!.profileDueAt, null)
})

test('everyone, in batches: each person the read touched is cleaned, and nobody else', opts, async () => {
  const a = await readPerson()
  const b = await readPerson()
  const c = await readPerson()
  const untouched = await someone()
  await note(untouched, 'profile', 'Untouched profile.')
  const out = await dropAllReadData({ batch: 2 })
  assert.deepEqual(out, { people: 3, notes: { observation: 9, person: 3, fact: 3, summary: 3, preference: 3 }, keptSaid: 3, profile: 3, birthdays: 3 })
  for (const u of [a, b, c]) assert.deepEqual(await notes(u), KEPT)
  assert.deepEqual(await notes(untouched), ['Untouched profile.'])
  assert.deepEqual(await dropAllReadData({ batch: 2 }), { people: 0, notes: {}, keptSaid: 0, profile: 0, birthdays: 0 }, 'a second run finds no one')
  // A dry run over everyone changes nothing.
  const d = await readPerson()
  assert.equal((await dropAllReadData({ batch: 2, dryRun: true })).people, 1)
  assert.equal((await notes(d)).length, 12)
})
