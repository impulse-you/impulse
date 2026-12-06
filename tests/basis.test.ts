// How Impulse came to know each note (memory_notes.basis): what the person said, what Impulse inferred, or what was
// read but is unconfirmed. Every way a note is written keeps it, and a reread of an account can change it.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { basisOf, memory, users } from '../src/db/repo.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})
const person = async () => (await users.create(`+9198000072${String(++n).padStart(2, '0')}`, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `basis${n}@mail.impulse.you` })).id
const basisOfNote = async (userId: string, id: string) => (await memory.all(userId)).find((m) => m.id === id)?.basis

test('only the three bases are kept; anything else is no basis', () => {
  assert.deepEqual(['said', 'inferred', 'unconfirmed', 'guessed', '', null, undefined, 3].map(basisOf), ['said', 'inferred', 'unconfirmed', null, null, null, null, null])
})

test('a note is added with its basis, and notes added without one have none, as before', opts, async () => {
  const u = await person()
  const said = await memory.add(u, 'goal', 'Wants to hand off booking travel', undefined, 'said')
  const plain = await memory.add(u, 'fact', 'Vegetarian')
  const odd = await memory.add(u, 'fact', 'Lives near the sea', undefined, 'rumoured' as never)
  assert.deepEqual([await basisOfNote(u, said), await basisOfNote(u, plain), await basisOfNote(u, odd)], ['said', null, null])
})

test('keeping a note said again raises it to said; otherwise a note keeps its own basis', opts, async () => {
  const u = await person()
  const { id } = await memory.keep(u, 'fact', 'Works at a bakery', undefined, 'inferred')
  assert.equal(await basisOfNote(u, id), 'inferred')
  assert.deepEqual(await memory.keep(u, 'fact', 'works at a bakery.', undefined, 'unconfirmed'), { id, added: false })
  assert.equal(await basisOfNote(u, id), 'inferred', 'not lowered')
  await memory.keep(u, 'fact', 'Works at a bakery', undefined, 'said')
  assert.equal(await basisOfNote(u, id), 'said', 'what they said wins')
  await memory.keep(u, 'fact', 'Works at a bakery', undefined, 'inferred')
  assert.equal(await basisOfNote(u, id), 'said')
  await memory.keep(u, 'fact', 'Works at a bakery')
  assert.equal(await basisOfNote(u, id), 'said', 'kept with no basis: unchanged')
  const { id: bare } = await memory.keep(u, 'fact', 'Has a dog')
  assert.equal(await basisOfNote(u, bare), null)
  await memory.keep(u, 'fact', 'Has a dog', undefined, 'inferred')
  assert.equal(await basisOfNote(u, bare), null, 'a note from before bases were kept, most likely said, is never marked inferred')
  await memory.keep(u, 'fact', 'Has a dog', undefined, 'said')
  assert.equal(await basisOfNote(u, bare), 'said')
})

test('rewriting a note keeps its basis unless a new one is given', opts, async () => {
  const u = await person()
  const id = await memory.add(u, 'fact', 'Flies Emirates', undefined, 'inferred')
  await memory.update(u, id, 'Flies Emirates, aisle seat')
  assert.equal(await basisOfNote(u, id), 'inferred')
  await memory.update(u, id, 'Flies Emirates, window seat', 'said')
  const note = (await memory.all(u)).find((m) => m.id === id)!
  assert.deepEqual([note.text, note.basis], ['Flies Emirates, window seat', 'said'])
})

test('a read step writes each note with its basis, and a reread that finds a note again changes only its basis', opts, async () => {
  const u = await person()
  const src = 'google:mail:me@gmail.com'
  await memory.replaceFrom(u, src, [{ kind: 'fact', text: 'Reviews the Kegtron app', basis: 'inferred' }, { kind: 'fact', text: 'Banks with a local credit union' }])
  const byText = (ms: Awaited<ReturnType<typeof memory.fromSource>>) => ms.sort((a, b) => a.text.localeCompare(b.text))
  const before = byText(await memory.fromSource(u, src))
  assert.deepEqual(before.map((m) => [m.text, m.basis]), [['Banks with a local credit union', null], ['Reviews the Kegtron app', 'inferred']])
  // Version 2 of the mail step marks the fact that did not clearly concern them as unconfirmed.
  const r = await memory.replaceFrom(u, src, [{ kind: 'fact', text: 'Reviews the Kegtron app', basis: 'unconfirmed' }, { kind: 'fact', text: 'Banks with a local credit union' }])
  assert.deepEqual([r.added, r.removed], [0, 0], 'found again, not written again')
  const after = byText(await memory.fromSource(u, src))
  assert.deepEqual(after.map((m) => [m.id, m.text, m.basis]), before.map((m) => [m.id, m.text, m.text.includes('Kegtron') ? 'unconfirmed' : null]), 'same notes, same ids')
  assert.deepEqual(after.map((m) => m.updatedAt.getTime()), before.map((m) => m.updatedAt.getTime()), 'not freshened: only how it is known changed')
})
