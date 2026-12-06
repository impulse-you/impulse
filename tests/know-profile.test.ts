// The profile (memory/profile.ts), Instinct's "about you": one short note per person written from everything known,
// each claim with how it is known. Written at once the first time for someone new (their first nightly day), then
// rewritten only when due, through the pass and decideLater. The model is scripted.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { jobs, memory, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { cleanProfile, PROFILE_CHARS, PROFILE_INPUT_MAX, PROFILE_LEASE_MS, PROFILE_LIMITS, PROFILE_NOTE_CHARS, PROFILE_RULE, profileChanged, profileInput, profileJob, profilesDue, queueProfileJobs, writeProfile } from '../src/memory/profile.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import '../src/routes.ts'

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

async function person() {
  const u = await users.create(`+4479000011${String(++n).padStart(2, '0')}`, { country: 'GB', timeZone: 'Europe/London', status: 'active', agentEmail: `prof${n}@mail.impulse.you` })
  await users.update(u.id, { name: 'Tom Hale' })
  return u.id
}
const profiles = (userId: string) => q<{ text: string }>(`SELECT text FROM memory_notes WHERE user_id = $1 AND kind = 'profile'`, [userId])
const input = (m: ScriptedModel, i = 0) => String(m.decisions[i]!.messages[0]!.content)

test('the profile is written by the main model from everything known, each note with how it is known, and kept as one note', opts, async () => {
  const u = await person()
  await memory.add(u, 'goal', 'Wants to launch a podcast', 'work', 'said')
  await memory.add(u, 'fact', 'Works from home', 'work', 'inferred')
  await memory.add(u, 'person', 'Ana (sister) lives in Porto', 'Ana (sister)', 'said')
  await memory.add(u, 'style', 'Wants the exact total before any payment.', 'before paying', 'inferred')
  await memory.add(u, 'rule', 'Always ask before booking anything')
  // What the regular look noticed in their recent mail and calendar, one of them not clearly about them.
  await memory.add(u, 'observation', 'Flight to Lisbon booked for 12 Dec', 'google')
  await memory.add(u, 'observation', 'A mail said the Puddle app passed review', 'google', 'unconfirmed')
  // A summary left by the read before it was dropped: not written from.
  await q(`INSERT INTO memory_notes (id, user_id, kind, text, source) VALUES (gen_random_uuid()::text, $1, 'summary', 'Tom travels to Lisbon often.', 'google:summary')`, [u])
  await q(`INSERT INTO days (user_id, day, text) VALUES ($1, '2026-12-04', '- 10:00 on WhatsApp. They asked for a cab to the airport.')`, [u])
  await q(`INSERT INTO days (user_id, day, text) VALUES ($1, '2026-11-30', '- 09:00 on WhatsApp. They asked for a plumber.')`, [u])
  const m = new ScriptedModel([], [{ profile: 'Tom wants to launch a podcast (in their words).' }]).install()
  assert.equal(await writeProfile(u), 'Tom wants to launch a podcast (in their words).')
  m.done()
  const asked = m.decisions[0]!
  assert.deepEqual([asked.model, asked.system], [config.models.main, PROFILE_RULE])
  const shown = input(m)
  assert.doesNotMatch(shown, /summary|Tom travels to Lisbon often|Read from their connected accounts/i)
  for (const re of [/What they are trying to get done:\n- \[work\] Wants to launch a podcast/, /- \[work\] Works from home \(inferred\)/, /- \[Ana \(sister\)\] Ana \(sister\) lives in Porto/, /- \[before paying\] Wants the exact total before any payment\. \(inferred\)/, /Their house rules[^\n]*\n- Always ask before booking anything/, /Noticed lately in their mail and calendar:\n- A mail said the Puddle app passed review \(unconfirmed\)\n- Flight to Lisbon booked for 12 Dec/, /Fri 04 Dec 2026\n- 10:00 on WhatsApp\. They asked for a cab[^\n]*\nMon 30 Nov 2026\n- 09:00/, /Paying without asking: never/]) assert.match(shown, re)
  // Written again: still one note, now the new one, and the one before is shown to keep what holds.
  const again = new ScriptedModel([], [{ profile: 'Tom wants to launch a podcast in spring (in their words).' }]).install()
  await writeProfile(u)
  again.done()
  assert.match(input(again), /The profile as it stands[^\n]*\nTom wants to launch a podcast \(in their words\)\./)
  assert.deepEqual(await profiles(u), [{ text: 'Tom wants to launch a podcast in spring (in their words).' }])
})

