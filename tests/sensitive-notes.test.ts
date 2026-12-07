// What is never kept as a note (memory/sensitive.ts). Numbers that identify or pay (an ID, passport, card or bank
// account number, a code, a password) are refused on every path, and the agent is told to offer the vault instead.
// Health details are refused only for what was noticed in a connected account: what the person tells Impulse
// themselves ("allergic to peanuts", a diet) is theirs to have remembered.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { memory, users } from '../src/db/repo.ts'
import { mainTools } from '../src/agent/tools.ts'
import { learnFrom } from '../src/memory/learn.ts'
import { healthDetail, identifying, sensitive } from '../src/memory/sensitive.ts'
import { distil } from '../src/connect/observe.ts'
import { followThrough } from '../src/agent/booked.ts'
import { dropSensitiveNotes } from '../src/memory/dropsensitive.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0
beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
  process.env.IMPULSE_LEARN = '1'
})
afterEach(() => uninstall())
after(async () => {
  process.env.IMPULSE_LEARN = '0'
  if (hasDb) await closeDb()
})

async function person() {
  const u = await users.create(`+3069000077${String(++n).padStart(2, '0')}`, { country: 'GR', timeZone: 'Europe/Athens', status: 'active', agentEmail: `sens${n}@mail.impulse.you` })
  return (await users.byId(u.id))!
}
const notes = (userId: string) => q<{ kind: string; text: string }>(`SELECT kind, text FROM memory_notes WHERE user_id = $1 ORDER BY created_at, text`, [userId])

test('the two halves: numbers that identify or pay, and health details, each caught alone', () => {
  for (const s of ['My card is 4111 1111 1111 1111', 'Passport number K1234567', 'IBAN GB29 NWBK 6016 1331 9268 19', 'The wifi password is hunter22', 'The OTP is 482913', 'PIN 4821 for the locker', 'Their frequent flyer number with Flying Blue is 1234567', 'Known traveller number 98765432', 'Loyalty ID AB12345678']) assert.ok(identifying(s), s)
  for (const s of ['Allergic to peanuts', 'Flight 6E 204 at 09:30 on 12 Dec', 'Ordered a lamp, order 4038201', 'Uses a password manager', 'Dentist appointment on Friday at 10:00', 'Prefers window seats', 'Is a Flying Blue member']) assert.equal(identifying(s), undefined, s)
  for (const s of ['Blood test results are ready to view', 'Prescription for metformin 500 mg renewed', 'Therapy session moved to Thursday']) assert.equal(healthDetail(s), 'a health detail', s)
  for (const s of ['Dentist appointment on Friday at 10:00', 'Allergic to peanuts', 'Vegetarian, no eggs']) assert.equal(healthDetail(s), undefined, s)
  assert.equal(sensitive('Test results are ready'), 'a health detail')
  assert.equal(sensitive('Passport number K1234567'), 'an ID or account number')
})

test('remember keeps what the person said about their health, and refuses a number, pointing to the vault', opts, async () => {
  const u = await person()
  const remember = mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'remember')!
  assert.match(String(await remember.run({ kind: 'person', subject: 'Priya (wife)', text: 'Priya (wife) is allergic to peanuts', basis: 'said' })), /^Remembered/)
  assert.match(String(await remember.run({ kind: 'fact', subject: 'health', text: 'Takes insulin daily', basis: 'said' })), /^Remembered/)
  for (const text of ['My card is 4111 1111 1111 1111', 'Passport number K1234567', 'Bank login password is hunter22']) {
    const out = String(await remember.run({ kind: 'fact', text, basis: 'said' }))
    assert.match(out, /^Not saved: it holds (a card number|an ID or account number|a code or password)\. Numbers like that are never kept as notes\. Offer to keep it sealed in their vault instead \(request_secure_link\)\./, text)
  }
  const update = mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'update_memory')!
  const [priya] = await q<{ id: string }>(`SELECT id FROM memory_notes WHERE user_id = $1 AND kind = 'person'`, [u.id])
  assert.match(String(await update.run({ id: priya!.id, text: 'Priya (wife), passport K1234567' })), /^Not saved/)
  assert.deepEqual((await notes(u.id)).map((x) => x.text), ['Priya (wife) is allergic to peanuts', 'Takes insulin daily'])
})

test('learning from what they wrote keeps an allergy and leaves out a number', opts, async () => {
  const u = await person()
  const judge = (async () => ({
    notes: [
      { kind: 'person', subject: 'Priya (wife)', text: 'Priya (wife) is allergic to peanuts', basis: 'said', replaces: '' },
      { kind: 'fact', subject: 'documents', text: 'Passport number K1234567', basis: 'said', replaces: '' },
    ],
    correction: '',
  })) as never
  const ev = { id: 'e', kind: 'message', payload: { channel: 'whatsapp', providerId: 'p', kind: 'text', text: 'my wife Priya is allergic to peanuts, my passport is K1234567' }, createdAt: new Date() }
  assert.equal(await learnFrom(u, [ev as never], judge), 1)
  assert.deepEqual((await notes(u.id)).map((x) => x.text), ['Priya (wife) is allergic to peanuts'])
})

