// The phone picks notes in memory (shared/notes.ts) by the rule the server runs in Postgres (memory.search). One set
// of notes and queries goes through both, and the order must be the same, so a change to one that the other lacks
// fails here.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { memory, users } from '../src/db/repo.ts'
import { rank, type Note } from '../shared/notes.ts'

const NOTES: Array<[kind: string, subject: string | null, text: string]> = [
  ['preference', 'coffee', 'Likes a flat white with oat milk'],
  ['person', 'Ravi', 'Ravi is their brother, lives in Pune'],
  ['fact', null, 'Works at a seat-booking startup'],
  ['preference', 'food', 'Vegetarian, eats eggs'],
  ['goal', 'running', 'Training for a half marathon in March'],
  ['rule', null, 'Never book flights before 9 am'],
  ['fact', 'home', 'Lives in Bengaluru, near Indiranagar'],
  ['preference', 'travel', 'Prefers window seats on flights'],
]

const QUERIES = ['what should I eat tonight', 'book a flight to Pune for Ravi', 'coffee order', 'hey so I was just thinking like', 'marathon training plan', 'seat']

after(async () => {
  if (hasDb) await closeDb()
})
beforeEach(async () => {
  if (hasDb) await wipe()
})

test('the phone and the server pick the same notes in the same order', { skip: !hasDb }, async () => {
  const u = await users.create('+15550020001', { status: 'active', agentEmail: 'x020001@mail.impulse.you' })
  for (const [i, [kind, subject, text]] of NOTES.entries()) {
    const id = await memory.add(u.id, kind, text, subject ?? undefined)
    // Distinct times, so the newest-first tie-break is the same on both sides.
    await q('update memory_notes set updated_at = $2 where id = $1', [id, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()])
  }
  const rows = await q<{ id: string; kind: string; subject: string | null; text: string; updated_at: Date }>('select id, kind, subject, text, updated_at from memory_notes where user_id = $1', [u.id])
  const local: Note[] = rows.map((r) => ({ id: r.id, kind: r.kind, subject: r.subject, text: r.text, updatedAt: r.updated_at.toISOString() }))
  for (const query of QUERIES) {
    const server = (await memory.search(u.id, query, 5)).map((n) => n.text)
    const phone = rank(local, query, 5).map((n) => n.text)
    assert.deepEqual(phone, server, `for "${query}"`)
  }
  const kinds = { kinds: ['preference'] }
  assert.deepEqual(rank(local, 'oat milk seats', 5, kinds).map((n) => n.text), (await memory.search(u.id, 'oat milk seats', 5, kinds)).map((n) => n.text))
})

test('a word matches only at the start of a word, as \\m does in Postgres', () => {
  const n = (text: string): Note => ({ id: text, kind: 'fact', subject: null, text, updatedAt: '2026-01-01T00:00:00Z' })
  assert.deepEqual(rank([n('Works at a seat-booking startup')], 'eat').map((x) => x.text), [])
  assert.deepEqual(rank([n('Vegetarian, eats eggs')], 'eat').map((x) => x.text), ['Vegetarian, eats eggs'])
})
