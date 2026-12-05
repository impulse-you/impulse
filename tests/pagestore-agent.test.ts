// Impulse and what people entered on its pages: it makes a page people fill in when that is what helps, it reads
// back what was entered, in a reply and in a task, and it locks a page when its owner asks.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { tasks, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { mainTools } from '../src/agent/tools.ts'
import { runTask, setBrowserFactory } from '../src/agent/task.ts'
import { PAGE_GUIDE, pages } from '../src/pages/pages.ts'
import { readPatch, saveData } from '../src/pages/store.ts'
import { ScriptedModel, resultText, uninstall } from './helpers/model.ts'

const opts = { skip: hasDb && config.r2.accessKeyId ? false : 'needs the test database and R2' }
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

const person = () => users.create(`+1555000${String(3100 + ++n)}`, { status: 'active', agentEmail: `pagesag${n}@mail.impulse.you` })
const enter = async (id: string, patch: object) => {
  const change = readPatch(JSON.stringify(patch))
  assert.ok(!('error' in change))
  await saveData(id, change)
}

test('the page guide says when to make a page people fill in, and how to keep what they enter safe', () => {
  assert.match(PAGE_GUIDE, /checklist/)
  assert.match(PAGE_GUIDE, /splitter|who owes/)
  assert.match(PAGE_GUIDE, /poll/)
  assert.match(PAGE_GUIDE, /sign-up sheet/)
  assert.match(PAGE_GUIDE, /impulse\.watch/)
  assert.match(PAGE_GUIDE, /impulse\.save/)
  assert.match(PAGE_GUIDE, /own key/, 'one key per thing people change, so two of them never undo each other')
  assert.match(PAGE_GUIDE, /textContent/, 'what strangers wrote is never drawn as markup')
  assert.match(PAGE_GUIDE, /read_page_data/)
  assert.match(PAGE_GUIDE, /no <form>/, 'a boxed page cannot submit a form in Chrome')
})

test('in a reply, Impulse reads what was entered on a page of theirs and locks it when asked', opts, async () => {
  const u = await person()
  const p = await pages.create(u.id, 'Trip costs', '<script>impulse.watch(function(){})</script>', { isPublic: true })
  await enter(p.id, { 'e-1': { what: 'Boat', amount: 120, paid: 'Ana', for: ['Ana', 'Sam'] } })
  const tools = mainTools(u, { ended: false, sent: 0, origin: 'reply' })
  const read = tools.find((t) => t.name === 'read_page_data')!
  assert.ok(read, 'the main agent has it')
  assert.match(String(await read.run({ id: p.id })), /"paid": "Ana"/)
  const edit = tools.find((t) => t.name === 'edit_page')!
  assert.match(JSON.stringify(edit.input_schema), /locked/)
  await edit.run({ id: p.id, locked: true })
  assert.equal((await pages.byId(p.id))!.dataLocked, true)
  await edit.run({ id: p.id, locked: false })
  assert.equal((await pages.byId(p.id))!.dataLocked, false)
  // The list of pages says which ones people have filled in.
  assert.match(String(await tools.find((t) => t.name === 'list_pages')!.run({})), new RegExp(`${p.id}: Trip costs \\(public, filled in\\)`))
})

test('a task reads what was entered on a page of its person\'s', opts, async () => {
  const u = await person()
  const p = await pages.create(u.id, 'Shopping list', '<script>impulse.watch(function(){})</script>', { isPublic: true })
  await enter(p.id, { eggs: true, milk: false })
  const t = await tasks.create(u.id, 'Order what is left on the list', null, 'whatsapp', 'Order what is not ticked on my shopping list.', false)
  const m = new ScriptedModel([
    { calls: [{ name: 'read_page_data', input: { id: p.id } }] },
    { calls: [{ name: 'finish', input: { result: 'Milk is left.', success: true } }] },
  ]).install()
  await runTask({ id: 'j1', kind: 'task_run', userId: u.id, payload: { taskId: t.id }, attempts: 1 })
  assert.ok(m.requests[0]!.tools!.some((x) => x.name === 'read_page_data'), 'the task has it')
  assert.match(resultText(m.results(1)[0]), /"milk": false/)
})
