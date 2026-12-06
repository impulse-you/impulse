// The orders ledger (src/orders/ledger.ts): an order a task placed with the person's yes is recorded once it
// shows, and only then; orders, returns and refunds are read from their mail; "my usual" is read back from it;
// a return window is offered as a reminder once; a refund that never came is raised once; and the rows go with
// the account. The task's tools run against a real page in Chromium and the real database; the model is scripted.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, type Browser, type Page } from 'playwright-core'
import { taskInput, taskTools } from '../src/agent/task.ts'
import { buildContext, describeEvent } from '../src/agent/context.ts'
import { allMainTools } from '../src/agent/turn.ts'
import type { BrowserSession } from '../src/agent/browser.ts'
import { events, identities, questions, tasks, users, type AgentEvent, type Task, type User } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { isoDay, localDate, readTotal, usuals } from '../src/orders/ledger.ts'
import { deleteAccount, deleteImportedData } from '../src/web/account.ts'
import { cleanupDeleted } from '../src/web/cleanup.ts'
import { exportOf } from './helpers/export.ts'
import '../src/routes.ts'

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p))
const dbOnly = { skip: !hasDb ? 'TEST_DATABASE_URL not set' : false }
const opts = { skip: !hasDb ? 'TEST_DATABASE_URL not set' : exe ? false : 'no local Chromium' }
const wa = new FakeChannel('whatsapp')
const PHONE = '+12025550191'
let browser: Browser | undefined
let page: Page

const CHECKOUT = `<html><head><title>Checkout</title></head><body>
  <p>2 × Cream wafers 52 g. Total ₹55</p>
  <button id="pay" onclick="document.body.innerHTML='<h1>Order A-1029 placed</h1><p>Return by the date shown</p>'">Place order</button>
</body></html>`

before(async () => {
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  if (!exe) return
  browser = await chromium.launch({ executablePath: exe, headless: true })
  page = await browser.newPage()
})
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  wa.sent.length = 0
  process.env.IMPULSE_LIMITS = '0'
  if (page) {
    await page.goto('about:blank')
    await page.setContent(CHECKOUT)
  }
})
afterEach(() => uninstall())
after(async () => {
  await browser?.close()
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function person(phone = PHONE) {
  const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `o${phone.slice(-4)}@mail.impulse.you` })
  await identities.upsert(u.id, 'whatsapp', phone)
  await q(`UPDATE users SET last_user_msg_at = now(), name = 'Sam Rao' WHERE id = $1`, [u.id])
  return (await users.byId(u.id))!
}
async function toolsFor(user: User, task: Task) {
  const state = { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false }
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  return { tools: Object.fromEntries((await taskTools(user, task, session, state)).map((t) => [t.name, t])), state }
}
const approvalId = (out: unknown) => String(out).match(/Approval(?: id)? ([0-9a-f-]{36})/)?.[1] ?? ''
const order = { item: '2 × Cream wafers 52 g', seller: 'QuickMart', total: '₹55 incl. delivery', payment: 'saved_at_merchant' }
const ledger = (userId: string) => q<Record<string, unknown>>(`SELECT item, variant, quantity, seller, total, amount, currency, reference, to_char(return_by, 'YYYY-MM-DD') AS return_by, status, source, approval_id, offered_at FROM orders WHERE user_id = $1 ORDER BY ordered_at`, [userId])
const inDays = (n: number) => localDate(new Date(Date.now() + n * 86400_000), 'Asia/Kolkata')
const dayOf = (ago: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }).format(new Date(Date.now() - ago * 86400_000))
const doneEvents = async (userId: string) => (await events.take(userId)).filter((e) => e.kind === 'task_done' || e.kind === 'task_failed')

/** A task that asked for a yes, got it, and pressed pay. */
async function paid(user: User) {
  const task = await tasks.create(user.id, 'Order wafers', 'in-1', 'whatsapp', 'Order 2 packs of cream wafers from QuickMart.')
  const { tools, state } = await toolsFor(user, task)
  const yes = approvalId(await tools.request_purchase_approval!.run(order))
  await questions.answer(yes, true)
  await tools.place_order!.run({ approval_id: yes, target: '#pay' })
  return { task, tools, state, yes }
}

