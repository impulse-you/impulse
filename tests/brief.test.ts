// The morning brief (R9.1), prepared overnight at the batch price and said at the person's 08:00: taken once a night
// for people who wrote this month, never asked when their pace turns it off, nothing is known, or nothing changed since
// yesterday; its answer made once into docs, suggested tasks and reading begun at 08:00; said once in the morning, with
// the morning's deadline reminder it names held back, and let go when its answer came too late.
import { hasDb, wipe } from './helpers/testdb.ts'
import './helpers/memory-r2.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { schedules, users, type User } from '../src/db/repo.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { briefPeople } from '../src/db/repo.ts'
import { makeBrief, prepareBrief, queueBriefs, sendBriefs, TOOL_AGAIN_DAYS, watchStuckBriefs, type BriefAnswer } from '../src/brief/brief.ts'
import { RETENTION } from '../src/db/retention.ts'
import { pages } from '../src/pages/pages.ts'
import { buildContext } from '../src/agent/context.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
// 03:00 and 08:05 in India on Thursday 10 December.
const NIGHT = new Date('2026-12-09T21:30:00Z')
const MORNING = new Date('2026-12-10T02:35:00Z')

beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
})
afterEach(() => uninstall())
after(async () => {
  if (hasDb) await closeDb()
})

