// "Help improve Impulse": what went wrong is kept as a short case only for people who leave it on, with everything
// personal removed first, and a case that still looks personal is not kept at all. Deleting an account erases its
// cases, though a case holds no user id.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, memory, tasks, users } from '../src/db/repo.ts'
import { gaveUp } from '../src/agent/turn.ts'
import { looksPersonal, redact } from '../src/improve/redact.ts'
import { keepCase, personKey, taskKind } from '../src/improve/cases.ts'
import { deleteAccount } from '../src/web/account.ts'
import { runTask, setBrowserFactory } from '../src/agent/task.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0

before(() => {
  process.env.IMPULSE_LIMITS = '0'
  process.env.IMPULSE_CASE_SALT = 'test-salt'
  setBrowserFactory(async () => { throw new Error('no browser is needed for this') })
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
afterEach(() => uninstall())
after(async () => {
  setBrowserFactory(undefined)
  delete process.env.IMPULSE_CASE_SALT
  if (hasDb) await closeDb()
})

async function person(optIn = true) {
  const u = await users.create(`+9198000062${String(++n).padStart(2, '0')}`, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `cases${n}@mail.impulse.you` })
  await users.update(u.id, { name: 'Sam Rao', email: 'sam.rao@example.com', trainingOptIn: optIn })
  return (await users.byId(u.id))!
}
const cases = () => q<{ person: string; kind: string; site: string | null; task_kind: string | null; summary: string; outcome: string }>(`SELECT person, kind, site, task_kind, summary, outcome FROM learning_cases ORDER BY created_at`)

test('the redactor removes each kind of personal data and keeps what the case is about', () => {
  const known = ['Sam Rao', 'Priya', 'HDFC Regalia', 'sam_r_1990']
  const cases: Array<[string, RegExp]> = [
    ['Email the receipt to sam.rao@example.com', /sam\.rao|@/],
    ['Call him on +91 98000 00841 when it lands', /98000|00841/],
    ['Pay with card 4111 1111 1111 1111', /4111/],
    ['Transfer to account 50100234567890', /50100234567890/],
    ['The site asked for code 482913', /482913/],
    ['Booking reference X7K29Q was not found', /X7K29Q/],
    ['Deliver to 12 Park Street, Kolkata 700016', /12 Park Street|700016/],
    ['Book a table for Priya and Sam Rao', /Priya|Sam|Rao/],
    ['Paid with the HDFC Regalia card', /Regalia/],
    ['Signed in as sam_r_1990 on the site', /sam_r_1990/],
    ['Opened https://www.blinkit.com/cart?phone=9800000841&otp=1234', /phone=|otp=|\?/],
    ['Mrs. Kapoor asked for the window seat', /Kapoor/],
    // Names nothing knows of, and words in a script the rules cannot read.
    ['Send flowers to Anjali Mehta on her birthday', /Anjali|Mehta/],
    ['The card said प्रिया ko janamdin mubarak', /प्रिया/],
  ]
  for (const [text, personal] of cases) {
    const out = redact(text, known)
    assert.doesNotMatch(out, personal, `${text} → ${out}`)
    assert.equal(looksPersonal(out, known), undefined, `nothing personal is left in ${out}`)
  }
  assert.equal(redact('Opened https://www.blinkit.com/cart?phone=9800000841', known), 'Opened blinkit.com')
  assert.equal(redact('The checkout on swiggy.com kept timing out for 2 items', known), 'The checkout on swiggy.com kept timing out for 2 items', 'what the case is about stays')
})

test('a case with personal data the redactor did not remove is refused, not kept', opts, async () => {
  const u = await person()
  assert.equal(await keepCase(u.id, { kind: 'gave_up', wrong: 'Sent flowers to Anjali Mehta', outcome: 'gave_up' }), 'kept', 'a name nothing knows of is removed')
  assert.doesNotMatch(JSON.stringify(await cases()), /Anjali|Mehta/)
  await q(`DELETE FROM learning_cases`)
  // A street with no number in front of it is not removed, and the check refuses it.
  assert.equal(await keepCase(u.id, { kind: 'task_failed', site: 'blinkit.com', taskKind: 'order', asked: 'Order milk to her flat on Park Road', wrong: 'The address was not accepted', outcome: 'failed' }), 'refused')
  assert.deepEqual(await cases(), [])
  assert.match(looksPersonal('her flat on Park Road', []) ?? '', /address/)
})

test('with "Help improve Impulse" off nothing is kept, and turning it off stops it at once', opts, async () => {
  const off = await person(false)
  assert.equal(await keepCase(off.id, { kind: 'task_failed', site: 'blinkit.com', taskKind: 'order', asked: 'Order milk', wrong: 'Out of stock', outcome: 'failed' }), 'off')
  const on = await person(true)
  assert.equal(await keepCase(on.id, { kind: 'task_failed', site: 'blinkit.com', taskKind: 'order', asked: 'Order milk', wrong: 'Out of stock', outcome: 'failed' }), 'kept')
  await users.update(on.id, { trainingOptIn: false })
  assert.equal(await keepCase(on.id, { kind: 'task_failed', site: 'blinkit.com', taskKind: 'order', asked: 'Order bread', wrong: 'Out of stock', outcome: 'failed' }), 'off')
  const kept = await cases()
  assert.equal(kept.length, 1)
  assert.equal(kept[0]!.person, personKey(on.id), 'a salted hash')
  assert.notEqual(kept[0]!.person, on.id)
  assert.ok(!JSON.stringify(kept).includes(on.id), 'no user id anywhere in the case')
})

test('a failed task of someone who helps keeps one de-identified case, and of someone who does not, none', opts, async () => {
  const u = await person(true)
  await memory.add(u.id, 'person', 'Allergic to peanuts', 'Priya (wife)')
  const t = await tasks.create(u.id, 'Order groceries for Priya', null, 'whatsapp', 'Order milk and bread for Priya to 12 Park Street.', false)
  new ScriptedModel([
    { calls: [{ name: 'note', input: { text: 'Signed in as sam.rao@example.com, cart filled' } }] },
    { calls: [{ name: 'finish', input: { result: 'The store said slot 4821 was full for Priya, so nothing was ordered.', success: false } }] },
  ]).install()
  await runTask({ id: 'j1', kind: 'task_run', userId: u.id, payload: { taskId: t.id }, attempts: 1 })
  const [c, ...rest] = await cases()
  assert.equal(rest.length, 0)
  assert.equal(c!.kind, 'task_failed')
  assert.equal(c!.task_kind, 'order')
  assert.equal(c!.outcome, 'failed')
  assert.match(c!.summary, /Asked: order task/, 'what kind of task, never its title')
  assert.match(c!.summary, /nothing was ordered/)
  assert.doesNotMatch(c!.summary, /Priya|sam\.rao|4821|Park Street/)

  const off = await person(false)
  const t2 = await tasks.create(off.id, 'Order groceries', null, 'whatsapp', 'Order milk.', false)
  new ScriptedModel([{ calls: [{ name: 'finish', input: { result: 'Out of stock.', success: false } }] }]).install()
  await runTask({ id: 'j2', kind: 'task_run', userId: off.id, payload: { taskId: t2.id }, attempts: 1 })
  assert.equal((await cases()).length, 1, 'nothing from the person who turned it off')
  assert.deepEqual(await q(`SELECT task_id FROM task_outcomes WHERE task_id = $1`, [t2.id]), [], 'and no record of how their task went')
  assert.deepEqual((await q<{ failed: boolean }>(`SELECT failed FROM task_outcomes WHERE task_id = $1`, [t.id])).map((r) => r.failed), [true])
})

test('deleting an account erases its cases, and leaves other people\'s', opts, async () => {
  const a = await person()
  const b = await person()
  for (const u of [a, b]) assert.equal(await keepCase(u.id, { kind: 'gave_up', wrong: 'The reply failed on every try', outcome: 'gave_up' }), 'kept')
  await deleteAccount(a.id)
  assert.deepEqual((await cases()).map((c) => c.person), [personKey(b.id)])
})

test('a task\'s kind is read from what it is for', () => {
  assert.equal(taskKind('Order milk from Blinkit'), 'order')
  assert.equal(taskKind('Book a table for Friday'), 'booking')
  assert.equal(taskKind('Cancel my Netflix'), 'cancel')
  assert.equal(taskKind('Find the cheapest flight to Goa'), 'booking')
  assert.equal(taskKind('Compare prices of air purifiers'), 'find')
  assert.equal(taskKind('Make a spreadsheet of my expenses'), 'other')
})

test('a reply given up on keeps what failed, never what they wrote', opts, async () => {
  const u = await person(true)
  await events.add(u.id, 'message', { text: 'my card ending 4242 was declined, help', channel: 'whatsapp' })
  await gaveUp(u.id, new Date(), { error: new Error('the model timed out') })
  const [c, ...rest] = await cases()
  assert.equal(rest.length, 0)
  assert.equal(c!.kind, 'gave_up')
  assert.match(c!.summary, /the model timed out/)
  assert.doesNotMatch(c!.summary, /card|declined/)
})

// Google's Limited Use rules: what Impulse reads from Gmail, Calendar, Drive or Contacts may personalise this
// person's own Impulse and nothing else. Everyone's context holds what was read from their account (observations,
// people, routines), so any words a turn or a task wrote may carry it. For someone whose Impulse holds Google data,
// a case keeps only what Impulse's own code wrote: its kind, the site, the kind of task and a fixed sentence.
test('a case of someone whose Impulse holds Google data keeps no words the turn or the task wrote', opts, async () => {
  const { saveTokens } = await import('../src/connect/oauth.ts')
  const read = await person()
  await memory.add(read.id, 'observation', 'Flight to Goa on 12 Dec at 07:40, booked on the airline site', 'history')
  const linked = await person()
  await saveTokens(linked.id, 'google', { access_token: 'x' }, 'me@gmail.com')
  const sourced = await person()
  await q(`INSERT INTO memory_notes (id, user_id, kind, subject, text, source) VALUES (gen_random_uuid()::text, $1, 'person', 'Anjali', 'Writes to Anjali most weeks', 'google:sent:me@gmail.com')`, [sourced.id])
  const free = await person()
  for (const u of [read, linked, sourced, free]) {
    await q(`DELETE FROM learning_cases`)
    const failed = await keepCase(u.id, { kind: 'task_failed', site: 'airline.example', taskKind: 'booking', asked: 'booking task on airline.example', did: 'Opened the goa flight from the mail and chose the window seat', wrong: 'the flight in the itinerary mail was sold out', outcome: 'failed' })
    const gave = await keepCase(u.id, { kind: 'gave_up', wrong: 'A reply failed on every try and was given up on (Error: the goa itinerary was too long).', outcome: 'gave_up' })
    const corrected = await keepCase(u.id, { kind: 'correction', wrong: 'The person asked about the goa flight from their mail and the assistant gave the wrong time.', outcome: 'corrected' })
    const kept = await cases()
    if (u === free) {
      assert.deepEqual([failed, gave, corrected], ['kept', 'kept', 'kept'], 'someone with no Google data keeps the cases as before')
      assert.match(kept.map((c) => c.summary).join('\n'), /goa/)
      continue
    }
    assert.deepEqual([failed, gave, corrected], ['kept', 'kept', 'withheld'], 'a correction is all words the model wrote, so it is not kept')
    assert.deepEqual(kept.map((c) => [c.kind, c.site, c.task_kind, c.outcome]), [['task_failed', 'airline.example', 'booking', 'failed'], ['gave_up', null, null, 'gave_up']])
    assert.deepEqual(kept.map((c) => c.summary), ['Asked: booking task on airline.example\nWent wrong: The task did not finish.', 'Went wrong: A reply failed on every try and was given up on.'])
  }
})