test('a confirmed order is written to the ledger once, with what was approved and what the page shows', opts, async () => {
  const user = await person()
  const { task, tools, yes } = await paid(user)
  const by = inDays(10)
  const model = new ScriptedModel([], [{ supported: true, missing: '', placed: true, variant: '52 g', quantity: 2, reference: 'A-1029', return_by: by, cancel_by: '' }, { supported: true, missing: '' }]).install()
  assert.equal(await tools.finish!.run({ result: 'Ordered 2 cream wafers from QuickMart, order A-1029.', success: true }), 'Done.')
  const check = model.decisions[0]!
  assert.match(String(check.system), /the order or booking number, and the last day to return it or cancel it free/, 'the check is asked to read the order off the page')
  assert.ok((check.output_config as { format: { schema: { required: string[] } } }).format.schema.required.includes('return_by'))
  const rows = await ledger(user.id)
  assert.equal(rows.length, 1)
  assert.deepEqual({ ...rows[0], offered_at: !!rows[0]!.offered_at }, { item: '2 × Cream wafers 52 g', variant: '52 g', quantity: 2, seller: 'QuickMart', total: '₹55 incl. delivery', amount: 55, currency: 'INR', reference: 'A-1029', return_by: by, status: 'placed', source: 'task', approval_id: yes, offered_at: true })
  // The result is told with one offer of a reminder before the window closes.
  const [done] = await doneEvents(user.id)
  assert.deepEqual((done!.payload as { window?: unknown }).window, { kind: 'return', by })
  const told = describeEvent(done!, user.timeZone)
  assert.match(told, /This order can be returned until \d+ \w+\. When you tell them the result, offer once to remind them two days before \("Want a reminder before the return window closes on \d+ \w+\?"\)\. If they say yes, schedule a reminder/)
  // Finishing again (a retried job) records nothing more and offers nothing more.
  const again = await toolsFor(user, (await tasks.byId(task.id))!)
  assert.equal(await again.tools.finish!.run({ result: 'Ordered 2 cream wafers from QuickMart, order A-1029.', success: true }), 'Done.')
  assert.equal((await ledger(user.id)).length, 1)
  const [second] = await doneEvents(user.id)
  assert.equal((second!.payload as { window?: unknown }).window, undefined)
  model.done()
  assert.doesNotMatch(String(model.decisions[1]!.system), /last day to return it/, 'nothing left to record, so the check is not asked for it')
})

test('an order the page does not show placed writes nothing, even when the task finishes again', opts, async () => {
  const user = await person()
  const { tools } = await paid(user)
  const model = new ScriptedModel([], [
    { supported: false, missing: 'no confirmation on the page', placed: false, variant: '', quantity: 0, reference: '', return_by: '', cancel_by: '' },
    // The second finish is not checked again, so the page is read for the ledger alone.
    { placed: false, variant: '', quantity: 0, reference: '', return_by: '', cancel_by: '' },
  ]).install()
  assert.match(String(await tools.finish!.run({ result: 'Ordered the wafers.', success: true })), /^Not finished: the page does not show this yet/)
  assert.equal((await ledger(user.id)).length, 0, 'not while the page does not show it')
  assert.equal(await tools.finish!.run({ result: 'Ordered the wafers.', success: true }), 'Done.')
  model.done()
  assert.equal(model.decisions[1]!.system, 'You read the web page an assistant ended on after placing an order or a booking for someone. Say whether the page shows the order placed or the booking confirmed (placed), and read off the page what it shows of it: its size or pack, how many, the order or booking number, and the last day to return it or cancel it free. Leave out what the page does not show; never guess.')
  assert.equal((await ledger(user.id)).length, 0, 'the page still does not show it placed')
})

test('a task that failed writes nothing, and a ledger read that fails never holds the finish back', opts, async () => {
  const user = await person()
  const { tools } = await paid(user)
  const model = new ScriptedModel([], [{ supported: true, missing: '' }]).install()
  assert.equal(await tools.finish!.run({ result: 'The bank declined the card, nothing was ordered.', success: false }), 'Done.')
  model.done()
  assert.equal((await ledger(user.id)).length, 0, 'not for a task that failed')
  const [failed] = await doneEvents(user.id)
  assert.equal(failed!.kind, 'task_failed')
  // Another task finishes well, but reading its page for the ledger fails: it still finishes, with nothing written.
  await page.setContent(CHECKOUT)
  const second = await paid(user)
  // Resumed after the bank code, with no word of an order in its result: only the ledger's read runs, and fails.
  const resumed = await toolsFor(user, (await tasks.byId(second.task.id))!)
  new ScriptedModel([], []).install()
  assert.equal(await resumed.tools.finish!.run({ result: 'All set, the wafers are on their way.', success: true }), 'Done.')
  assert.equal((await ledger(user.id)).length, 0)
  assert.equal((await tasks.byId(second.task.id))!.status, 'done')
})

