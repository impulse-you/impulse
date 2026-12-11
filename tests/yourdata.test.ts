// What Impulse keeps about a person, theirs to see and remove by asking it in chat: their reminders and routines,
// and what it remembers (Settings has no page for either, as Instinct has none), and today's usage. Every tool
// answers for the person's own things only.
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
import { usageNote, usageRule } from '../web/src/lib/usage.ts'
import { usage, usageLine } from '../src/agent/usage.ts'
import { learnFrom } from '../src/memory/learn.ts'
import type { AgentEvent } from '../src/db/repo.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'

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
/** What they remember is forgotten by asking in chat: the agent's update_memory with forget. */
const forget = (u: User, id: string) => tool(u, 'update_memory').run({ id, forget: true })

async function someSchedules(u: User) {
  const daily = await schedules.add({ userId: u.id, kind: 'cron', title: 'Market recap', cron: '15 19 * * 1-5', nextRunAt: new Date('2026-12-07T13:45:00Z'), instructions: 'Send a market recap' })
  const once = await schedules.add({ userId: u.id, kind: 'reminder', title: 'Call mum', cron: null, nextRunAt: new Date('2026-12-06T12:30:00Z'), instructions: 'Remind them to call mum' })
  const [place] = await q<{ id: string }>(`INSERT INTO schedules (id, user_id, kind, title, payload) VALUES (gen_random_uuid(), $1, 'place', 'Office', $2) RETURNING id`, [u.id, JSON.stringify({ lat: 12.97, lon: 77.59, radius: 150, on: 'arrive', instructions: 'Remind them to call Raj', inside: false })])
  return { daily, once, place: place!.id }
}

test('reminders and routines are listed by asking, in words, and only their owner\'s; the page and its endpoints are gone', opts, async () => {
  const sam = await person()
  const other = await person('Kim Lee')
  const { daily } = await someSchedules(sam.u)
  const listed = String(await tool(sam.u, 'list_schedules').run({}))
  for (const line of ['Reminder "Call mum". Once, Sun 6 Dec at 18:00.', 'Routine "Market recap". Every weekday at 19:15. Next Mon 7 Dec at 19:15.', 'Place "Office". Each time you arrive, from the locations you share.']) assert.ok(listed.includes(line), line)
  assert.equal(await tool(other.u, 'list_schedules').run({}), 'Nothing scheduled.', 'another person sees none of them')
  // There is no Reminders and routines page any more, as Instinct has none: its list and delete answer not found.
  assert.equal((await call('GET', '/api/schedules', sam.cookie)).status, 404)
  assert.equal((await call('DELETE', `/api/schedules/${daily}`, sam.cookie)).status, 404)
  assert.equal((await schedules.all(sam.u.id)).length, 3, 'nothing was stopped')
})

test('a reminder is cancelled by asking, once, and only by its owner', opts, async () => {
  const sam = await person()
  const other = await person('Kim Lee')
  const { daily } = await someSchedules(sam.u)
  assert.match(String(await tool(other.u, 'cancel_schedule').run({ id: daily })), /No running schedule/, "another person's Impulse cannot stop it")
  assert.equal((await schedules.all(sam.u.id)).length, 3, 'still there for its owner')
  assert.equal(await tool(sam.u, 'cancel_schedule').run({ id: daily }), 'Stopped.')
  assert.match(String(await tool(sam.u, 'cancel_schedule').run({ id: daily })), /No running schedule/, 'already stopped')
  assert.deepEqual((await schedules.all(sam.u.id)).map((s) => s.title).sort(), ['Call mum', 'Office'])
})

