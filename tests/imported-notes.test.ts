// Notes that came from a connected account: nothing sensitive is kept, what the person said comes first, and
// "Delete imported data" and the export cover every one of them. The read of a year of an account is gone (#304),
// but notes it left carry their source until the cleanup removes them, so these are seeded with one directly.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { memory, users } from '../src/db/repo.ts'
import { sensitive } from '../src/memory/sensitive.ts'
import { known } from '../src/memory/recall.ts'
import { deleteImportedData } from '../src/web/account.ts'
import { exportOf } from './helpers/export.ts'
import { scheduleView } from '../src/schedule/list.ts'
import { originOf } from '../src/agent/turn.ts'
import type { AgentEvent } from '../src/db/repo.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})
const person = async () => (await users.create(`+9198000071${String(++n).padStart(2, '0')}`, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `notes${n}@mail.impulse.you` }))
const notes = (userId: string) => q<{ id: string; kind: string; subject: string | null; text: string; source: string | null; updated_at: Date }>(`SELECT id, kind, subject, text, source, updated_at FROM memory_notes WHERE user_id = $1 ORDER BY kind, text`, [userId])
/** Notes under a source, as the read of the past year left them. */
const sourced = (userId: string, source: string, rows: Array<{ kind: string; subject: string; text: string }>) =>
  q(`INSERT INTO memory_notes (id, user_id, kind, subject, text, source) SELECT gen_random_uuid()::text, $1, n.kind, n.subject, n.text, $2 FROM jsonb_to_recordset($3::jsonb) AS n(kind text, subject text, text text)`, [userId, source, JSON.stringify(rows)])

test('sensitive values are caught and ordinary facts pass', () => {
  for (const s of [
    'Passport number K1234567 expires in 2031',
    'Aadhaar 1234 5678 9012 linked to the bank',
    'Paid with card 4111 1111 1111 1111',
    'Salary goes to account number 50100234567890',
    'SSN 123-45-6789 on the tax form',
    'PAN ABCPE1234F on the invoice',
    'IBAN GB82 WEST 1234 5698 7654 32 for rent',
    'Prescription for 500 mg amoxicillin from the clinic',
    'Blood test results came back on 3 Dec',
    'Therapy session every Thursday at 6pm',
  ]) assert.ok(sensitive(s), s)
  for (const s of [
    'Flight 6E 2341 to Goa on 12 Dec 2026 at 07:40, ₹4,520',
    'Ordered a 280 g Maggi pack on 3 Nov, order 403-1234567-1234567',
    'Paid the electricity bill of ₹2,310 with the card ending 4242',
    'Passport renewal appointment on 12 Jan 2027 at 10:30',
    'Dentist appointment on 12 Dec at 10:00',
    'Writes to Anjali Rao most weeks',
  ]) assert.equal(sensitive(s), undefined, s)
})

test('what the person said comes before what came from an account, in what the agent is shown', opts, async () => {
  const u = await person()
  await memory.add(u.id, 'preference', 'Vegetarian, no eggs', 'diet')
  await new Promise((r) => setTimeout(r, 10))
  // Enough read notes to fill the room on their own.
  await sourced(u.id, 'google:drive:me@gmail.com', Array.from({ length: 60 }, (_, i) => ({ kind: 'fact', subject: `project ${i}`, text: `Has been working on a long planning document number ${i} with many words in its title` })))
  const about = (await known(u.id, 'book dinner friday')).groups.find((g) => g.title === 'About them')!
  assert.equal(about.notes[0]!.text, 'Vegetarian, no eggs')
})

test('Delete imported data removes every note that came from an account and the birthdays planned from one; the export names the source', opts, async () => {
  const u = await person()
  await memory.add(u.id, 'preference', 'Aisle seats', 'flights')
  await memory.add(u.id, 'observation', 'Netflix renews on the 3rd', 'google')
  for (const step of ['mail', 'sent', 'calendar', 'contacts', 'tasks', 'drive', 'summary']) {
    await sourced(u.id, `google:${step}:me@gmail.com`, [{ kind: step === 'mail' || step === 'tasks' ? 'observation' : step === 'summary' ? 'summary' : 'person', subject: `${step} subject`, text: `Something read by the ${step} step` }])
  }
  await q(`INSERT INTO schedules (id, user_id, kind, title, cron, next_run_at, payload) VALUES (gen_random_uuid()::text, $1, 'birthday', 'Anjali''s birthday tomorrow', '0 10 13 3 *', now() + interval '90 days', '{}'), (gen_random_uuid()::text, $1, 'reminder', 'Call mum', NULL, now() + interval '1 day', '{}')`, [u.id])
  const file = await exportOf(u.id)
  const memo = file.table('memory.csv').rows
  const row = (words: string) => memo.find((r) => r.Note.includes(words))
  assert.deepEqual(row('Aisle seats'), { Kind: 'Preference', About: 'Flights', Note: 'Aisle seats', 'How Impulse knows it': 'From your chats with Impulse', 'Last updated': row('Aisle seats')!['Last updated'] })
  assert.equal(row('Something read by the sent step')!['How Impulse knows it'], 'Read from your Google account me@gmail.com')
  for (const step of ['mail', 'sent', 'calendar', 'contacts', 'tasks', 'drive']) assert.ok(row(`Something read by the ${step} step`), `the ${step} note is listed`)
  assert.ok(!row('Something read by the summary step'), 'an old summary of a read is not listed')
  assert.doesNotMatch(file.text('about-you.md'), /Something read by the summary step/, 'and is no profile')
  assert.equal(row('Netflix renews on the 3rd')!['How Impulse knows it'], 'Noticed in your Google account', 'an observation says it was noticed in a connected account, not said in chat')
  await deleteImportedData(u.id)
  assert.deepEqual((await notes(u.id)).map((x) => x.text), ['Aisle seats'])
  assert.deepEqual((await q<{ kind: string }>(`SELECT kind FROM schedules WHERE user_id = $1`, [u.id])).map((s) => s.kind), ['reminder'])
})

test('a birthday reminder says Impulse planned it and asks first, and is not taken as one they set', () => {
  const v = scheduleView({ id: 's', kind: 'birthday', title: 'Anjali\'s birthday is tomorrow', cron: '0 10 13 3 *', nextRunAt: new Date('2027-03-13T04:30:00Z'), payload: {} }, 'Asia/Kolkata')
  assert.equal(v.label, 'Birthday')
  assert.equal(v.byImpulse, true)
  assert.match(v.detail, /never sends wishes by itself/)
  assert.doesNotMatch(v.detail.replace(/\d{2}:\d{2}/g, ''), /[:;—]/)
  assert.doesNotMatch(v.detail, /contacts/, 'nothing plans these from contacts any more')
  const timer = { id: 'e', kind: 'timer', payload: { kind: 'birthday', title: 'x' }, createdAt: new Date() } as unknown as AgentEvent
  assert.deepEqual(originOf([timer]), { origin: 'reminder', userScheduled: false })
})

