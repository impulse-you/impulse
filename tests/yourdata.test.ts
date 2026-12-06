// What Impulse keeps about a person, shown to them and theirs to remove: reminders and routines, memories and
// house rules, a download of all of it, and today's usage. Every route answers for the signed-in person's own
// things only.
import { hasDb, wipe } from './helpers/testdb.ts'
import './helpers/no-numbers.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handle } from '../src/server.ts'
import '../src/routes.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { events, memory, schedules, users, type User } from '../src/db/repo.ts'
import { hashToken } from '../src/web/tokens.ts'
import { fireSchedules } from '../src/worker.ts'
import { onLocation } from '../src/place/places.ts'
import { mainTools } from '../src/agent/tools.ts'
import { buildContext } from '../src/agent/context.ts'
import { learnPatterns } from '../src/memory/patterns.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { groupNotes, noteView, usageNote, type Note } from '../web/src/lib/your-data.ts'
import { usage, usageLine } from '../src/agent/usage.ts'
import { learnFrom } from '../src/memory/learn.ts'
import type { AgentEvent } from '../src/db/repo.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { vault } from '../src/vault/vault.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let server: Server
let base = ''

before(async () => {
  setKek(new LocalKek())
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  setKek(undefined)
  server.close()
  if (hasDb) await closeDb()
})

let n = 0
/** Someone signed in: their account and the cookie their browser would send. */
async function person(name = 'Sam Rao') {
  const phone = `+1202555${String(1000 + ++n).slice(-4)}`
  const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `yd${n}${Math.random().toString(36).slice(2, 6)}@mail.impulse.you` })
  await q(`UPDATE users SET name = $2, email = $3 WHERE id = $1`, [u.id, name, `${phone.slice(-4)}@example.com`])
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  return { u: (await users.byId(u.id))!, cookie: `imp_s=${token}` }
}
const call = async (method: string, path: string, cookie?: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: r.status, headers: r.headers, text: await r.clone().text(), data: (await r.json().catch(() => ({}))) as Record<string, any> }
}
const tool = (u: User, name: string) => mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === name)!

async function someSchedules(u: User) {
  const daily = await schedules.add({ userId: u.id, kind: 'cron', title: 'Market recap', cron: '15 19 * * 1-5', nextRunAt: new Date('2026-12-07T13:45:00Z'), instructions: 'Send a market recap' })
  const once = await schedules.add({ userId: u.id, kind: 'reminder', title: 'Call mum', cron: null, nextRunAt: new Date('2026-12-06T12:30:00Z'), instructions: 'Remind them to call mum' })
  const [place] = await q<{ id: string }>(`INSERT INTO schedules (id, user_id, kind, title, payload) VALUES (gen_random_uuid(), $1, 'place', 'Office', $2) RETURNING id`, [u.id, JSON.stringify({ lat: 12.97, lon: 77.59, radius: 150, on: 'arrive', instructions: 'Remind them to call Raj', inside: false })])
  return { daily, once, place: place!.id }
}

test('reminders and routines: every one listed in words, only to its owner', opts, async () => {
  const sam = await person()
  const other = await person('Kim Lee')
  await someSchedules(sam.u)
  assert.equal((await call('GET', '/api/schedules')).status, 401, 'signed out, nothing')
  const mine = (await call('GET', '/api/schedules', sam.cookie)).data.schedules as Array<{ title: string; label: string; detail: string }>
  assert.deepEqual(mine.map((s) => [s.title, s.label, s.detail]), [
    ['Call mum', 'Reminder', 'Once, Sun 6 Dec at 18:00.'],
    ['Market recap', 'Routine', 'Every weekday at 19:15. Next Mon 7 Dec at 19:15.'],
    ['Office', 'Place', 'Each time you arrive, from the locations you share.'],
  ])
  assert.deepEqual((await call('GET', '/api/schedules', other.cookie)).data.schedules, [], 'another person sees none of them')
})

