// Notes read from a connected account (connect/read.ts): each step writes its own notes under its source, so a rerun
// replaces them and never doubles them, what the person said or forgot wins, nothing sensitive is kept, and
// "Delete imported data" and the export cover every one of them.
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
const SENT = 'google:sent:me@gmail.com'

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

test('a step\'s rerun replaces its own notes, keeps what it found again as it was, and never doubles one', opts, async () => {
  const u = await person()
  await memory.replaceFrom(u.id, 'google:contacts:me@gmail.com', [{ kind: 'person', subject: 'Sam', text: 'Sam is a starred contact' }])
  const first = await memory.replaceFrom(u.id, SENT, [{ kind: 'person', subject: 'Anjali Rao', text: 'Writes to Anjali Rao most weeks' }, { kind: 'preference', subject: 'email sign-off', text: 'Signs emails Cheers, V' }])
  assert.deepEqual(first, { kept: 2, added: 2, removed: 0, left: 0 })
  const [anjali] = (await notes(u.id)).filter((x) => x.subject === 'Anjali Rao')
  await new Promise((r) => setTimeout(r, 20))
  const again = await memory.replaceFrom(u.id, SENT, [{ kind: 'person', subject: 'Anjali  Rao', text: 'writes to Anjali Rao most weeks.' }, { kind: 'preference', subject: 'email tone', text: 'Short, warm emails' }, { kind: 'preference', subject: 'email tone', text: 'Short, warm emails' }])
  assert.deepEqual(again, { kept: 2, added: 1, removed: 1, left: 0 })
  const now = await notes(u.id)
  assert.deepEqual(now.map((x) => [x.kind, x.subject, x.source]), [['person', 'Sam', 'google:contacts:me@gmail.com'], ['person', 'Anjali Rao', SENT], ['preference', 'email tone', SENT]])
  const kept = now.find((x) => x.subject === 'Anjali Rao')!
  assert.deepEqual([kept.id, kept.updated_at.getTime()], [anjali!.id, anjali!.updated_at.getTime()], 'found again, left as it was')
  // Two runs of the same step at once still leave one copy of each note.
  await Promise.all([1, 2, 3].map(() => memory.replaceFrom(u.id, SENT, [{ kind: 'fact', subject: 'work', text: 'Works at a design studio' }])))
  assert.deepEqual((await memory.fromSource(u.id, SENT)).map((x) => x.text), ['Works at a design studio'])
  assert.equal((await memory.fromSource(u.id, 'google:')).length, 2)
})

test('what the person said, corrected or forgot wins over what is read again', opts, async () => {
  const u = await person()
  await memory.add(u.id, 'person', 'Priya is their wife and is allergic to peanuts', 'Priya')
  await memory.add(u.id, 'fact', 'Lives in Bandra, Mumbai', 'home')
  const read = [
    { kind: 'person', subject: 'Priya', text: 'Priya is a starred contact' },
    { kind: 'person', subject: 'Dev', text: 'Dev is a starred contact; birthday 3 March' },
    { kind: 'person', subject: 'Kabir', text: 'Kabir is a starred contact' },
    { kind: 'fact', subject: 'home', text: 'Home looks like Pune, from the calendar' },
    { kind: 'fact', subject: 'work', text: 'Works near Lower Parel' },
    { kind: 'fact', subject: 'documents', text: 'Passport number K1234567 is in a mail from 2024' },
  ]
  const r = await memory.replaceFrom(u.id, 'google:calendar:me@gmail.com', read)
  assert.deepEqual([r.added, r.left], [3, 3], 'their own Priya and home stay theirs, and the passport number is never written')
  // They correct one and forget another; the step then runs again with the same findings.
  const dev = (await notes(u.id)).find((x) => x.subject === 'Dev')!
  await memory.update(u.id, dev.id, 'Dev is their brother; birthday 3 March')
  const kabir = (await notes(u.id)).find((x) => x.subject === 'Kabir')!
  await memory.forget(u.id, kabir.id)
  await memory.replaceFrom(u.id, 'google:calendar:me@gmail.com', read)
  const now = await notes(u.id)
  assert.deepEqual(now.map((x) => [x.subject, x.text, x.source]), [
    ['home', 'Lives in Bandra, Mumbai', null],
    ['work', 'Works near Lower Parel', 'google:calendar:me@gmail.com'],
    ['Dev', 'Dev is their brother; birthday 3 March', null],
    ['Priya', 'Priya is their wife and is allergic to peanuts', null],
  ])
  assert.doesNotMatch(JSON.stringify(await q(`SELECT payload FROM events WHERE user_id = $1`, [u.id])), /Kabir|starred/, 'only a hash of what was forgotten is kept')
})

