// The profile (memory/profile.ts), Instinct's "about you": one short note per person written from everything known,
// each claim with how it is known. Written at once the first time (the first Google read or the first day), then
// rewritten only when due, through the pass and decideLater. The model is scripted.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { jobs, memory, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { cleanProfile, PROFILE_CHARS, PROFILE_LEASE_MS, PROFILE_RULE, profileChanged, profileJob, profilesDue, queueProfileJobs, writeProfile } from '../src/memory/profile.ts'
import { learnFromRead } from '../src/connect/read.ts'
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
  await memory.replaceFrom(u, 'google:mail:tom@gmail.com', [{ kind: 'fact', subject: 'travel', text: 'Flies to Lisbon most months' }, { kind: 'fact', subject: 'app', text: 'A mail said the Puddle app passed review', basis: 'unconfirmed' }])
  await memory.replaceFrom(u, 'google:summary', [{ kind: 'summary', text: 'Tom travels to Lisbon often.' }])
  await q(`INSERT INTO days (user_id, day, text) VALUES ($1, '2026-12-04', '- 10:00 on WhatsApp. They asked for a cab to the airport.')`, [u])
  await q(`INSERT INTO days (user_id, day, text) VALUES ($1, '2026-11-30', '- 09:00 on WhatsApp. They asked for a plumber.')`, [u])
  const m = new ScriptedModel([], [{ profile: 'Tom wants to launch a podcast (in their words).' }]).install()
  assert.equal(await writeProfile(u), 'Tom wants to launch a podcast (in their words).')
  m.done()
  const asked = m.decisions[0]!
  assert.deepEqual([asked.model, asked.system], [config.models.main, PROFILE_RULE])
  const shown = input(m)
  for (const re of [/What they are trying to get done:\n- \[work\] Wants to launch a podcast/, /- \[work\] Works from home \(inferred\)/, /- \[Ana \(sister\)\] Ana \(sister\) lives in Porto/, /- \[before paying\] Wants the exact total before any payment\. \(inferred\)/, /Their house rules[^\n]*\n- Always ask before booking anything/, /Read from their connected accounts:\n[^]*Flies to Lisbon most months \(read from their account\)/, /A mail said the Puddle app passed review \(unconfirmed\)/, /A summary of what was read from their Google account:\nTom travels to Lisbon often\./, /Fri 04 Dec 2026\n- 10:00 on WhatsApp\. They asked for a cab[^\n]*\nMon 30 Nov 2026\n- 09:00/, /Paying without asking: never/]) assert.match(shown, re)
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

test('the first Google read writes the first profile at once; a later read marks it due', opts, async () => {
  const u = await person()
  await memory.replaceFrom(u, 'google:calendar:tom@gmail.com', [{ kind: 'pattern', subject: 'gym', text: 'Goes to the gym on Mondays' }])
  const answer = (r: { system: unknown }) => {
    const s = String(r.system)
    if (/study what a person actually did/.test(s)) return { patterns: [] }
    if (/planning helpful offers/.test(s)) return { offers: [] }
    if (/what a personal assistant now knows/.test(s)) return { summary: 'Tom goes to the gym on Mondays.' }
    if (s === PROFILE_RULE) return { profile: 'Tom goes to the gym on Mondays (from their calendar).' }
    throw new Error(`unexpected ${s.slice(0, 60)}`)
  }
  const first = new ScriptedModel([], Array.from({ length: 4 }, () => answer)).install()
  await learnFromRead(u)
  assert.equal(first.decisions.filter((d) => d.system === PROFILE_RULE).length, 1)
  assert.deepEqual(await profiles(u), [{ text: 'Tom goes to the gym on Mondays (from their calendar).' }])
  assert.equal((await users.byId(u))!.profileDueAt, null)
  const later = new ScriptedModel([], Array.from({ length: 4 }, () => answer)).install()
  await learnFromRead(u)
  assert.equal(later.decisions.filter((d) => d.system === PROFILE_RULE).length, 0, 'no rewrite now')
  assert.ok((await users.byId(u))!.profileDueAt, 'it is due')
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