test('another person cannot delete a reminder; its owner can, once', opts, async () => {
  const sam = await person()
  const other = await person('Kim Lee')
  const { daily } = await someSchedules(sam.u)
  assert.equal((await call('DELETE', `/api/schedules/${daily}`, other.cookie)).status, 404, "another person's id is refused")
  assert.equal((await call('DELETE', `/api/schedules/${daily}`)).status, 401)
  assert.equal((await schedules.all(sam.u.id)).length, 3, 'still there for its owner')
  assert.equal((await call('DELETE', `/api/schedules/${daily}`, sam.cookie)).status, 200)
  assert.equal((await call('DELETE', `/api/schedules/${daily}`, sam.cookie)).status, 404, 'already gone')
  assert.equal((await call('DELETE', '/api/schedules/no-such-id', sam.cookie)).status, 404)
  assert.deepEqual((await schedules.all(sam.u.id)).map((s) => s.title).sort(), ['Call mum', 'Office'])
})

test('a deleted schedule never fires: not when due, not at a place, not if it had just gone off', opts, async () => {
  const sam = await person()
  const { daily, once, place } = await someSchedules(sam.u)
  // Both are due; one is deleted first.
  await q(`UPDATE schedules SET next_run_at = now() - interval '1 minute' WHERE id IN ($1, $2)`, [daily, once])
  assert.equal((await call('DELETE', `/api/schedules/${once}`, sam.cookie)).status, 200)
  await fireSchedules(new Date())
  const fired = (await events.pending(sam.u.id)).filter((e) => e.kind === 'timer').map((e) => e.payload.scheduleId)
  assert.deepEqual(fired, [daily], 'only the one still there went off')
  // The routine went off a moment ago and the agent has not got to it yet: deleting it now drops that too.
  assert.equal((await call('DELETE', `/api/schedules/${daily}`, sam.cookie)).status, 200)
  assert.deepEqual((await events.pending(sam.u.id)).filter((e) => e.kind === 'timer'), [], 'nothing left to say about it')
  // A place: arriving there no longer does anything.
  assert.equal((await call('DELETE', `/api/schedules/${place}`, sam.cookie)).status, 200)
  await onLocation(sam.u.id, { lat: 12.97, lon: 77.59 })
  assert.deepEqual((await events.pending(sam.u.id)).filter((e) => e.kind === 'timer'), [])
  // And asked in chat, the same: the agent's cancel says when there was nothing to stop.
  const again = await schedules.add({ userId: sam.u.id, kind: 'reminder', title: 'Pay rent', cron: null, nextRunAt: new Date(Date.now() - 60_000), instructions: 'Pay rent' })
  assert.equal(await tool(sam.u, 'cancel_schedule').run({ id: again }), 'Stopped.')
  assert.match(String(await tool(sam.u, 'cancel_schedule').run({ id: again })), /No running schedule/)
  await fireSchedules(new Date())
  assert.deepEqual((await events.pending(sam.u.id)).filter((e) => e.kind === 'timer'), [])
})