test('an order whose run stopped for the bank code is still recorded when the resumed run finishes', opts, async () => {
  const user = await person()
  const { task } = await paid(user)
  // The resumed run is a new one: it never pressed pay itself.
  const resumed = await toolsFor(user, (await tasks.byId(task.id))!)
  assert.equal(resumed.state.ordered, false)
  // Its result has no word of an order, so the confirmation check does not run: the page is read for the ledger.
  const model = new ScriptedModel([], [{ placed: true, variant: '', quantity: 0, reference: '', return_by: 'soon', cancel_by: inDays(1) }]).install()
  assert.equal(await resumed.tools.finish!.run({ result: 'All set, the bank code went through and the wafers are on their way.', success: true }), 'Done.')
  model.done()
  assert.match(String(model.decisions[0]!.messages[0]!.content), /^Result:\nAll set[\s\S]*Current page:\n[\s\S]*Order A-1029 placed/)
  const [row] = await ledger(user.id)
  assert.deepEqual([row!.item, row!.reference, row!.return_by, row!.offered_at], ['2 × Cream wafers 52 g', null, null, null], 'what the page did not show is left empty, never guessed')
  const [done] = await doneEvents(user.id)
  assert.equal((done!.payload as { window?: unknown }).window, undefined, 'a window closing tomorrow is too near to offer a reminder for')
})

test('a finished task that bought nothing writes nothing and is not asked about an order', opts, async () => {
  const user = await person()
  const task = await tasks.create(user.id, 'Find wafers', 'in-2', 'whatsapp', 'Find cream wafers on QuickMart.')
  const { tools } = await toolsFor(user, task)
  assert.equal(await tools.finish!.run({ result: 'QuickMart has cream wafers at ₹25 a pack.', success: true }), 'Done.')
  assert.equal((await ledger(user.id)).length, 0)
})

test('a booking with free cancellation is offered a reminder before it ends', dbOnly, () => {
  const e = { kind: 'task_done', createdAt: new Date(), payload: { taskId: 't', title: 'Book the stay', result: 'Booked.', window: { kind: 'cancel', by: '2026-12-20' } } } as unknown as AgentEvent
  assert.match(describeEvent(e, 'Asia/Kolkata'), /This order can be cancelled free until 20 Dec\. .*"Want a reminder before free cancellation ends on 20 Dec\?"/)
  const plain = { ...e, payload: { taskId: 't', title: 'Book the stay', result: 'Booked.' } } as unknown as AgentEvent
  assert.doesNotMatch(describeEvent(plain, 'Asia/Kolkata'), /reminder/)
})

test('totals and days are read as written, and never guessed', () => {
  assert.deepEqual(readTotal('₹1,240 incl. delivery'), { amount: 1240, currency: 'INR' })
  assert.deepEqual(readTotal('Rs. 99'), { amount: 99, currency: 'INR' })
  assert.deepEqual(readTotal('$86.40'), { amount: 86.4, currency: 'USD' })
  assert.deepEqual(readTotal('A$120'), { amount: 120, currency: 'AUD' })
  assert.deepEqual(readTotal('€15'), { amount: 15, currency: 'EUR' })
  assert.deepEqual(readTotal('£9.99'), { amount: 9.99, currency: 'GBP' })
  assert.deepEqual(readTotal('AED 45'), { amount: 45, currency: 'AED' })
  assert.deepEqual(readTotal('free'), { amount: null, currency: null })
  assert.deepEqual(readTotal(null), { amount: null, currency: null })
  assert.equal(isoDay('2026-12-12'), '2026-12-12')
  assert.equal(isoDay('2026-02-30'), null)
  assert.equal(isoDay('12 Dec'), null)
  assert.equal(isoDay(undefined), null)
  assert.equal(localDate(new Date('2026-12-05T20:00:00Z'), 'Asia/Kolkata'), '2026-12-06')
  assert.equal(localDate(new Date('2026-12-05T20:00:00Z'), 'Not/AZone'), '2026-12-05')
})