let n = 0
async function person(o: { wrote?: Date; proactive?: unknown } = {}): Promise<User> {
  n++
  const u = await users.create(`+9198000008${String(n).padStart(2, '0')}`, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `brief${n}@mail.impulse.you` })
  await q(`UPDATE users SET name = 'Vivek Rao', last_used_at = $2, proactive = $3 WHERE id = $1`, [u.id, o.wrote ?? new Date(NIGHT.getTime() - 3600_000), o.proactive ? JSON.stringify(o.proactive) : null])
  return (await users.byId(u.id))!
}
/** Google connected, with a live copy of the calendar holding a mentor chat this evening. */
async function withCalendar(u: User) {
  const [c] = await q<{ id: string }>(`INSERT INTO connectors (id, user_id, provider, account, sealed) VALUES (gen_random_uuid()::text, $1, 'google', 'v@example.com', '\\x00') RETURNING id`, [u.id])
  await q(`INSERT INTO google_watches (connector_id, kind, channel_id, token, expires_at, cursor, checked_at) VALUES ($1, 'calendar', 'ch-${u.id}', 'secret', $2::timestamp + interval '2 days', '1', $2)`, [c!.id, NIGHT])
  await q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, title, status, updated) VALUES ($1, $2, 'v@example.com', 'ev-prateek', '2026-12-10T12:30:00Z', '2026-12-10T13:00:00Z', 'Mentor chat with Prateek', 'confirmed', $3)`, [c!.id, u.id, NIGHT])
}
const calls = (userId: string) => q<{ purpose: string; then_kind: string }>(`SELECT purpose, then_kind FROM batch_calls WHERE user_id = $1`, [userId])

test('overnight, people who wrote this month are taken once, between 02:00 and 05:59 their time', opts, async () => {
  const active = await person()
  const dormant = await person({ wrote: new Date(NIGHT.getTime() - 40 * 86_400_000) })
  const taken = await briefPeople(NIGHT, 100)
  assert.deepEqual(taken.map((t) => t.id), [active.id])
  assert.deepEqual(await briefPeople(NIGHT, 100), [], 'moved on to their next 03:00')
  const [{ next }] = await q<{ next: Date }>(`SELECT next_brief_at AS next FROM users WHERE id = $1`, [active.id])
  assert.equal(next.toISOString(), '2026-12-10T21:30:00.000Z')
  const [{ later }] = await q<{ later: Date }>(`SELECT next_brief_at AS later FROM users WHERE id = $1`, [dormant.id])
  assert.ok(later.getTime() - NIGHT.getTime() > 6 * 86_400_000, 'a dormant account is looked at a week on')
  // Someone whose 03:00 is long past (a backlog) waits for tomorrow.
  await q(`UPDATE users SET next_brief_at = 'epoch' WHERE id = $1`, [active.id])
  assert.deepEqual(await briefPeople(new Date('2026-12-10T06:30:00Z'), 100), [], 'noon there is not the night')
})

test('the brief is asked once a day at the batch price, and not when off, empty or unchanged', opts, async () => {
  const off = await person({ proactive: { pace: 'urgent' } })
  assert.equal(await prepareBrief(off.id, NIGHT), 'off')
  const own = await person()
  await schedules.add({ userId: own.id, kind: 'brief', title: 'My morning brief', cron: '30 7 * * 1-5', nextRunAt: MORNING, instructions: 'Weather and my day' })
  assert.equal(await prepareBrief(own.id, NIGHT), 'off', 'someone with a brief of their own gets that one')
  const empty = await person()
  assert.equal(await prepareBrief(empty.id, NIGHT), 'empty')
  assert.deepEqual(await calls(empty.id), [])
  const u = await person()
  await withCalendar(u)
  assert.equal(await prepareBrief(u.id, NIGHT), 'asked')
  assert.equal(await prepareBrief(u.id, NIGHT), 'had', 'a second run the same day asks nothing')
  assert.deepEqual(await calls(u.id), [{ purpose: 'morning_brief', then_kind: 'brief_prepared' }])
  const [b] = await q<{ day: string; state: string; send_at: Date }>(`SELECT day, state, send_at FROM briefs WHERE user_id = $1`, [u.id])
  assert.deepEqual([b!.day, b!.state, b!.send_at.toISOString()], ['2026-12-10', 'asked', '2026-12-10T02:30:00.000Z'])
  // The next night, with nothing changed, it is not asked again.
  const same = await person()
  await q(`INSERT INTO memory_notes (id, user_id, kind, text, source) VALUES (gen_random_uuid()::text, $1, 'observation', 'Your car insurance renews on 24 December.', 'gmail:v@example.com')`, [same.id])
  assert.equal(await prepareBrief(same.id, NIGHT), 'asked')
  assert.equal(await prepareBrief(same.id, new Date(NIGHT.getTime() + 86_400_000)), 'unchanged')
  assert.equal((await calls(same.id)).length, 1)
})

test('a morning with nothing that needs them asks nothing and says nothing', opts, async () => {
  // Only old news from their mail, an empty calendar, no deadline and nothing waiting on them: no call at all.
  const quiet = await person()
  await q(`INSERT INTO memory_notes (id, user_id, kind, text, source, updated_at) VALUES (gen_random_uuid()::text, $1, 'observation', 'Your gym membership renews in March.', 'gmail:v@example.com', $2::timestamp - interval '3 days')`, [quiet.id, NIGHT])
  assert.equal(await prepareBrief(quiet.id, NIGHT), 'empty')
  assert.deepEqual(await calls(quiet.id), [])
  // Something new from their mail since yesterday is worth a look, even with nothing on the calendar.
  const fresh = await person()
  await q(`INSERT INTO memory_notes (id, user_id, kind, text, source, updated_at) VALUES (gen_random_uuid()::text, $1, 'observation', 'Namecheap asks to verify the domain contacts by 11 December.', 'gmail:v@example.com', $2::timestamp - interval '2 hours')`, [fresh.id, NIGHT])
  assert.equal(await prepareBrief(fresh.id, NIGHT), 'asked')
  // Something waiting on them is worth a look too.
  const waiting = await person()
  await q(`INSERT INTO tasks (id, user_id, title, status, instructions, waiting_for) VALUES (gen_random_uuid()::text, $1, 'Book the dentist', 'waiting_on_user', 'x', 'which day suits')`, [waiting.id])
  assert.equal(await prepareBrief(waiting.id, NIGHT), 'asked')
})

test('an item resting on nothing known is dropped, and a brief left with none is never said', opts, async () => {
  const u = await person()
  await withCalendar(u)
  await prepareBrief(u.id, NIGHT)
  const [b] = await q<{ id: string }>(`SELECT id FROM briefs WHERE user_id = $1`, [u.id])
  const made = await makeBrief({
    briefId: b!.id, events: ['ev-prateek'], deadlines: [],
    result: {
      headline: 'Today is light.',
      items: [
        { kind: 'task', title: 'Plan a weekend trip', why: 'You might enjoy a break.', suggestion: 'Look at places nearby.', facts: [{ text: 'A break would help.', label: 'Impulse', kind: 'inferred' }] },
        { kind: 'doc', title: 'Ideas for the week', why: 'A fresh week.', suggestion: 'Read it over coffee.', sections: [{ heading: 'Ideas', items: [{ text: 'Walk more.', label: 'Impulse', kind: 'inferred' }] }] },
        { kind: 'read', title: 'Read your inbox', why: 'Mail came in.', suggestion: 'Skim it.', read: 'Read their latest mail.' },
      ],
    },
  })
  assert.deepEqual(made, [], 'a guess, a filler doc and a read no event names are all left out')
  const [row] = await q<{ state: string }>(`SELECT state FROM briefs WHERE id = $1`, [b!.id])
  assert.equal(row!.state, 'skipped')
  assert.equal(await sendBriefs(MORNING), 0, 'a headline alone is never sent')
  assert.equal((await q(`SELECT 1 FROM tasks WHERE user_id = $1`, [u.id])).length, 0)
})

test('after two briefs in a row go unanswered, none is asked until they use Impulse again', opts, async () => {
  const u = await person({ wrote: new Date(NIGHT.getTime() - 3 * 86_400_000) })
  await withCalendar(u)
  for (const [day, sent] of [['2026-12-08', '2026-12-08T02:30:00Z'], ['2026-12-09', '2026-12-09T02:30:00Z']]) {
    await q(`INSERT INTO briefs (id, user_id, day, state, inputs_hash, items, send_at, sent_at) VALUES (gen_random_uuid()::text, $1, $2, 'sent', $2, '{}', $3, $3)`, [u.id, day, sent])
  }
  assert.equal(await prepareBrief(u.id, NIGHT), 'ignored')
  assert.deepEqual(await calls(u.id), [])
  // Opening a doc a brief made is reading it, even with no reply.
  await q(`DELETE FROM briefs WHERE user_id = $1 AND day = '2026-12-10'`, [u.id])
  const d = await pages.saveDoc(u.id, { title: 'Notes', doc: { lede: 'x', sections: [{ heading: 'h', items: [{ text: 't' }] }] }, unasked: true }) as { id: string }
  await q(`UPDATE pages SET opened_at = '2026-12-08T04:00:00Z' WHERE id = $1`, [d.id])
  assert.equal(await prepareBrief(u.id, NIGHT), 'asked')
  await q(`UPDATE pages SET opened_at = NULL WHERE id = $1`, [d.id])
  await q(`DELETE FROM batch_calls WHERE user_id = $1`, [u.id])
  // They opened Impulse after the second one: the next night it is looked at again.
  await q(`DELETE FROM briefs WHERE user_id = $1 AND day = '2026-12-10'`, [u.id])
  await q(`UPDATE users SET last_used_at = '2026-12-09T05:00:00Z' WHERE id = $1`, [u.id])
  assert.equal(await prepareBrief(u.id, NIGHT), 'asked')
})

const answer = (o: Partial<BriefAnswer['items'][number]>[] = []): BriefAnswer => ({
  headline: 'Today is light, with just your mentor chat at 6.',
  items: [
    { kind: 'doc', title: 'Notes for your mentor chat', why: 'Your chat with Prateek is at 6 this evening.', suggestion: 'Spend most of it on traction, since the review says investors will push hardest there.', event_id: 'ev-prateek', sections: [{ heading: 'Questions to bring', numbered: true, items: [{ text: 'What proof does a pre-seed fund expect?', label: 'the deck review', kind: 'drive', at: '2026-12-08' }] }] },
    { kind: 'task', title: 'Verify your domain contacts', why: 'Namecheap asked on 9 Dec to verify the domain contacts by 10 Dec.', suggestion: 'Check it first, since the domain is suspended otherwise.', once_started: "I'll check the contacts and report back.", steps: ['Open Namecheap', 'Check the contacts'], facts: [{ text: 'Namecheap asked to verify domain contacts by Dec 10.', label: 'Gmail', kind: 'mail', at: '2026-12-09' }], schedule_id: 'SCHEDULE' },
    { kind: 'read', title: 'Read the deck review', why: 'The deck review sits in your Drive.', suggestion: 'Turn its gaps into questions.', read: 'Read "Deck review" in their Drive and list its five gaps as questions.', event_id: 'ev-prateek' },
    ...o.map((x) => ({ kind: 'task' as const, title: 'Extra', why: 'x', suggestion: 'y', ...x })),
  ],
})

test('the answer is made once into a doc, a suggested task and reading that begins at 08:00', opts, async () => {
  const u = await person()
  await withCalendar(u)
  await prepareBrief(u.id, NIGHT)
  const deadline = await schedules.add({ userId: u.id, kind: 'anticipate', title: 'Verify the domain contacts', cron: null, nextRunAt: MORNING, instructions: 'x' })
  const [b] = await q<{ id: string }>(`SELECT id FROM briefs WHERE user_id = $1`, [u.id])
  const a = answer([{ title: 'Your divorce papers' }, { title: 'A fourth thing' }])
  a.items[1]!.schedule_id = deadline
  const made = (await makeBrief({ briefId: b!.id, events: ['ev-prateek'], deadlines: [deadline], result: a }))!
  assert.deepEqual(made.map((m) => m.kind), ['doc', 'task', 'read'], 'at most three, and none whose title names a private matter')
  assert.equal(await makeBrief({ briefId: b!.id, events: [], deadlines: [], result: a }), undefined, 'made once')
  const doc = (await pages.byId(made[0]!.id))!
  assert.deepEqual([doc.kind, doc.madeUnasked, doc.sourceRef, doc.isPublic], ['doc', true, 'ev-prateek', false])
  const [t] = await q<{ status: string; why: string }>(`SELECT status, why FROM tasks WHERE id = $1`, [made[1]!.id])
  assert.deepEqual([t!.status, t!.why], ['suggested', 'Namecheap asked on 9 Dec to verify the domain contacts by 10 Dec.'])
  const [read] = await q<{ status: string; instructions: string; run_at: Date }>(`SELECT t.status, t.instructions, j.run_at FROM tasks t JOIN jobs j ON j.payload->>'taskId' = t.id WHERE t.id = $1`, [made[2]!.id])
  assert.equal(read!.status, 'running')
  assert.match(read!.instructions, /Started by the assistant on its own/)
  assert.equal(read!.run_at.toISOString(), '2026-12-10T02:30:00.000Z', 'begun at their 08:00, never in the night')
  const [row] = await q<{ state: string }>(`SELECT state FROM briefs WHERE id = $1`, [b!.id])
  assert.equal(row!.state, 'ready')
})

test('at 08:00 it is said once, the deadline it names is not said again, and a late answer is let go', opts, async () => {
  const u = await person()
  await withCalendar(u)
  await prepareBrief(u.id, NIGHT)
  const deadline = await schedules.add({ userId: u.id, kind: 'anticipate', title: 'Verify the domain contacts', cron: null, nextRunAt: MORNING, instructions: 'x' })
  const [b] = await q<{ id: string }>(`SELECT id FROM briefs WHERE user_id = $1`, [u.id])
  const a = answer()
  a.items[1]!.schedule_id = deadline
  await makeBrief({ briefId: b!.id, events: ['ev-prateek'], deadlines: [deadline], result: a })
  assert.equal(await sendBriefs(new Date('2026-12-10T02:00:00Z')), 0, 'not before their 08:00')
  assert.equal(await sendBriefs(MORNING), 1)
  assert.equal(await sendBriefs(MORNING), 0, 'once')
  const [e] = await q<{ id: string; kind: string; payload: Record<string, unknown>; createdAt: Date }>(`SELECT id, kind, payload, created_at AS "createdAt" FROM events WHERE user_id = $1 AND kind = 'initiative'`, [u.id])
  assert.equal(e!.payload.kind, 'brief')
  const [s] = await q<{ active: boolean }>(`SELECT active FROM schedules WHERE id = $1`, [deadline])
  assert.equal(s!.active, false, 'the morning reminder the brief already says is not said again')
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE kind = 'agent_turn' AND user_id = $1`, [u.id])
  assert.equal(n, 1, 'Impulse is woken to say it')
  const ctx = await buildContext(u, [e as never], MORNING)
  assert.match(ctx, /"Good morning" and their first name/)
  assert.match(ctx, /Today is light, with just your mentor chat at 6\./)
  assert.match(ctx, /A doc you made them: "Notes for your mentor chat" http/)
  assert.match(ctx, /Once started: I'll check the contacts and report back\./)
  // Another, whose answer came after 11:00: let go.
  const late = await person()
  await withCalendar(late)
  await prepareBrief(late.id, NIGHT)
  const [lb] = await q<{ id: string }>(`SELECT id FROM briefs WHERE user_id = $1`, [late.id])
  await makeBrief({ briefId: lb!.id, events: ['ev-prateek'], deadlines: [], result: answer() })
  assert.equal(await sendBriefs(new Date('2026-12-10T06:00:00Z')), 0)
  const [l] = await q<{ state: string }>(`SELECT state FROM briefs WHERE id = $1`, [lb!.id])
  assert.equal(l!.state, 'skipped')
})