test('the agent sees every schedule: the context says when it shows only some, and list_schedules has them all', opts, async () => {
  const sam = await person()
  for (let i = 0; i < 18; i++) await schedules.add({ userId: sam.u.id, kind: 'reminder', title: `Reminder ${i}`, cron: null, nextRunAt: new Date(Date.now() + (i + 1) * 3600_000), instructions: `Say ${i}` })
  const ctx = await buildContext(sam.u, [])
  assert.match(ctx, /## Schedules \(the 15 soonest of more: list_schedules shows every one/)
  assert.ok(ctx.includes('"Reminder 14"') && !ctx.includes('"Reminder 15"'), 'the context shows the 15 soonest')
  const listed = String(await tool(sam.u, 'list_schedules').run({}))
  for (let i = 0; i < 18; i++) assert.ok(listed.includes(`Reminder "Reminder ${i}"`), `list_schedules has Reminder ${i}`)
  assert.match(listed, /Does: Say 17/)
  // Under the limit, no note.
  await q(`DELETE FROM schedules WHERE title <> 'Reminder 0'`)
  assert.doesNotMatch(await buildContext(sam.u, []), /list_schedules shows every one/)
  const other = await person('Kim Lee')
  assert.equal(await tool(other.u, 'list_schedules').run({}), 'Nothing scheduled.')
})

async function someNotes(u: User) {
  return {
    rule: await memory.add(u.id, 'rule', 'Never book Ryanair'),
    seat: await memory.add(u.id, 'preference', 'Prefers aisle seats', 'flights'),
    wife: await memory.add(u.id, 'person', 'Allergic to peanuts', 'Priya (wife)'),
    habit: await memory.add(u.id, 'pattern', 'Leaves for the airport about 2h45m before domestic flights (evidence: 3 Nov, 18 Nov; confidence high)', 'airport-departure'),
    later: await memory.add(u.id, 'said_once', 'Mentioned they hate early meetings'),
    seen: await memory.add(u.id, 'observation', 'Flight 6E 204 on 12 Dec', 'google'),
    site: await memory.add(u.id, 'howto', 'Log in with the OTP', 'swiggy.com'),
  }
}

test('what Impulse knows: its notes by kind, only to their owner; what it keeps for itself is counted, not listed', opts, async () => {
  const sam = await person()
  const other = await person('Kim Lee')
  await someNotes(sam.u)
  assert.equal((await call('GET', '/api/memories')).status, 401)
  const r = (await call('GET', '/api/memories', sam.cookie)).data as { notes: Note[]; observed: number }
  assert.deepEqual(r.notes.map((n) => n.kind).sort(), ['pattern', 'person', 'preference', 'rule', 'said_once'], 'observations and site notes are not listed; a new kind is')
  assert.equal(r.observed, 1)
  assert.deepEqual(groupNotes(r.notes).map((g) => [g.title, g.notes.length]), [['House rules', 1], ['Preferences', 1], ['People', 1], ['Habits', 1], ['Other notes', 1]])
  assert.deepEqual((await call('GET', '/api/memories', other.cookie)).data, { notes: [], observed: 0 }, 'another person sees none of them')
})

test('a note reads as a line: its subject over it, a habit over its evidence', () => {
  const n = (kind: string, text: string, subject: string | null = null): Note => ({ id: 'x', kind, subject, text, updatedAt: '' })
  assert.deepEqual(noteView(n('person', 'Allergic to peanuts', 'Priya (wife)')), { title: 'Priya (wife)', detail: 'Allergic to peanuts' })
  assert.deepEqual(noteView(n('preference', 'Orders from Blinkit', 'groceries')), { title: 'Groceries', detail: 'Orders from Blinkit' })
  assert.deepEqual(noteView(n('rule', 'Never book Ryanair')), { title: 'Never book Ryanair' })
  assert.deepEqual(noteView(n('pattern', 'Leaves 2h45m before flights (evidence: 3 Nov, 18 Nov; Uber both times; confidence high)', 'airport-departure')), { title: 'Leaves 2h45m before flights', detail: 'Based on 3 Nov, 18 Nov; Uber both times' })
  assert.deepEqual(noteView(n('pattern', 'Reorders milk on Sundays', 'milk')), { title: 'Reorders milk on Sundays' })
  assert.deepEqual(groupNotes([]), [])
})

test('another person cannot delete a note; its owner can, once', opts, async () => {
  const sam = await person()
  const other = await person('Kim Lee')
  const { rule } = await someNotes(sam.u)
  assert.equal((await call('DELETE', `/api/memories/${rule}`, other.cookie)).status, 404, "another person's id is refused")
  assert.equal((await call('DELETE', `/api/memories/${rule}`)).status, 401)
  assert.deepEqual((await memory.rules(sam.u.id)).map((r) => r.text), ['Never book Ryanair'], 'still there for its owner')
  assert.equal((await call('DELETE', `/api/memories/${rule}`, sam.cookie)).status, 200)
  assert.equal((await call('DELETE', `/api/memories/${rule}`, sam.cookie)).status, 404, 'already gone')
  assert.deepEqual(await memory.rules(sam.u.id), [])
})

test('a deleted note or house rule no longer reaches the agent', opts, async () => {
  const sam = await person()
  const { rule, seat, wife } = await someNotes(sam.u)
  const before = await buildContext(sam.u, [])
  assert.match(before, /## House rules \(always follow\)\n- Never book Ryanair/)
  assert.match(before, /Prefers aisle seats/)
  assert.match(before, /Allergic to peanuts/)
  for (const id of [rule, seat]) assert.equal((await call('DELETE', `/api/memories/${id}`, sam.cookie)).status, 200)
  const ctx = await buildContext(sam.u, [])
  assert.doesNotMatch(ctx, /Ryanair/)
  assert.doesNotMatch(ctx, /## House rules/)
  assert.doesNotMatch(ctx, /aisle/)
  assert.match(ctx, /Allergic to peanuts/, 'the rest is still remembered')
  // Nor can the agent find it by searching.
  assert.doesNotMatch(String(await tool(sam.u, 'recall').run({ query: 'aisle seats flights' })), /aisle/)
  // Asked in chat, the same path, and it says when there was nothing to forget.
  assert.equal(await tool(sam.u, 'update_memory').run({ id: wife, forget: true }), 'Done.')
  assert.match(String(await tool(sam.u, 'update_memory').run({ id: wife, forget: true })), /No note/)
  assert.doesNotMatch(await buildContext(sam.u, []), /peanuts/)
})

test('a forgotten habit is not learned again by the daily pass', opts, async () => {
  const sam = await person()
  const { habit } = await someNotes(sam.u)
  for (const t of ['Goa trip', 'Delhi trip', 'Mumbai trip']) await memory.add(sam.u.id, 'timeline', `${t} in November`)
  assert.equal((await call('DELETE', `/api/memories/${habit}`, sam.cookie)).status, 200)
  // The model finds the same habit in the same history, and one new one.
  const model = new ScriptedModel([], [{ patterns: [
    { key: 'airport-departure', pattern: 'Leaves for the airport about 2h45m before domestic flights', evidence: '3 Nov, 18 Nov', confidence: 'high' },
    { key: 'sunday-milk', pattern: 'Reorders milk on Sundays', evidence: '2 Nov, 9 Nov, 16 Nov', confidence: 'high' },
  ] }]).install()
  try {
    const kept = await learnPatterns(sam.u.id)
    assert.deepEqual(kept.map((p) => p.key), ['sunday-milk'])
    assert.match(String(model.decisions[0]!.messages[0]!.content), /Habits they asked you to forget. Never write these again, under any key:\n- airport-departure: Leaves for the airport/)
    model.done()
  } finally {
    uninstall()
  }
  const habits = (await memory.all(sam.u.id)).filter((m) => m.kind === 'pattern').map((m) => m.subject)
  assert.deepEqual(habits, ['sunday-milk'])
  // What is kept to keep it forgotten is its key and its one sentence, never the evidence it was learned from.
  const kept = await q<{ payload: Record<string, unknown> }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'memory_forgotten'`, [sam.u.id])
  assert.deepEqual(kept.map((k) => k.payload), [{ kind: 'pattern', key: 'airport-departure', text: 'Leaves for the airport about 2h45m before domestic flights' }])
})

test('a habit is something done regularly: the pass never sees its own old guesses, and one not found again is retired', opts, async () => {
  const sam = await person()
  for (const t of ['Goa trip', 'Delhi trip', 'Mumbai trip', 'Pune trip', 'Jaipur trip']) await memory.add(sam.u.id, 'timeline', `${t} in November`)
  // Two late-night snack orders once made a habit (the owner, 2026-12-06), and a real one is kept too.
  await memory.add(sam.u.id, 'pattern', 'Orders Maggi and tender coconut late at night (evidence: 2 Dec, 4 Dec; confidence medium)', 'late-night-snacks')
  await memory.add(sam.u.id, 'pattern', 'Reorders milk on Sundays (evidence: 2 Nov, 9 Nov; confidence high)', 'sunday-milk')
  const model = new ScriptedModel([], [{ patterns: [
    { key: 'sunday-milk', pattern: 'Reorders milk on Sundays', evidence: '2 Nov, 9 Nov, 16 Nov, 23 Nov', confidence: 'high' },
  ] }]).install()
  try {
    await learnPatterns(sam.u.id)
    const asked = model.decisions[0]!
    const said = String(asked.messages[0]!.content)
    const system = typeof asked.system === 'string' ? asked.system : asked.system.map((b) => b.text).join('')
    assert.doesNotMatch(said, /Maggi|late at night|Reorders milk/, 'its own earlier habits are not shown to it as evidence')
    assert.match(system, /A preference is how they like something done when they do it[^.]*\): two consistent examples are enough/)
    assert.match(system, /A routine is that they do something regularly[^.]*\): it needs at least three consistent examples on different days, spread over at least three weeks/)
    assert.match(system, /An occasional purchase is never a routine/)
    model.done()
  } finally {
    uninstall()
  }
  const habits = (await memory.all(sam.u.id)).filter((m) => m.kind === 'pattern').map((m) => m.subject)
  assert.deepEqual(habits, ['sunday-milk'], 'the snack habit, not found again, is retired')
  // Retired is not forgotten: nothing is kept to stop it being found again if it becomes real.
  const forgotten = await q(`SELECT 1 FROM events WHERE user_id = $1 AND kind = 'memory_forgotten'`, [sam.u.id])
  assert.equal(forgotten.length, 0)
})

test('a preference the pass learns is kept as a preference and never retired; only a routine lapses', opts, async () => {
  const sam = await person()
  for (const t of ['Goa trip', 'Delhi trip', 'Mumbai trip', 'Pune trip', 'Jaipur trip']) await memory.add(sam.u.id, 'timeline', `${t} in November`)
  // Learned earlier as habits: one a preference whose evidence has since aged out, one a lapsed routine.
  await memory.add(sam.u.id, 'pattern', 'For Maggi, plain Masala 280 g (evidence: 28 Nov, 29 Nov; confidence high)', 'maggi-plain')
  await memory.add(sam.u.id, 'pattern', 'Orders snacks late at night (evidence: 28 Nov, 29 Nov; confidence medium)', 'late-night-snacks')
  // Learned before as a preference, and not found this time.
  await memory.add(sam.u.id, 'preference', 'Wants links sent with answers (evidence: 3 Dec, 4 Dec; confidence high)', 'links-with-answers')
  const model = new ScriptedModel([], [{ patterns: [
    { key: 'maggi-plain', type: 'preference', pattern: 'For Maggi, plain Masala 280 g', evidence: '28 Nov, 29 Nov', confidence: 'high' },
    { key: 'sunday-milk', type: 'routine', pattern: 'Reorders milk on Sundays', evidence: '2, 9, 16, 23 Nov', confidence: 'high' },
  ] }]).install()
  try {
    await learnPatterns(sam.u.id)
    model.done()
  } finally {
    uninstall()
  }
  const kept = (await memory.all(sam.u.id)).filter((m) => m.kind === 'pattern' || m.kind === 'preference').map((m) => `${m.kind}:${m.subject}`).sort()
  assert.deepEqual(kept, ['pattern:sunday-milk', 'preference:links-with-answers', 'preference:maggi-plain'], 'the preference moved across and the old one stayed; only the lapsed routine went')
})

test('the download has what Impulse keeps, and never what is in the vault', opts, async () => {
  const sam = await person()
  const other = await person('Kim Lee')
  const { habit } = await someNotes(sam.u)
  assert.equal((await call('DELETE', `/api/memories/${habit}`, sam.cookie)).status, 200)
  const { once } = await someSchedules(sam.u)
  await schedules.cancel(sam.u.id, once)
  await q(`INSERT INTO pages (id, user_id, title, summary, is_public, r2_key) VALUES ('pg-trip', $1, 'Goa trip', 'Three days in Goa', false, 'pages/pg-trip.html')`, [sam.u.id])
  await q(`INSERT INTO page_data (page_id, data) VALUES ('pg-trip', '{"e-1": {"what": "Boat", "amount": 40}}')`)
  // Values that must never leave the vault, each one distinct enough to find anywhere in the file.
  await vault.add(sam.u.id, 'login', 'Blinkit', { username: 'sam.private.login', password: 'hunter2-correct-horse', totp_secret: 'JBSWY3DPEHPK3PXP' }, ['blinkit.com'])
  await vault.add(sam.u.id, 'card', 'Travel card', { name: 'SAM CARDHOLDER', number: '5555 5555 5555 4444', exp_month: '7', exp_year: '2031', zip: '560099' })
  await vault.add(sam.u.id, 'personal', 'Home', { address_line1: '42 Lavelle Road', city: 'Bengaluru', postal_code: '560001', id_number: 'ABCDE1234F', date_of_birth: '1990-05-01' })

  assert.equal((await call('POST', '/api/me/export')).status, 401, 'signed out, nothing')
  const r = await call('POST', '/api/me/export', sam.cookie, {})
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-disposition') ?? '', /^attachment; filename="impulse-data-\d{4}-\d{2}-\d{2}\.json"$/)
  for (const secret of ['sam.private.login', 'hunter2', 'JBSWY3DPEHPK3PXP', 'SAM CARDHOLDER', '5555', '4444', '2031', '560099', 'Lavelle', 'Bengaluru', '560001', 'ABCDE1234F', '1990-05-01', 'blinkit.com', 'sealed']) {
    assert.ok(!r.text.includes(secret), `the file never holds "${secret}"`)
  }
  const d = r.data
  assert.deepEqual(d.vault.map((v: { kind: string; name: string }) => [v.kind, v.name]).sort(), [['card', 'Travel card'], ['login', 'Blinkit'], ['personal', 'Home']], 'vault items by name only')
  assert.deepEqual(d.houseRules.map((x: { rule: string }) => x.rule), ['Never book Ryanair'])
  assert.deepEqual(d.memories.map((m: { kind: string }) => m.kind).sort(), ['howto', 'observation', 'person', 'preference', 'said_once'], 'every note it keeps, not only those listed in Settings')
  assert.deepEqual(d.forgottenHabits.map((f: { habit: string }) => f.habit), ['Leaves for the airport about 2h45m before domestic flights'], 'and what it keeps of a habit they had it forget')
  assert.ok(!r.text.includes('evidence'), 'never the evidence a forgotten habit was learned from')
  assert.deepEqual(d.schedules.map((x: { title: string; status: string }) => [x.title, x.status]), [['Market recap', 'running'], ['Call mum', 'stopped or done'], ['Office', 'running']])
  assert.equal(d.schedules[0].repeats, 'Every weekday at 19:15')
  assert.deepEqual(d.pages.map((p: { title: string; summary: string }) => [p.title, p.summary]), [['Goa trip', 'Three days in Goa']])
  assert.deepEqual(d.pages[0].entered, { 'e-1': { what: 'Boat', amount: 40 } }, 'what was entered on a page goes with it')
  assert.equal(d.account.phone, sam.u.phone)
  assert.deepEqual(d.summary, [
    '5 notes Impulse remembers about you, and 1 house rule.',
    '2 reminders and routines running, and 1 stopped or done.',
    '1 page Impulse made for you.',
    '3 items in your vault, by name only.',
    '0 connected accounts.',
    '1 habit you asked Impulse to forget, kept only so it does not learn it again.',
  ])
  // Someone else's download has none of it.
  const theirs = await call('POST', '/api/me/export', other.cookie, {})
  for (const mine of ['Ryanair', 'Market recap', 'Goa trip', 'Travel card', sam.u.phone]) assert.ok(!theirs.text.includes(mine), `another person's file has no "${mine}"`)
})

test('a person can download their data a few times a day, then is told when they can again', opts, async () => {
  const saved = process.env.IMPULSE_LIMITS
  delete process.env.IMPULSE_LIMITS
  try {
    const sam = await person()
    const other = await person('Kim Lee')
    for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/me/export', sam.cookie, {})).status, 200)
    const sixth = await call('POST', '/api/me/export', sam.cookie, {})
    assert.equal(sixth.status, 429)
    assert.equal(sixth.data.error, 'You can download your data 5 times a day. Try again tomorrow.')
    assert.equal((await call('POST', '/api/me/export', other.cookie, {})).status, 200, 'the limit is per person')
  } finally {
    if (saved === undefined) delete process.env.IMPULSE_LIMITS
    else process.env.IMPULSE_LIMITS = saved
  }
})

test("today's usage reaches the agent as a share of the allowance, with when it resets and what happens past it", opts, async () => {
  const saved = { allowance: process.env.IMPULSE_DAILY_ALLOWANCE_USD, slow: process.env.IMPULSE_SLOW_REPLY_SECONDS, admins: process.env.IMPULSE_ADMIN_PHONES }
  process.env.IMPULSE_DAILY_ALLOWANCE_USD = '5'
  delete process.env.IMPULSE_SLOW_REPLY_SECONDS
  delete process.env.IMPULSE_ADMIN_PHONES
  try {
    const sam = await person()
    // 17:30 in Kolkata. Yesterday evening's spend is not today's.
    const now = new Date('2026-12-05T12:00:00Z')
    const spent = (usd: number, at: string) => q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, usd, created_at) VALUES (gen_random_uuid(), $1, 'm', 'main:reply', 0, 0, $2, $3)`, [sam.u.id, usd, at])
    await spent(3, '2026-12-04T18:00:00Z')
    await spent(1.5, '2026-12-05T04:00:00Z')
    await spent(0.5, '2026-12-05T11:00:00Z')
    const ctx = await buildContext(sam.u, [], now)
    assert.match(ctx, /Today's usage: 40% of their daily allowance used\. It resets at midnight their time \(in 6 h 30 min\)\. Past it nothing stops: each reply waits about 2 minutes before it starts/)
    assert.doesNotMatch(ctx, /being slowed/, 'not past it yet')
    assert.doesNotMatch(ctx.split('\n').find((l) => l.startsWith("Today's usage"))!, /\$|USD|dollar|\d\.\d/i, 'a share, never money')
    // Past it: the agent knows its replies are being slowed.
    await spent(4, '2026-12-05T11:30:00Z')
    const over = await usage(sam.u, now)
    assert.deepEqual([over.percent, over.over, over.slowSeconds], [100, true, 120])
    assert.match(usageLine(over, sam.u.timeZone, now), /100% of their daily allowance used\..* They are past it now, so your replies are being slowed\./)
    assert.match(usageLine(over, sam.u.timeZone, now, { used: 3.4, allowance: 10 }), /Calls: 3 of 10 minutes used today/)
    // The people who run Impulse have no allowance.
    process.env.IMPULSE_ADMIN_PHONES = sam.u.phone
    assert.equal(usageLine(await usage(sam.u, now), sam.u.timeZone, now), "Today's usage: no daily allowance (they help run Impulse), so their replies are never slowed.")
    delete process.env.IMPULSE_ADMIN_PHONES
    // Settings is told the wait too, to say it as it is.
    const api = (await call('GET', '/api/usage', sam.cookie)).data
    assert.equal(api.slowSeconds, 120)
  } finally {
    for (const [k, v] of [['IMPULSE_DAILY_ALLOWANCE_USD', saved.allowance], ['IMPULSE_SLOW_REPLY_SECONDS', saved.slow], ['IMPULSE_ADMIN_PHONES', saved.admins]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
})

test("Settings says what happens past today's allowance: slower replies, not a pause", () => {
  assert.equal(usageNote({ over: false, slowSeconds: 120 }), undefined)
  assert.equal(usageNote({ over: true, slowSeconds: 120 }), "You've used today's allowance, so each reply waits about 2 minutes before it starts, until midnight. Approvals, your reminders and work already under way still go straight through.")
  assert.match(usageNote({ over: true, slowSeconds: 60 })!, /about a minute before/)
  assert.match(usageNote({ over: true, slowSeconds: 30 })!, /about 30 seconds before/)
  assert.doesNotMatch(usageNote({ over: true, slowSeconds: 120 })!, /[:;—]|[Pp]aused/, 'no colons, semicolons or em dashes, and never "paused"')
})

// ---- With learning from one mention (learn.ts) -------------------------------------------------------------

let m = 0
/** Something they wrote, `minutesAgo` before now, as the wake that reads it holds it. */
const wrote = (text: string, minutesAgo: number): AgentEvent => ({ id: `w${++m}`, kind: 'message', payload: { channel: 'whatsapp', providerId: `wp${m}`, kind: 'text', text }, createdAt: new Date(Date.now() - minutesAgo * 60_000) })
const learner = (...notes: Array<Record<string, unknown>>) => {
  const seen: string[] = []
  return { seen, judge: (async (o: { input: string }) => (seen.push(o.input), { notes })) as never }
}
const peanuts = { kind: 'person', subject: 'Priya (wife)', text: 'Priya (wife) is allergic to peanuts', replaces: '' }

test('what Impulse learned from one mention is listed and deleted like anything else it remembers', opts, async () => {
  const saved = process.env.IMPULSE_LEARN
  process.env.IMPULSE_LEARN = '1'
  try {
    const sam = await person()
    const a = learner(peanuts, { kind: 'preference', subject: 'flights', text: 'Prefers aisle seats', replaces: '' }, { kind: 'fact', subject: 'home', text: 'Lives in Indiranagar, Bengaluru', replaces: '' })
    assert.equal(await learnFrom(sam.u, [wrote('my wife Priya is allergic to peanuts, I always take an aisle seat, we live in Indiranagar', 1)], a.judge), 3)
    const listed = (await call('GET', '/api/memories', sam.cookie)).data as { notes: Note[] }
    assert.deepEqual(groupNotes(listed.notes).map((g) => [g.title, g.notes.map((n) => noteView(n).title)]), [['Preferences', ['Flights']], ['People', ['Priya (wife)']], ['About you', ['Home']]])
    const priya = listed.notes.find((n) => n.kind === 'person')!
    assert.equal((await call('DELETE', `/api/memories/${priya.id}`, sam.cookie)).status, 200)
    assert.deepEqual((await memory.all(sam.u.id)).map((n) => n.subject).sort(), ['flights', 'home'])
  } finally {
    if (saved === undefined) delete process.env.IMPULSE_LEARN
    else process.env.IMPULSE_LEARN = saved
  }
})

test('a deleted note stays deleted unless they say it again: never learned back from what was said before', opts, async () => {
  const saved = process.env.IMPULSE_LEARN
  process.env.IMPULSE_LEARN = '1'
  try {
    const sam = await person()
    const said = wrote('my wife Priya is allergic to peanuts', 2)
    assert.equal(await learnFrom(sam.u, [said], learner(peanuts).judge), 1)
    // They delete it in Settings while the same wake, holding that message, is still being answered.
    const id = (await memory.all(sam.u.id)).find((n) => n.kind === 'person')!.id
    assert.equal((await call('DELETE', `/api/memories/${id}`, sam.cookie)).status, 200)
    const again = learner(peanuts)
    assert.equal(await learnFrom(sam.u, [said], again.judge), 0)
    assert.equal(again.seen.length, 0, 'words from before the deletion are not even read')
    assert.deepEqual(await memory.all(sam.u.id), [])
    // The assistant had repeated it before the deletion: that is not shown to the learner as context any more.
    await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', 'Noted, Priya is allergic to peanuts', now() - interval '90 seconds')`, [sam.u.id])
    const later = learner()
    await learnFrom(sam.u, [wrote('my wife also hates mushrooms', -1)], later.judge)
    assert.equal(later.seen.length, 1)
    assert.doesNotMatch(later.seen[0]!, /peanuts/)
    // Said again after the deletion, it is learned again.
    const restated = learner(peanuts)
    assert.equal(await learnFrom(sam.u, [wrote('my wife Priya is allergic to peanuts', -1)], restated.judge), 1)
    assert.deepEqual((await memory.all(sam.u.id)).map((n) => n.text), ['Priya (wife) is allergic to peanuts'])
  } finally {
    if (saved === undefined) delete process.env.IMPULSE_LEARN
    else process.env.IMPULSE_LEARN = saved
  }
})

test('forgotten in chat or in Settings, the same way: the agent is told not to save back what was said before', opts, async () => {
  const sam = await person()
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'text', 'my wife Priya is allergic to peanuts', now() - interval '5 minutes')`, [sam.u.id])
  const note = await memory.add(sam.u.id, 'person', 'Priya (wife) is allergic to peanuts', 'Priya (wife)')
  assert.doesNotMatch(await buildContext(sam.u, []), /## Notes they deleted/, 'nothing deleted, nothing said')
  assert.equal(await tool(sam.u, 'update_memory').run({ id: note, forget: true }), 'Done.')
  const ctx = await buildContext(sam.u, [])
  assert.match(ctx, /## Notes they deleted\nAt .+ they deleted notes from what you remember\. Do not remember again anything they said before then, even if it is in the conversation below\. Save it only if they say it again after that\./)
  assert.doesNotMatch(ctx.split('## Notes they deleted')[0]!, /allergic/, 'and the note itself is gone from what it knows')
  const kinds = await q<{ payload: { kind: string } }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'memory_forgotten'`, [sam.u.id])
  assert.deepEqual(kinds.map((k) => k.payload), [{ kind: 'person' }], 'only that a note was forgotten, never its words')
})