test('what is noticed in mail is kept only when neither half refuses it, and the model is told so', opts, async () => {
  const u = await person()
  // What is noticed is kept only while the account is connected.
  await (await import('../src/connect/oauth.ts')).saveTokens(u.id, 'google', { access_token: 't' }, 'me@gmail.com')
  const m = new ScriptedModel([], [{ observations: [
    { text: 'Flight to Crete on 20 Dec at 09:30', about_them: true },
    { text: 'Blood test results are ready to view', about_them: true },
    { text: 'Statement for account number 12345678 is ready', about_them: true },
  ], highlight: '', orders: [] }]).install()
  await distil(u, 'google', 'From: lab@example.com | Your results')
  m.done()
  assert.deepEqual((await notes(u.id)).map((x) => x.text), ['Flight to Crete on 20 Dec at 09:30'])
  assert.match(String(m.decisions[0]!.system), /Never write a code, a password, an ID, card or account number, or anything about health/)
})

test('a booking is kept with its reference, but never with a number that identifies someone', opts, async () => {
  const u = await person()
  await followThrough(u, { kind: 'restaurant', title: 'Olive', start: '2026-12-20T20:00:00+02:00', reference: 'ABC123' } as never).catch(() => '')
  await followThrough(u, { kind: 'other', title: 'Visa appointment', start: '2026-12-21T10:00:00+02:00', reference: 'passport K1234567' } as never).catch(() => '')
  const kept = (await notes(u.id)).map((x) => x.text)
  assert.ok(kept.some((t) => /^Booked restaurant Olive, .*reference ABC123$/.test(t)), kept.join(' | '))
  assert.ok(kept.some((t) => /^Booked Visa appointment, /.test(t) && !t.includes('K1234567')), kept.join(' | '))
})

test('the cleanup drops what the filter would now refuse from what was noticed, once, and counts it', opts, async () => {
  const u = await person()
  await memory.add(u.id, 'observation', 'Blood test results are ready to view', 'google')
  await memory.add(u.id, 'observation', 'Statement for account number 12345678 is ready', 'google')
  await memory.add(u.id, 'observation', 'Flight to Crete on 20 Dec', 'google')
  await memory.add(u.id, 'fact', 'Takes insulin daily', 'health', 'said')
  assert.deepEqual(await dropSensitiveNotes(u.id, { dryRun: true }), { observations: 2 })
  assert.equal((await notes(u.id)).length, 4, 'a dry run changes nothing')
  assert.deepEqual(await dropSensitiveNotes(u.id), { observations: 2 })
  assert.deepEqual((await notes(u.id)).map((x) => x.text).sort(), ['Flight to Crete on 20 Dec', 'Takes insulin daily'], 'what they said is theirs')
  assert.deepEqual(await dropSensitiveNotes(u.id), { observations: 0 })
})

test('the wider patterns: account and customer numbers, policies, UPI IDs and lab tests, without false alarms', () => {
  for (const s of ['Statement for account 50100123456789', 'Your customer ID 8765432 is confirmed', 'Policy number 12345678 renews next month', 'Pay rent to ravi.k@okaxis', 'Send it to priya@ybl']) assert.ok(identifying(s), s)
  for (const s of ['Pathology report ready to download', 'Thyroid profile results are in', 'HbA1c 7.2 on the latest report', 'Take Dolo 650 twice a day']) assert.equal(healthDetail(s), 'a health detail', s)
  for (const s of ['Ordered a lamp, order 4038201', 'Flight AI 865 to Delhi at 06:40', 'Call them on +91 98000 12345', 'ID card photo needed for the form', 'Write to priya@gmail.com', 'Your account is ready', 'Account settings changed on 3 Dec', 'Dinner with Ana at 20:30, table for 6']) {
    assert.equal(identifying(s), undefined, s)
    assert.equal(healthDetail(s), undefined, s)
  }
})

test('what connecting an account shows the agent is filtered before it reaches the connection event', opts, async () => {
  // observe() builds the connection event from what distil returns: its lines and its highlight.
  const u = await person()
  // What is noticed is kept only while the account is connected.
  await (await import('../src/connect/oauth.ts')).saveTokens(u.id, 'google', { access_token: 't' }, 'me@gmail.com')
  const m = new ScriptedModel([], [{ observations: [{ text: 'Flight to Crete on 20 Dec at 09:30', about_them: true }, { text: 'Blood test results are ready to view', about_them: true }], highlight: 'Your blood test results are ready', orders: [] }]).install()
  const out = await distil(u, 'google', 'From: lab@example.com | Your results')
  m.done()
  assert.deepEqual(out.observations.map((o) => o.text), ['Flight to Crete on 20 Dec at 09:30'])
  assert.equal(out.highlight, '', 'neither the line nor the highlight')
})

test('know-how saved for a site never keeps a number that identifies or pays', opts, async () => {
  const { taskTools } = await import('../src/agent/task.ts')
  const u = await person()
  const session = { page: async () => { throw new Error('no page') }, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const tools = Object.fromEntries((await taskTools(u, { id: 't', title: 'x', startedBy: null, channel: null } as never, session as never, { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false } as never)).map((x) => [x.name, x]))
  assert.match(String(await tools.save_site_know_how!.run({ site: 'shop.example', text: 'Sign in with the OTP 482913, then checkout.' })), /^Not saved: it holds a code or password\./)
  assert.match(String(await tools.save_site_know_how!.run({ site: 'shop.example', text: 'Sign in with a code sent by text, then the cart is top right.' })), /saved|Saved/)
  assert.deepEqual((await q<{ text: string }>(`SELECT text FROM memory_notes WHERE user_id = $1 AND kind = 'howto'`, [u.id])).map((x) => x.text), ['Sign in with a code sent by text, then the cart is top right.'])
})