test('Delete imported data removes the briefs and forgets one still out', opts, async () => {
  const { deleteImportedData } = await import('../src/web/account.ts')
  const u = await person()
  await withCalendar(u)
  await prepareBrief(u.id, NIGHT)
  await deleteImportedData(u.id)
  assert.equal((await q(`SELECT 1 FROM briefs WHERE user_id = $1`, [u.id])).length, 0)
  assert.deepEqual(await calls(u.id), [], 'the call not yet sent is forgotten')
})

test('someone back after a quiet month is in the next night’s brief again', opts, async () => {
  const u = await person({ wrote: new Date(NIGHT.getTime() - 40 * 86_400_000) })
  await briefPeople(NIGHT, 100)
  const { users: repo } = await import('../src/db/repo.ts')
  await repo.touch(u.id, 'user')
  const [{ next }] = await q<{ next: Date }>(`SELECT next_brief_at AS next FROM users WHERE id = $1`, [u.id])
  assert.ok(next.getTime() <= Date.now(), 'due again at once, and taken at their next night')
})

test('a brief may end with one tool of the day, never twice in a week, and only one they could connect', opts, async () => {
  const { config } = await import('../src/config.ts')
  const was = config.notion.clientId
  config.notion.clientId = 'notion-test'
  try {
    const u = await person()
    await q(`INSERT INTO memory_notes (id, user_id, kind, text, source) VALUES (gen_random_uuid()::text, $1, 'observation', 'Notion sent three page invites this week.', 'gmail:v@example.com')`, [u.id])
    await prepareBrief(u.id, NIGHT)
    const [b] = await q<{ id: string }>(`SELECT id FROM briefs WHERE user_id = $1`, [u.id])
    const tool = { provider: 'notion', why: 'three Notion page invites reached your mail this week, and I cannot open them' }
    await makeBrief({ briefId: b!.id, events: [], deadlines: [], result: { ...answer(), items: answer().items.slice(1, 2), tool } })
    const [kept] = await q<{ items: { tool?: { provider: string; name: string } } }>(`SELECT items FROM briefs WHERE id = $1`, [b!.id])
    assert.deepEqual([kept!.items.tool?.provider, kept!.items.tool?.name], ['notion', 'Notion'])
    // The next morning: none, as one was named this week.
    await q(`INSERT INTO memory_notes (id, user_id, kind, text, source) VALUES (gen_random_uuid()::text, $1, 'observation', 'Something new.', 'gmail:v@example.com')`, [u.id])
    await prepareBrief(u.id, new Date(NIGHT.getTime() + 86_400_000))
    const [b2] = await q<{ id: string }>(`SELECT id FROM briefs WHERE user_id = $1 AND id <> $2`, [u.id, b!.id])
    await makeBrief({ briefId: b2!.id, events: [], deadlines: [], result: { ...answer(), items: answer().items.slice(1, 2), tool } })
    const [again] = await q<{ items: { tool?: unknown } }>(`SELECT items FROM briefs WHERE id = $1`, [b2!.id])
    assert.equal(again!.items.tool, undefined)
    // Never a service that is not there to connect.
    const other = await person()
    await q(`INSERT INTO memory_notes (id, user_id, kind, text, source) VALUES (gen_random_uuid()::text, $1, 'observation', 'x', 'gmail:v@example.com')`, [other.id])
    await prepareBrief(other.id, NIGHT)
    const [b3] = await q<{ id: string }>(`SELECT id FROM briefs WHERE user_id = $1`, [other.id])
    await makeBrief({ briefId: b3!.id, events: [], deadlines: [], result: { ...answer(), items: answer().items.slice(1, 2), tool: { provider: 'myspace', why: 'x' } } })
    const [none] = await q<{ items: { tool?: unknown } }>(`SELECT items FROM briefs WHERE id = $1`, [b3!.id])
    assert.equal(none!.items.tool, undefined)
  } finally {
    config.notion.clientId = was
  }
})