/** An order on record, bought `ago` days back. */
async function bought(userId: string, item: string, o: { variant?: string; seller?: string; total?: string; ago: number; status?: string; reference?: string; returnBy?: string; refundBy?: string }) {
  await q(`INSERT INTO orders (id, user_id, item, variant, seller, total, ordered_at, status, reference, return_by, refund, refund_by, source)
    VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, now() - $6 * interval '1 day', $7, $8, $9, $5, $10, 'mail')`,
  [userId, item, o.variant ?? null, o.seller ?? null, o.total ?? null, o.ago, o.status ?? 'placed', o.reference ?? null, o.returnBy ?? null, o.refundBy ?? null])
}

test('"my usual" is the most bought, the latest among equals, named by what was asked, never a cancelled or returned one', dbOnly, async () => {
  const user = await person()
  await bought(user.id, 'Amul butter', { variant: '500 g', seller: 'Blinkit', total: '₹285', ago: 40 })
  await bought(user.id, 'Amul butter', { variant: '1 kg', seller: 'Blinkit', total: '₹560', ago: 30 })
  await bought(user.id, 'Amul butter', { variant: '1 kg', seller: 'Blinkit', total: '₹560', ago: 12 })
  await bought(user.id, 'Amul butter', { variant: '100 g', seller: 'Zepto', ago: 2, status: 'cancelled' })
  await bought(user.id, 'Running shoes', { variant: 'UK 9', seller: 'Run Shop', total: '£89', ago: 5, reference: 'RS-1', returnBy: inDays(20) })
  await bought(user.id, 'Running shoes', { variant: 'UK 10', seller: 'Run Shop', ago: 6, status: 'returned' })
  await bought(user.id, 'Earbuds', { seller: 'GadgetHub', total: '€59', ago: 50, status: 'refund_promised', refundBy: '2026-11-15', reference: 'GH-55' })

  const tools = Object.fromEntries((await allMainTools(user, { origin: 'reply' } as never)).map((t) => [t.name, t]))
  const butter = String(await tools.past_orders!.run({ query: 'order my usual butter' }))
  assert.deepEqual(butter.split('\n'), [
    '- 1 kg Amul butter from Blinkit, ₹560, 2 times, last on ' + dayOf(12) + ' (12 days ago)',
    '- 500 g Amul butter from Blinkit, ₹285, once, last on ' + dayOf(40) + ' (40 days ago)',
  ], 'the 1 kg pack is their usual, and the cancelled one is not counted')
  assert.match(String(await tools.past_orders!.run({ query: 'shoes' })), /^- UK 9 Running shoes from Run Shop, £89, once, last on .* \(5 days ago\), order RS-1, returnable until \d+ \w+$/)
  assert.match(String(await tools.past_orders!.run({ query: 'saffron' })), /Nothing they bought matches "saffron"\. If they asked for their usual, ask which one they mean\./)
  assert.equal((await usuals(user.id)).length, 3, 'with no query, everything they kept')

  // The task that does the shopping is shown the same, and has the tool too.
  const task = await tasks.create(user.id, 'Order butter', 'in-3', 'whatsapp', 'Order their usual butter from Blinkit.')
  const input = await taskInput(user, task)
  assert.match(input, /What they bought before \(their usual first; past_orders finds the rest\):\n- 1 kg Amul butter from Blinkit, ₹560, 2 times/)
  assert.match(input, /- Refund owed back: €59 from GadgetHub for Earbuds \(order GH-55\), promised by 15 Nov/)
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: false }
  assert.ok((await taskTools(user, task, session, { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false })).some((t) => t.name === 'past_orders'))

  // And the agent the person talks to, whatever they wrote, sees the most bought first.
  const said = { kind: 'message', createdAt: new Date(), payload: { channel: 'whatsapp', providerId: 'w1', text: 'can you get my usual butter' } } as unknown as AgentEvent
  const ctx = await buildContext(user, [said])
  assert.match(ctx, /## Past orders \(their usual, most bought first; past_orders finds the rest\)\n- 1 kg Amul butter from Blinkit/)
  const other = await buildContext(user, [{ ...said, payload: { channel: 'whatsapp', providerId: 'w2', text: 'what is the weather' } } as unknown as AgentEvent])
  assert.match(other, /## Past orders[^\n]*\n- 1 kg Amul butter from Blinkit, ₹560, 2 times[\s\S]*- UK 9 Running shoes/, 'nothing named, so the most bought')
})

test('someone with no orders sees no Past orders section and is told so by the tool', dbOnly, async () => {
  const user = await person()
  const said = { kind: 'message', createdAt: new Date(), payload: { channel: 'whatsapp', providerId: 'w1', text: 'order my usual' } } as unknown as AgentEvent
  assert.doesNotMatch(await buildContext(user, [said]), /## Past orders/)
  const tools = Object.fromEntries((await allMainTools(user, { origin: 'reply' } as never)).map((t) => [t.name, t]))
  assert.equal(await tools.past_orders!.run({ query: '' }), 'No past orders on record yet.')
})

test('with nothing on record and their Google connected, past_orders says to search their mail before asking', dbOnly, async () => {
  const user = await person()
  const { saveTokens } = await import('../src/connect/oauth.ts')
  await saveTokens(user.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  const tools = Object.fromEntries((await allMainTools(user, { origin: 'reply' } as never)).map((t) => [t.name, t]))
  assert.equal(await tools.past_orders!.run({ query: '' }), 'No past orders on record yet. Before asking them, search their mail with gmail_search for past orders or bookings of what they want or from that seller. Ask them only if the mail has nothing.')
  await bought(user.id, 'Amul butter', { seller: 'Blinkit', ago: 3 })
  assert.equal(await tools.past_orders!.run({ query: 'saffron' }), 'Nothing they bought matches "saffron" in their orders on record. Before asking them, search their mail with gmail_search for past orders or bookings of it or from that seller. Ask them only if the mail has nothing.')
  assert.match(String(await tools.past_orders!.run({ query: 'butter' })), /^- Amul butter from Blinkit/, 'what is on record is answered as before')
})

test('the ledger is in their download, its mail rows go with imported data, and all of it goes with the account', dbOnly, async () => {
  const user = await person()
  await bought(user.id, 'Running shoes', { variant: 'UK 9', seller: 'Run Shop', total: '£89', ago: 5, reference: 'RS-1', returnBy: '2026-12-28' })
  await q(`INSERT INTO orders (id, user_id, item, seller, total, ordered_at, source) VALUES (gen_random_uuid()::text, $1, '2 × Cream wafers', 'QuickMart', '₹55', now(), 'task')`, [user.id])
  const d = (await exportOf(user.id)).table('lists/purchases-and-bookings.csv').rows.map((r) => [r.What, r.From, r['Price paid'], r['Where it stands'], r['Return or cancel by'], r['How Impulse knows it']])
  assert.deepEqual(d, [
    ['2 × Cream wafers', 'QuickMart', '₹55', 'Ordered', '', 'Impulse placed it for you'],
    ['Running shoes, UK 9', 'Run Shop, order RS-1', '£89', 'Ordered, refund of £89', 'Return by 2026-12-28', 'Read in your order emails'],
  ], 'newest first, one entry each')
  const none = await person('+12025550192')
  assert.deepEqual((await exportOf(none.id)).table('lists/purchases-and-bookings.csv').rows, [])

  // "Delete imported data" takes what was read from mail, and keeps what Impulse placed.
  await deleteImportedData(user.id)
  assert.deepEqual((await q<{ item: string }>(`SELECT item FROM orders WHERE user_id = $1`, [user.id])).map((r) => r.item), ['2 × Cream wafers'])

  // Deleting the account erases the rest, and the clean-up finds nothing of it left.
  await deleteAccount(user.id)
  assert.equal((await q(`SELECT 1 FROM orders WHERE user_id = $1`, [user.id])).length, 0)
  assert.equal((await cleanupDeleted(false)).found.rows['orders.user_id'], undefined)
  // An account deleted before this erased orders is found by the clean-up, and erased with --apply.
  await bought(user.id, 'Left behind', { ago: 1 })
  assert.equal((await cleanupDeleted(false)).found.rows['orders.user_id'], 1)
  await cleanupDeleted(true)
  assert.equal((await q(`SELECT 1 FROM orders WHERE user_id = $1`, [user.id])).length, 0)
})