test('with nothing known, no profile is asked for', opts, async () => {
  const u = await person()
  new ScriptedModel([], []).install()
  assert.equal(await writeProfile(u), undefined)
  assert.deepEqual(await profiles(u), [])
})

test('a profile is kept within its length, cut at a sentence, and never holds a sensitive sentence', () => {
  const long = Array.from({ length: 60 }, (_, i) => `Sentence ${i} about Tom and his week.`).join(' ')
  const kept = cleanProfile(long)
  assert.ok(kept.length <= PROFILE_CHARS && kept.endsWith('.'))
  assert.equal(cleanProfile('Tom flies often. His passport number is K1234567. He takes insulin daily. He likes aisle seats.'), 'Tom flies often. He likes aisle seats.')
})

test('a first profile that cannot be written now is left due for the pass', opts, async () => {
  const u = await person()
  await memory.add(u, 'goal', 'Wants to run a marathon', undefined, 'said')
  const failing = (async () => { throw new Error('model busy') }) as never
  assert.equal(await profileChanged(u, failing), 'due')
  assert.ok((await users.byId(u))!.profileDueAt)
})

test('the pass rewrites only those due, through decideLater, once, and clears only its own lease', opts, async (t) => {
  // decideLater answers in place here (as on a preview with its workers off), so this test is about the pass and the
  // lease. The path through a real batch is covered in tests/batch.test.ts.
  const before = { inline: process.env.IMPULSE_RUN_INLINE, worker: process.env.IMPULSE_WORKER }
  Object.assign(process.env, { IMPULSE_RUN_INLINE: '1', IMPULSE_WORKER: '0' })
  t.after(() => {
    for (const [k, v] of [['IMPULSE_RUN_INLINE', before.inline], ['IMPULSE_WORKER', before.worker]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
  const due = await person()
  const notDue = await person()
  for (const u of [due, notDue]) await memory.add(u, 'goal', 'Wants to learn Portuguese', undefined, 'said')
  const now = new Date('2026-12-06T04:00:00Z')
  await users.update(due, { profileDueAt: new Date('2026-12-06T03:00:00Z') })
  assert.equal(await profilesDue(now), 1)
  assert.equal(await queueProfileJobs(now, 10), 1)
  assert.equal(await profilesDue(now), 0, 'leased')
  assert.equal((await users.byId(due))!.profileDueAt!.getTime(), now.getTime() + PROFILE_LEASE_MS)
  assert.deepEqual(await jobs.pending(notDue, 'profile'), [])
  const [job] = await jobs.pending(due, 'profile')
  const m = new ScriptedModel([], [{ profile: 'Tom wants to learn Portuguese (in their words).' }]).install()
  await profileJob(job!)
  m.done()
  assert.deepEqual(await profiles(due), [{ text: 'Tom wants to learn Portuguese (in their words).' }])
  assert.equal((await users.byId(due))!.profileDueAt, null)
  // A day marked it due again while a rewrite was out: storing that rewrite leaves the newer mark.
  await users.update(due, { profileDueAt: new Date('2026-12-07T03:00:00Z') })
  assert.equal(await queueProfileJobs(new Date('2026-12-07T04:00:00Z'), 10), 1)
  const [second] = await jobs.pending(due, 'profile')
  const fresh = new Date('2026-12-07T05:00:00Z')
  const m2 = new ScriptedModel([], [(r: { messages: Array<{ content: unknown }> }) => {
    // The day job marks it due while the answer is out.
    void r
    return { profile: 'Tom wants to learn Portuguese and moves in May.' }
  }]).install()
  await q(`UPDATE users SET profile_due_at = $2 WHERE id = $1`, [due, fresh])
  await profileJob(second!)
  m2.done()
  assert.equal((await users.byId(due))!.profileDueAt!.getTime(), fresh.getTime(), 'still due for the newer change')
})

test('deleting imported data takes the profile with it, since it was written partly from what was read', opts, async () => {
  const { deleteImportedData } = await import('../src/web/account.ts')
  const u = await person()
  await memory.add(u, 'profile', 'Tom flies to Lisbon most months (from their mail).')
  await memory.add(u, 'goal', 'Wants to launch a podcast', undefined, 'said')
  await deleteImportedData(u)
  assert.deepEqual(await profiles(u), [])
  assert.equal((await memory.ofKinds(u, ['goal'])).length, 1, 'what they said stays')
})

test('a first profile is written at once only for someone new and within their allowance; anyone else goes through the pass', opts, async () => {
  const old = await person()
  await memory.add(old, 'goal', 'Wants to sell the flat', undefined, 'said')
  await q(`UPDATE users SET created_at = now() - interval '8 days' WHERE id = $1`, [old])
  new ScriptedModel([], []).install()
  assert.equal(await profileChanged(old), 'due', 'no model call: the night this ships, everyone active is batched')
  assert.ok((await users.byId(old))!.profileDueAt)
  const over = await person()
  await memory.add(over, 'goal', 'Wants to sell the flat', undefined, 'said')
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, usd) VALUES (gen_random_uuid(), $1, 'x', 'main:reply', 0, 0, 1000)`, [over])
  assert.equal(await profileChanged(over), 'due', 'past their daily allowance')
  assert.deepEqual(await profiles(old), [])
})

test('what they said wins over what was noticed: the rule says so, and the input marks which is which', opts, async () => {
  assert.match(PROFILE_RULE, /What they said themselves wins over what was noticed in their accounts\./)
  assert.match(PROFILE_RULE, /Something noticed that what they said contradicts or rules out is left out, never written as an unconfirmed claim\./)
  const u = await person()
  await memory.add(u, 'preference', 'Is not buying property and does not want flat listings', 'property', 'said')
  await memory.add(u, 'fact', 'Works from home', 'work', 'inferred')
  await memory.add(u, 'observation', 'A mail from a property site listed flats for sale', 'google', 'unconfirmed')
  const m = new ScriptedModel([], [{ profile: 'Tom works from home, inferred from his messages.' }]).install()
  await writeProfile(u)
  m.done()
  const shown = input(m)
  assert.match(shown, /About them, from what they said or what the assistant concluded:\n[^]*- \[property\] Is not buying property and does not want flat listings \(they said\)/)
  assert.match(shown, /- \[work\] Works from home \(inferred\)/)
  assert.match(shown, /Noticed lately in their mail and calendar:\n- A mail from a property site listed flats for sale \(unconfirmed\)/)
})

test('a note from before bases were kept counts as their own words, and what they said they do not want is left out', opts, async () => {
  assert.match(PROFILE_RULE, /Every note marked \(they said\) is the person's own word, from chat, and outranks anything noticed in their accounts\./)
  assert.match(PROFILE_RULE, /When they said they do not want something \(not interested, do not bring it up, stop sending it\), leave out everything noticed about it, and do not restate it as something in their mail\./)
  const u = await person()
  // Kept before notes had a basis: still theirs.
  await memory.add(u, 'preference', 'Not interested in buying property for now. Do not surface property listings.', 'property')
  await memory.add(u, 'pattern', 'Orders groceries on Sunday evenings', 'groceries')
  await memory.add(u, 'observation', 'Several mails listed flats for sale', 'google')
  // A note left by the old read, not yet cleaned up: not theirs.
  await q(`INSERT INTO memory_notes (id, user_id, kind, subject, text, source) VALUES (gen_random_uuid()::text, $1, 'fact', 'travel', 'Flies to Lisbon most months', 'google:mail:tom@gmail.com')`, [u])
  const m = new ScriptedModel([], [{ profile: 'Tom is not buying property for now (in their words).' }]).install()
  await writeProfile(u)
  m.done()
  const shown = input(m)
  assert.match(shown, /- \[property\] Not interested in buying property for now\. Do not surface property listings\. \(they said\)/)
  assert.match(shown, /- \[groceries\] Orders groceries on Sunday evenings\n/, 'a habit is not marked as their words')
  assert.match(shown, /- \[travel\] Flies to Lisbon most months\n/, 'nor a note read from an account')
  assert.doesNotMatch(shown, /Lisbon most months \(they said\)|Sunday evenings \(they said\)/)
})

test('what they said is never dropped from the input for room: a preference past 3,000 characters of others still reaches it', opts, async () => {
  const u = await person()
  // The one that matters, oldest, then thirty long preferences after it (over 3,000 characters in all).
  await memory.add(u, 'preference', 'Not interested in buying property for now. Do not surface property listings.', 'property')
  await q(`UPDATE memory_notes SET updated_at = now() - interval '1 day' WHERE user_id = $1`, [u])
  for (let i = 0; i < 30; i++) await memory.add(u, 'preference', `Preference number ${i}: likes things done in a particular way, with enough words to fill a line of the list.`, `topic ${i}`, 'said')
  const input = await profileInput(u)
  assert.ok(input!.includes('Not interested in buying property for now. Do not surface property listings. (they said)'))
})

test('a long note is cut, not dropped, and what does not fit by count is said, not hidden', opts, async () => {
  const u = await person()
  await memory.add(u, 'rule', `Always ask before booking ${'anything at all, however small, '.repeat(20)}`.trim())
  for (let i = 0; i < PROFILE_LIMITS.about + 3; i++) await memory.add(u, 'fact', `Fact ${i}`, undefined, 'said')
  const input = (await profileInput(u))!
  const rule = input.split('\n').find((l) => l.startsWith('- Always ask before booking'))!
  assert.ok(rule.length <= PROFILE_NOTE_CHARS + 20, `${rule.length} characters`)
  assert.match(rule, /… \(they said\)$/)
  assert.match(input, /\(and 3 older ones not shown\)/)
})

test('the input stays within its bound however much is known', opts, async () => {
  const u = await person()
  const long = 'x'.repeat(600)
  const kinds: Array<[string, number]> = [['goal', PROFILE_LIMITS.goal + 5], ['fact', PROFILE_LIMITS.about + 5], ['person', PROFILE_LIMITS.person + 5], ['style', PROFILE_LIMITS.style + 5], ['pattern', PROFILE_LIMITS.pattern + 5], ['rule', PROFILE_LIMITS.rule + 5], ['observation', PROFILE_LIMITS.noticed + 5]]
  for (const [kind, count] of kinds) await q(`INSERT INTO memory_notes (id, user_id, kind, subject, text) SELECT gen_random_uuid()::text, $1, $2, repeat('s', 60), $3 FROM generate_series(1, $4)`, [u, kind, long, count])
  for (let i = 1; i <= 9; i++) await q(`INSERT INTO days (user_id, day, text) VALUES ($1, $2, $3)`, [u, `2026-12-0${i}`, long.repeat(4)])
  await memory.add(u, 'profile', 'p'.repeat(PROFILE_CHARS))
  await users.update(u, { name: 'n'.repeat(200) })
  const input = (await profileInput(u))!
  assert.ok(input.length <= PROFILE_INPUT_MAX, `${input.length} characters`)
})

test('the profile as it stands is handed back to be corrected, not kept: what the notes rule out goes', opts, async () => {
  const u = await person()
  await memory.add(u, 'goal', 'Wants to launch a podcast', undefined, 'said')
  await memory.add(u, 'profile', 'Tom is looking at flats (unconfirmed).')
  const input = (await profileInput(u))!
  assert.match(input, /The profile as it stands \(keep what still holds and change what the notes now say differently\. Drop any sentence the notes now rule out, or that rests only on something noticed that they have turned down\):\nTom is looking at flats/)
})

test('the profile pass falling behind shows on its capacity gauge, as passes to reach everyone due', opts, async () => {
  const { gauges } = await import('../src/capacity.ts')
  const gauge = gauges.find((g) => g.name === 'Profile rewrites')!
  for (let i = 0; i < 3; i++) await users.update(await person(), { profileDueAt: new Date(Date.now() - 60_000) })
  process.env.IMPULSE_PROFILE_BATCH = '1'
  try {
    const r = (await gauge.read({ since: new Date(), now: new Date() } as never))!
    // Three people due at one a pass, a pass every five minutes: a quarter of an hour.
    assert.deepEqual([r.used, r.limit, r.unit, r.note], [0.3, 6, 'hours to rewrite every profile due', '3 person(s) due'])
  } finally {
    delete process.env.IMPULSE_PROFILE_BATCH
  }
})
