// A check-in that arrives with a doc already made (R9.9, R13.11): Instinct's "Your chat with Prateek is at 6 this
// evening ... I made you a short prep doc" (the owner's recording, 2026-12-13). The cheap check sees the calendar ahead
// and the docs already made; a prep doc is raised only for an event of theirs ahead that has none, held in code. The
// wake it raises is told to make the doc for that event and say so in one short message with its link.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, users, type AgentEvent, type User } from '../src/db/repo.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { considerInitiative, initiativeCheck } from '../src/worker.ts'
import { mayRaise } from '../src/agent/pace.ts'
import { pages } from '../src/pages/pages.ts'
import { buildContext } from '../src/agent/context.ts'
import './helpers/memory-r2.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
// Noon in India, a Thursday; the chat is at six this evening.
const NOON = new Date('2026-12-10T06:30:00Z')
const SIX = new Date('2026-12-10T12:30:00Z')

beforeEach(async () => {
  if (hasDb) await wipe()
})
afterEach(() => uninstall())
after(async () => {
  if (hasDb) await closeDb()
})

/** Someone with Google connected and a live copy of their calendar holding one chat this evening. */
async function person(): Promise<User> {
  const u = await users.create('+919800000701', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'prep1@mail.impulse.you' })
  const [c] = await q<{ id: string }>(`INSERT INTO connectors (id, user_id, provider, account, sealed) VALUES (gen_random_uuid()::text, $1, 'google', 'v@example.com', '\\x00') RETURNING id`, [u.id])
  await q(`INSERT INTO google_watches (connector_id, kind, channel_id, token, expires_at, cursor, checked_at) VALUES ($1, 'calendar', 'ch-1', 'secret', $2::timestamp + interval '2 days', '1', $2)`, [c!.id, NOON])
  await q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, title, status, updated) VALUES ($1, $2, 'v@example.com', 'ev-prateek', $3, $3::timestamp + interval '30 minutes', 'Mentor chat with Prateek', 'confirmed', $4)`, [c!.id, u.id, SIX, NOON])
  return (await users.byId(u.id))!
}
const prep = (eventId: string) => ({ worth: true, kind: 'prep', event_id: eventId, reason: 'Mentor chat with Prateek at 6, the only one before the Nexus call: a doc of questions from the deck review.' })

test('the check sees the calendar ahead with its event ids, and raises a prep doc for an event of theirs', opts, async () => {
  const u = await person()
  const model = new ScriptedModel([], [prep('ev-prateek')]).install()
  const v = await initiativeCheck(u.id, NOON)
  assert.deepEqual(v, { worth: true, kind: 'prep', reason: prep('ev-prateek').reason, eventId: 'ev-prateek' })
  const shown = JSON.stringify(model.decisions[0])
  assert.match(shown, /Mentor chat with Prateek \[event ev-prateek\]/)
  assert.match(shown, /Docs you already made them this week:\\n\(none\)/)
  model.done()
})

test('a prep doc is never raised twice for one event, nor for an event that is not theirs ahead', opts, async () => {
  const u = await person()
  const model = new ScriptedModel([], [prep('ev-elsewhere'), prep('ev-prateek')]).install()
  assert.equal((await initiativeCheck(u.id, NOON)).worth, false, 'an event not on their calendar ahead')
  await pages.saveDoc(u.id, { title: 'Notes for Prateek', doc: { lede: 'x', sections: [{ heading: 'h', items: [{ text: 't' }] }] }, unasked: true, sourceRef: 'ev-prateek' })
  const v = await initiativeCheck(u.id, NOON)
  assert.equal(v.worth, false)
  assert.match(v.reason, /already has a doc/)
  model.done()
})

test('no prep doc is raised while the last two made unasked went unread, and one opened brings them back', opts, async () => {
  const u = await person()
  const doc = { lede: 'x', sections: [{ heading: 'h', items: [{ text: 't' }] }] }
  const made = []
  for (const [ref, days] of [['ev-old1', 3], ['ev-old2', 2]] as const) {
    const d = await pages.saveDoc(u.id, { title: `Notes ${ref}`, doc, unasked: true, sourceRef: ref }) as { id: string }
    await q(`UPDATE pages SET created_at = $2::timestamp - $3 * interval '1 day' WHERE id = $1`, [d.id, NOON, days])
    made.push(d.id)
  }
  const model = new ScriptedModel([], [prep('ev-prateek'), prep('ev-prateek')]).install()
  const v = await initiativeCheck(u.id, NOON)
  assert.equal(v.worth, false)
  assert.match(v.reason, /went unread/)
  await pages.opened(made[1]!)
  assert.equal((await initiativeCheck(u.id, NOON)).kind, 'prep')
  model.done()
})

test('a prep doc is raised at the default pace and turned off by "less", "only urgent" or by name', () => {
  assert.equal(mayRaise('prep', { pace: 'normal' }), true)
  assert.equal(mayRaise('prep', { pace: 'more' }), true)
  assert.equal(mayRaise('prep', { pace: 'less' }), false)
  assert.equal(mayRaise('prep', { pace: 'urgent' }), false)
  assert.equal(mayRaise('prep', { pace: 'normal', off: ['prep_docs'] }), false)
})

test('the wake is told to make the doc for that event and link it in one short message, with the day ahead in view', opts, async () => {
  const u = await person()
  assert.equal(await considerInitiative(u.id, NOON, async () => ({ worth: true, kind: 'prep', reason: 'Mentor chat with Prateek at 6.', eventId: 'ev-prateek' })), true)
  const [e] = await q<AgentEvent>(`SELECT id, kind, payload, created_at AS "createdAt" FROM events WHERE user_id = $1 AND kind = 'initiative'`, [u.id])
  assert.deepEqual(e!.payload, { reason: 'Mentor chat with Prateek at 6.', kind: 'prep', eventId: 'ev-prateek' })
  const ctx = await buildContext(u, [e!], NOON)
  assert.match(ctx, /make_doc, event_id ev-prateek/)
  assert.match(ctx, /"I made you" with the doc's link/)
  assert.doesNotMatch(ctx, /Raise only that/)
  assert.match(ctx, /## Today and tomorrow\nCalendar, next 24 hours:\n- .*Mentor chat with Prateek \[event ev-prateek\]/)
})

test('a check-in begins at most two pieces of work on its own in a day; a deadline’s own work is not counted', opts, async () => {
  const { mainTools, OWN_WORK_A_DAY } = await import('../src/agent/tools.ts')
  const u = await person()
  const was = process.env.IMPULSE_LIMITS
  delete process.env.IMPULSE_LIMITS
  try {
    const start = (origin: string) => mainTools(u, { ended: false, sent: 0, origin, channel: 'whatsapp' } as never).find((t) => t.name === 'start_task')!
    for (let k = 0; k < OWN_WORK_A_DAY; k++) assert.match(String(await start('checkin').run({ title: `Read the deck ${k}`, instructions: 'Read the deck review and make the doc.', fast: true })), /started/)
    assert.match(String(await start('checkin').run({ title: 'One more', instructions: 'x', fast: true })), /already begun 2 things on your own/)
    assert.match(String(await start('reply').run({ title: 'Asked for', instructions: 'x', reply_to: 'm1', fast: true })), /started/, 'what they ask for is never held by it')
  } finally {
    if (was === undefined) delete process.env.IMPULSE_LIMITS
    else process.env.IMPULSE_LIMITS = was
  }
})

test('a moved event the doc was made for has the wake bring the doc up to date and say so with its link', opts, async () => {
  const u = await person()
  const e = { id: 'e1', kind: 'initiative', createdAt: NOON, payload: { kind: 'changed', eventId: 'ev-prateek', title: 'Mentor chat with Prateek', was: SIX.toISOString(), now: new Date(SIX.getTime() + 22 * 3600_000).toISOString(), docId: 'd1', docTitle: 'Notes for Prateek' } } as AgentEvent
  const ctx = await buildContext(u, [e], NOON)
  assert.match(ctx, /"Mentor chat with Prateek" on their calendar moved from .+ to .+, and you made them the doc "Notes for Prateek" \(d1\)/)
  assert.match(ctx, /edit_doc/)
  const gone = await buildContext(u, [{ ...e, payload: { ...e.payload, now: undefined, cancelled: true } } as AgentEvent], NOON)
  assert.match(gone, /was cancelled/)
})

test('news held for the morning is not taken by a wake in the night', opts, async () => {
  const u = await person()
  const morning = new Date(Date.now() + 5 * 3600_000)
  await events.add(u.id, 'initiative', { kind: 'changed', eventId: 'ev-prateek' }, { at: morning, hold: true })
  assert.deepEqual(await events.pending(u.id), [], 'a wake now does not see it')
  const [job] = await q<{ run_at: Date }>(`SELECT run_at FROM jobs WHERE user_id = $1 AND kind = 'agent_turn'`, [u.id])
  assert.equal(job!.run_at.getTime(), morning.getTime(), 'its own wake waits for the morning')
  await q(`UPDATE events SET created_at = now() - interval '1 second' WHERE user_id = $1`, [u.id])
  assert.equal((await events.pending(u.id)).length, 1, 'and the morning wake sees it')
})