test('a cancelled schedule never fires: not when due, not at a place, not if it had just gone off', opts, async () => {
  const sam = await person()
  const { daily, once, place } = await someSchedules(sam.u)
  // Both are due; one is deleted first.
  await q(`UPDATE schedules SET next_run_at = now() - interval '1 minute' WHERE id IN ($1, $2)`, [daily, once])
  assert.equal(await tool(sam.u, 'cancel_schedule').run({ id: once }), 'Stopped.')
  await fireSchedules(new Date())
  const fired = (await events.pending(sam.u.id)).filter((e) => e.kind === 'timer').map((e) => e.payload.scheduleId)
  assert.deepEqual(fired, [daily], 'only the one still there went off')
  // The routine went off a moment ago and the agent has not got to it yet: cancelling it now drops that too.
  assert.equal(await tool(sam.u, 'cancel_schedule').run({ id: daily }), 'Stopped.')
  assert.deepEqual((await events.pending(sam.u.id)).filter((e) => e.kind === 'timer'), [], 'nothing left to say about it')
  // A place: arriving there no longer does anything.
  assert.equal(await tool(sam.u, 'cancel_schedule').run({ id: place }), 'Stopped.')
  await onLocation(sam.u.id, { lat: 12.97, lon: 77.59 })
  assert.deepEqual((await events.pending(sam.u.id)).filter((e) => e.kind === 'timer'), [])
  // The agent's cancel says when there was nothing to stop.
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

test('the What Impulse knows page is gone: its list and its delete answer not found, and nothing is deleted', opts, async () => {
  const sam = await person()
  const { rule } = await someNotes(sam.u)
  assert.equal((await call('GET', '/api/memories', sam.cookie)).status, 404)
  assert.equal((await call('DELETE', `/api/memories/${rule}`, sam.cookie)).status, 404)
  assert.deepEqual((await memory.rules(sam.u.id)).map((r) => r.text), ['Never book Ryanair'])
})

test('a note is forgotten by asking, once, and only by its owner', opts, async () => {
  const sam = await person()
  const other = await person('Kim Lee')
  const { rule } = await someNotes(sam.u)
  assert.match(String(await forget(other.u, rule)), /No note/, "another person's Impulse cannot forget it")
  assert.deepEqual((await memory.rules(sam.u.id)).map((r) => r.text), ['Never book Ryanair'], 'still there for its owner')
  assert.equal(await forget(sam.u, rule), 'Done.')
  assert.match(String(await forget(sam.u, rule)), /No note/, 'already gone')
  assert.deepEqual(await memory.rules(sam.u.id), [])
})

test('a deleted note or house rule no longer reaches the agent', opts, async () => {
  const sam = await person()
  const { rule, seat, wife } = await someNotes(sam.u)
  const before = await buildContext(sam.u, [])
  assert.match(before, /## House rules \(always follow\)\n- Never book Ryanair/)
  assert.match(before, /Prefers aisle seats/)
  assert.match(before, /Allergic to peanuts/)
  for (const id of [rule, seat]) assert.equal(await forget(sam.u, id), 'Done.')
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
  assert.equal(await forget(sam.u, habit), 'Done.')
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

// The download of all of it is the data export: tests/export.test.ts.

test("today's usage reaches the agent as a share of the allowance, with when it resets and what happens past it", opts, async () => {
  const saved = { allowance: process.env.IMPULSE_DAILY_ALLOWANCE_USD, stop: process.env.IMPULSE_DAILY_STOP_USD, slow: process.env.IMPULSE_SLOW_REPLY_SECONDS, admins: process.env.IMPULSE_ADMIN_PHONES }
  process.env.IMPULSE_DAILY_ALLOWANCE_USD = '3'
  process.env.IMPULSE_DAILY_STOP_USD = '5'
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
    assert.match(ctx, /Today's usage: 40% of their daily allowance used\. It resets at midnight their time \(in 6 h 30 min\)\. Past 60% each reply waits about 2 minutes before it starts, though answers to approvals, their own reminders and results of work already under way still go at once\. At 100% what they write is not answered until the reset \(it is kept and answered then\), though reminders, check-ins and results of work under way still reach them\./)
    assert.doesNotMatch(ctx, /being slowed/, 'not past it yet')
    assert.doesNotMatch(ctx.split('\n').find((l) => l.startsWith("Today's usage"))!, /\$|USD|dollar|\d\.\d/i, 'a share, never money')
    // Past the slowing point: the agent knows its replies are being slowed.
    await spent(2.99, '2026-12-05T11:30:00Z')
    const over = await usage(sam.u, now)
    assert.deepEqual([over.percent, over.slowPercent, over.over, over.stopped, over.slowSeconds], [99, 60, true, false, 120], 'a cent short of the stop is not shown as all used')
    assert.match(usageLine(over, sam.u.timeZone, now), /99% of their daily allowance used\..* They are past 60% now, so your replies are being slowed\./)
    // Past the stop: all used, and nothing more is answered today.
    await spent(0.02, '2026-12-05T11:45:00Z')
    const stopped = await usage(sam.u, now)
    assert.deepEqual([stopped.percent, stopped.over, stopped.stopped], [100, true, true])
    assert.doesNotMatch(usageLine(stopped, sam.u.timeZone, now), /being slowed/)
    assert.match(usageLine(stopped, sam.u.timeZone, now), /They are at 100% now\. This wake is only for what you are sending them yourself, so do not answer anything they have written since/)
    assert.match(usageLine(over, sam.u.timeZone, now, { used: 3.4, allowance: 10 }), /Calls: 3 of 10 minutes used today/)
    // The people who run Impulse have no allowance.
    process.env.IMPULSE_ADMIN_PHONES = sam.u.phone
    const runs = await usage(sam.u, now)
    assert.deepEqual([runs.over, runs.stopped, runs.percent], [false, false, 0])
    assert.equal(usageLine(runs, sam.u.timeZone, now), "Today's usage: no daily allowance (they help run Impulse), so their replies are never slowed or stopped.")
    delete process.env.IMPULSE_ADMIN_PHONES
    // Settings is told the wait too, to say it as it is.
    const api = (await call('GET', '/api/usage', sam.cookie)).data
    assert.equal(api.slowSeconds, 120)
    assert.deepEqual([api.slowPercent, api.stopped], [60, false], 'and where replies slow and whether they have stopped (not today: that spend was on the 5th)')
  } finally {
    for (const [k, v] of [['IMPULSE_DAILY_ALLOWANCE_USD', saved.allowance], ['IMPULSE_DAILY_STOP_USD', saved.stop], ['IMPULSE_SLOW_REPLY_SECONDS', saved.slow], ['IMPULSE_ADMIN_PHONES', saved.admins]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
})

test("Settings says what happens as today's allowance is used: slower replies, then none until midnight", () => {
  assert.equal(usageNote({ over: false, slowSeconds: 120 }), undefined)
  assert.equal(usageNote({ over: true, slowSeconds: 120 }), "You've used today's fast replies, so each reply waits about 2 minutes before it starts, until midnight. Approvals, your reminders and work already under way still go straight through.")
  assert.equal(usageNote({ over: true, stopped: true, slowSeconds: 120 }), "You've used all of today's allowance, so new messages are not answered until midnight. What you send before then is kept and answered then. Reminders, check-ins and updates on work under way still reach you.")
  assert.equal(usageRule({ slowPercent: 50 }), 'Your allowance resets at midnight where you are. Replies slow down once half of it is used. When it is all used, new messages wait until midnight.')
  assert.equal(usageRule({ slowPercent: 60 }), 'Your allowance resets at midnight where you are. Replies slow down once 60% of it is used. When it is all used, new messages wait until midnight.')
  assert.equal(usageRule({ slowPercent: 100 }), 'Your allowance resets at midnight where you are. When it is all used, new messages wait until midnight.')
  assert.equal(usageRule(), 'Your allowance resets at midnight where you are. Replies slow down as it runs low. When it is all used, new messages wait until midnight.')
  for (const words of [usageRule(), usageRule({ slowPercent: 50 }), usageNote({ over: true, stopped: true })!]) assert.doesNotMatch(words, /[:;—]|[Pp]aused/, 'no colons, semicolons or em dashes, and never "paused"')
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

test('what Impulse learned from one mention is forgotten like anything else it remembers', opts, async () => {
  const saved = process.env.IMPULSE_LEARN
  process.env.IMPULSE_LEARN = '1'
  try {
    const sam = await person()
    const a = learner(peanuts, { kind: 'preference', subject: 'flights', text: 'Prefers aisle seats', replaces: '' }, { kind: 'fact', subject: 'home', text: 'Lives in Indiranagar, Bengaluru', replaces: '' })
    assert.equal(await learnFrom(sam.u, [wrote('my wife Priya is allergic to peanuts, I always take an aisle seat, we live in Indiranagar', 1)], a.judge), 3)
    const priya = (await memory.all(sam.u.id)).find((n) => n.kind === 'person')!
    assert.equal(await forget(sam.u, priya.id), 'Done.')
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
    // They ask for it to be forgotten while the same wake, holding that message, is still being answered.
    const id = (await memory.all(sam.u.id)).find((n) => n.kind === 'person')!.id
    assert.equal(await forget(sam.u, id), 'Done.')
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

test('forgotten in chat: the agent is told not to save back what was said before', opts, async () => {
  const sam = await person()
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'text', 'my wife Priya is allergic to peanuts', now() - interval '5 minutes')`, [sam.u.id])
  const note = await memory.add(sam.u.id, 'person', 'Priya (wife) is allergic to peanuts', 'Priya (wife)')
  assert.doesNotMatch(await buildContext(sam.u, []), /## Notes they deleted/, 'nothing deleted, nothing said')
  assert.equal(await tool(sam.u, 'update_memory').run({ id: note, forget: true }), 'Done.')
  const ctx = await buildContext(sam.u, [])
  assert.match(ctx, /## Notes they deleted\nAt .+ they deleted notes from what you remember\. Do not remember again anything they said before then, even if it is in their last few days above or the conversation below\. Save it only if they say it again after that\./)
  assert.doesNotMatch(ctx.split('## Notes they deleted')[0]!, /allergic/, 'and the note itself is gone from what it knows')
  const kinds = await q<{ payload: { kind: string } }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'memory_forgotten'`, [sam.u.id])
  assert.deepEqual(kinds.map((k) => k.payload), [{ kind: 'person' }], 'only that a note was forgotten, never its words')
})

test('a style note is forgotten like any other, and the profile goes with it, to be written again', opts, async () => {
  const sam = await person()
  await memory.add(sam.u.id, 'profile', 'Sam runs a bakery in Pune, in their words.')
  const style = await memory.add(sam.u.id, 'style', 'Checks the total before any payment', 'payments', 'inferred')
  assert.equal(await forget(sam.u, style), 'Done.')
  assert.deepEqual(await memory.all(sam.u.id), [], 'the profile, written partly from it, goes too')
  assert.ok((await users.byId(sam.u.id))!.profileDueAt)
  const kept = await q<{ payload: { kind: string } }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'memory_forgotten'`, [sam.u.id])
  assert.deepEqual(kept.map((k) => k.payload.kind), ['style'], 'forgotten through the same path, which keeps no words')
})

