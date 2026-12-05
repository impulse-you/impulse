// When price is the point, more than one site is checked, and every result says where its prices came from. (Seen
// with Instinct: a person bought a worse train after it searched one operator and said nothing of it, and another
// found better hotel rates on sites it never looked at. Impulse used "one good source" for everything.)
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { events, tasks, users } from '../src/db/repo.ts'
import { runTask, setBrowserFactory } from '../src/agent/task.ts'
import { MAIN_SYSTEM, TASK_SYSTEM } from '../src/agent/prompts.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0

before(() => {
  process.env.IMPULSE_LIMITS = '0'
  setBrowserFactory(async () => { throw new Error('no browser is needed for this') })
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
afterEach(() => uninstall())
after(async () => {
  setBrowserFactory(undefined)
  if (hasDb) await closeDb()
})

/** The line of a prompt that starts with `start`. */
const line = (prompt: string, start: string) => prompt.split('\n').find((l) => l.startsWith(start)) ?? ''

test('a task checks up to three sites when price is the point, and one when the person named it', () => {
  assert.doesNotMatch(TASK_SYSTEM, /Use one good source/, 'one source for everything is gone')
  const where = line(TASK_SYSTEM, '- Where to look')
  assert.match(where, /When the person named a site, use only that one/)
  assert.match(where, /a reorder of their usual/i)
  assert.match(where, /check up to three sites/)
  assert.match(where, /their usual one first/)
  assert.match(where, /in the country it is bought in/)
  assert.match(where, /comparison site such as Google Flights counts as one/)
  assert.match(where, /like for like/)
  assert.match(where, /note with each site's price/)
  assert.match(where, /say it was not checked/)
})

test('every task result names the sites checked, and says which is cheapest when there were several', () => {
  const done = line(TASK_SYSTEM, '- When done, call finish')
  assert.match(done, /list in checked every site you looked at/)
  assert.match(done, /which is cheapest/)
})

test('the hotel guide keeps one site and adds a second only on request', () => {
  const guide = line(TASK_SYSTEM, '- Hotel guides')
  assert.match(guide, /use one site/)
  assert.match(guide, /second site only when they ask for one/)
})

test('the assistant marks a site as named or as its own pick, and says what was checked', () => {
  const price = line(MAIN_SYSTEM, '- When price is the point')
  assert.match(price, /their usual site from what you remember, marked as their usual/)
  assert.match(price, /When they name a site, say so and that only that site is used/)
  assert.match(price, /three sites at most/)
  assert.match(price, /say what was checked and where the best price was/)
  assert.match(MAIN_SYSTEM, /The guide uses one site\. When they ask for another/)
})

async function priceTask(): Promise<string> {
  const u = await users.create(`+9198000072${String(++n).padStart(2, '0')}`, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `price${n}@mail.impulse.you` })
  const t = await tasks.create(u.id, 'Cheapest flight to Goa', null, 'whatsapp', 'Find the cheapest flight from Delhi to Goa on Friday. Their usual site is MakeMyTrip.', false)
  return t.id
}

async function finishWith(input: Record<string, unknown>) {
  const id = await priceTask()
  const m = new ScriptedModel([{ calls: [{ name: 'finish', input }] }]).install()
  const t = (await tasks.byId(id))!
  await runTask({ id: 'j1', kind: 'task_run', userId: t.userId, payload: { taskId: id }, attempts: 1 })
  const done = (await events.pending(t.userId)).find((e) => e.kind === 'task_done')
  return { m, task: (await tasks.byId(id))!, said: String((done?.payload as { result?: string } | undefined)?.result) }
}

test('the sites a task checked reach the assistant with its result', opts, async () => {
  const { m, task, said } = await finishWith({ result: 'Cleartrip is cheapest at ₹4,820 on IndiGo 6E 2135, ₹310 less than MakeMyTrip.', success: true, checked: ['MakeMyTrip', 'Cleartrip', "IndiGo's own site"] })
  const finish = m.requests[0]!.tools!.find((x) => x.name === 'finish') as { input_schema?: { properties?: Record<string, unknown> } }
  assert.ok(finish.input_schema?.properties?.checked, 'finish asks for the sites checked')
  assert.match(task.result ?? '', /Cleartrip is cheapest at ₹4,820/)
  assert.match(task.result ?? '', /Checked MakeMyTrip, Cleartrip and IndiGo's own site\.$/)
  assert.equal(said, task.result, 'the assistant is told the same')
})

test('one site checked is named too', opts, async () => {
  const { task } = await finishWith({ result: 'IndiGo 6E 2135 at ₹4,820.', success: true, checked: [' MakeMyTrip ', 'makemytrip', ''] })
  assert.match(task.result ?? '', /Checked MakeMyTrip\.$/, 'trimmed, blanks and repeats dropped')
})

test('a result with no sites given is left as it was', opts, async () => {
  const { task } = await finishWith({ result: 'Wrote the note.', success: true })
  assert.equal(task.result, 'Wrote the note.')
})