test('both passes go on claiming while a batch comes back full, so nobody due is left for tomorrow', opts, async () => {
  const people = [await person(), await person(), await person()]
  assert.equal(await queueBriefs(NIGHT, 2), 3, 'three people, two at a time')
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE kind = 'brief_prepare'`)
  assert.equal(n, 3)
  for (const u of people) {
    await withCalendar(u)
    await prepareBrief(u.id, NIGHT)
    const [b] = await q<{ id: string }>(`SELECT id FROM briefs WHERE user_id = $1`, [u.id])
    await makeBrief({ briefId: b!.id, events: ['ev-prateek'], deadlines: [], result: answer() })
  }
  assert.equal(await sendBriefs(MORNING, 2), 3)
})

test('a brief that fails part way is never stuck: put back with nothing made, sent with what was made', opts, async () => {
  const u = await person()
  await withCalendar(u)
  await prepareBrief(u.id, NIGHT)
  const [b] = await q<{ id: string }>(`SELECT id FROM briefs WHERE user_id = $1`, [u.id])
  const save = pages.saveDoc
  pages.saveDoc = async () => { throw new Error('storage is down') }
  try {
    await assert.rejects(() => makeBrief({ briefId: b!.id, events: ['ev-prateek'], deadlines: [], result: answer() }), /storage is down/)
    const [r] = await q<{ state: string }>(`SELECT state FROM briefs WHERE id = $1`, [b!.id])
    assert.equal(r!.state, 'asked', 'nothing made: put back for the retry')
    // The task comes first this time, then the doc fails: the brief is kept with the task.
    const a = answer()
    const made = (await makeBrief({ briefId: b!.id, events: ['ev-prateek'], deadlines: [], result: { ...a, items: [a.items[1]!, a.items[0]!] } }))!
    assert.deepEqual(made.map((m) => m.kind), ['task'])
    const [r2] = await q<{ state: string }>(`SELECT state FROM briefs WHERE id = $1`, [b!.id])
    assert.equal(r2!.state, 'ready')
  } finally {
    pages.saveDoc = save
  }
  // A brief whose answer never came is found on its own small index.
  await q(`UPDATE briefs SET state = 'asked', created_at = $2::timestamp - interval '13 hours' WHERE id = $1`, [b!.id, MORNING])
  assert.equal(await watchStuckBriefs(MORNING), 1)
})

test('nothing kept from a brief holds a health detail or a number that identifies, and a started task has its facts', opts, async () => {
  const u = await person()
  await withCalendar(u)
  await prepareBrief(u.id, NIGHT)
  const [b] = await q<{ id: string }>(`SELECT id FROM briefs WHERE user_id = $1`, [u.id])
  const task = answer().items[1]!
  const made = (await makeBrief({
    briefId: b!.id, events: ['ev-prateek'], deadlines: [],
    result: {
      headline: 'Your court hearing is at 10.',
      items: [
        { ...task, title: 'Book a follow up', facts: [{ text: 'The lab results show diabetes.', label: 'Gmail', kind: 'mail', at: '2026-12-09' }] },
        { ...task, title: 'Pay the bill', steps: ['Pay with card 4111 1111 1111 1111'] },
        task,
      ],
    },
  }))!
  assert.deepEqual(made.map((m) => m.title), ['Verify your domain contacts'])
  const [t] = await q<{ instructions: string }>(`SELECT instructions FROM tasks WHERE id = $1`, [made[0]!.id])
  assert.match(t!.instructions, /Namecheap asked to verify domain contacts by Dec 10\. \(Gmail, 2026-12-09\)/)
  assert.match(t!.instructions, /1\. Open Namecheap/)
  const [row] = await q<{ items: { headline: string } }>(`SELECT items FROM briefs WHERE id = $1`, [b!.id])
  assert.equal(row!.items.headline, '', 'a headline a locked screen must not show is left out')
})

test('briefs are kept as long as the tool of the day looks back', () => {
  assert.ok(RETENTION.briefs >= TOOL_AGAIN_DAYS)
})