test('the old read of the past year is replaced, not doubled, and history can be dated back', opts, async () => {
  const u = await person()
  await memory.add(u.id, 'observation', 'Uber to the airport at 05:10 on 12 Oct', 'history')
  await memory.add(u.id, 'observation', 'Netflix renews on the 3rd', 'google')
  const at = new Date(Date.now() - 30 * 86400_000)
  const r = await memory.replaceFrom(u.id, 'google:mail:me@gmail.com', [{ kind: 'observation', subject: 'history', text: 'Uber to the airport at 05:10 on 12 Oct' }], { at, legacy: { kind: 'observation', subject: 'history' } })
  assert.deepEqual([r.added, r.removed], [1, 1])
  const now = await notes(u.id)
  assert.deepEqual(now.map((x) => [x.text, x.source]), [['Netflix renews on the 3rd', null], ['Uber to the airport at 05:10 on 12 Oct', 'google:mail:me@gmail.com']])
  assert.equal(now[1]!.updated_at.getTime(), at.getTime())
  assert.equal((await memory.observations(u.id, 1))[0]!.text, 'Netflix renews on the 3rd', 'what is new sorts first')
})

test('what the person said comes before what was read, in what the agent is shown', opts, async () => {
  const u = await person()
  await memory.add(u.id, 'preference', 'Vegetarian, no eggs', 'diet')
  await new Promise((r) => setTimeout(r, 10))
  // Enough read notes to fill the room on their own.
  await memory.replaceFrom(u.id, 'google:drive:me@gmail.com', Array.from({ length: 60 }, (_, i) => ({ kind: 'fact', subject: `project ${i}`, text: `Has been working on a long planning document number ${i} with many words in its title` })))
  const about = (await known(u.id, 'book dinner friday')).groups.find((g) => g.title === 'About them')!
  assert.equal(about.notes[0]!.text, 'Vegetarian, no eggs')
})

test('Delete imported data removes every note read from an account and the birthdays planned from it; the export names the source', opts, async () => {
  const u = await person()
  await memory.add(u.id, 'preference', 'Aisle seats', 'flights')
  await memory.add(u.id, 'observation', 'Netflix renews on the 3rd', 'google')
  for (const step of ['mail', 'sent', 'calendar', 'contacts', 'tasks', 'drive', 'summary']) {
    await memory.replaceFrom(u.id, `google:${step}:me@gmail.com`, [{ kind: step === 'mail' || step === 'tasks' ? 'observation' : step === 'summary' ? 'summary' : 'person', subject: `${step} subject`, text: `Something read by the ${step} step` }])
  }
  await q(`INSERT INTO schedules (id, user_id, kind, title, cron, next_run_at, payload) VALUES (gen_random_uuid()::text, $1, 'birthday', 'Anjali''s birthday tomorrow', '0 10 13 3 *', now() + interval '90 days', '{}'), (gen_random_uuid()::text, $1, 'reminder', 'Call mum', NULL, now() + interval '1 day', '{}')`, [u.id])
  const file = await exportOf(u.id)
  const memo = file.text('what-impulse-knows/memory.md')
  const line = (words: string) => memo.split('\n').find((l) => l.includes(words)) ?? ''
  assert.match(line('Aisle seats'), /you or Impulse in chat/)
  assert.match(line('Something read by the sent step'), /read from your Google account me@gmail\.com/)
  for (const step of ['mail', 'sent', 'calendar', 'contacts', 'tasks', 'drive']) assert.ok(memo.includes(`Something read by the ${step} step`), `the ${step} note is listed`)
  assert.ok(memo.includes('Netflix renews on the 3rd'))
  assert.doesNotMatch(file.text('what-impulse-knows/about-you.md'), /Something read by the summary step/, 'an old summary of a read is no profile')
  assert.match(line('Netflix renews on the 3rd'), /noticed in your Google account/, 'an observation says it was noticed in a connected account, not said in chat')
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

test('forgetting or correcting one routine leaves the other routines, which share its subject, to be read again', opts, async () => {
  const u = await person()
  const source = 'google:calendar:me@gmail.com'
  const read = [
    { kind: 'fact', subject: 'routine', text: 'Yoga every Tuesday at 19:00' },
    { kind: 'fact', subject: 'routine', text: 'Team standup every weekday at 10:00' },
    { kind: 'fact', subject: 'routine', text: 'Swimming every Saturday at 08:00' },
  ]
  await memory.replaceFrom(u.id, source, read)
  const all = await notes(u.id)
  await memory.forget(u.id, all.find((n) => /Yoga/.test(n.text))!.id)
  await memory.update(u.id, all.find((n) => /Swimming/.test(n.text))!.id, 'Swimming every Sunday at 08:00')
  const r = await memory.replaceFrom(u.id, source, read)
  assert.equal(r.left, 1, 'only the forgotten one is left out')
  assert.deepEqual((await notes(u.id)).map((n) => [n.text, n.source]), [
    ['Swimming every Saturday at 08:00', source],
    ['Swimming every Sunday at 08:00', null],
    ['Team standup every weekday at 10:00', source],
  ])
})
