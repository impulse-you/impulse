// The rule that matters most: nothing is bought without the person's yes.
// The task worker's purchase tools run against a real page in Chromium and
// the real database, so what is checked is whether the pay button was
// actually pressed, not what a tool said.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, type Browser, type Page } from 'playwright-core'
import { taskTools } from '../src/agent/task.ts'
import { MAIN_SYSTEM, TASK_SYSTEM } from '../src/agent/prompts.ts'
import { ON_ITS_OWN } from '../src/agent/policy.ts'
import type { BrowserSession } from '../src/agent/browser.ts'
import { identities, questions, tasks, users, type Task, type User } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { vault } from '../src/vault/vault.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import '../src/routes.ts'

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p))
const opts = { skip: !hasDb ? 'TEST_DATABASE_URL not set' : exe ? false : 'no local Chromium' }
const wa = new FakeChannel('whatsapp')
const PHONE = '+12025550183'
let browser: Browser
let page: Page

const CHECKOUT = `<html><head><title>Checkout</title></head><body>
  <p>2 × Cream wafers. Total ₹55</p>
  <button id="pay" onclick="window.n=(window.n||0)+1; document.title='ORDERED '+window.n">Place order</button>
</body></html>`

before(async () => {
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  if (!exe) return
  browser = await chromium.launch({ executablePath: exe, headless: true })
  page = await browser.newPage()
})
beforeEach(async () => {
  if (!hasDb || !exe) return
  await wipe()
  wa.sent.length = 0
  process.env.IMPULSE_LIMITS = '0'
  // A fresh document each time, so one test's presses are not counted in the next.
  await page.goto('about:blank')
  await page.setContent(CHECKOUT)
})
after(async () => {
  await browser?.close()
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function setup(o: { instructions?: string; autopayLimit?: number } = {}) {
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'buy1@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  await q(`UPDATE users SET last_user_msg_at = now(), name = 'Sam Rao', autopay_limit = $2 WHERE id = $1`, [u.id, o.autopayLimit ?? 0])
  const user = (await users.byId(u.id))!
  const task = await tasks.create(user.id, 'Order wafers', 'in-1', 'whatsapp', o.instructions ?? 'Order 2 packs of cream wafers from QuickMart.')
  return { user, task, ...(await toolsFor(user, task)) }
}
async function setup2s() {
  const u = await users.create('+12025550185', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'buy3@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', '+12025550185')
  await q(`UPDATE users SET last_user_msg_at = now() WHERE id = $1`, [u.id])
  return { user: (await users.byId(u.id))! }
}
async function toolsFor(user: User, task: Task, careful = true) {
  const state: { stop: boolean; ordered: boolean; careful: boolean; finishAttempts: number; cancelled: boolean; escalate?: string } = { stop: false, ordered: false, careful, finishAttempts: 0, cancelled: false }
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const tools = Object.fromEntries((await taskTools(user, task, session, state)).map((t) => [t.name, t]))
  return { tools, state }
}
const approvalId = (out: unknown) => String(out).match(/Approval(?: id)? ([0-9a-f-]{36})/)?.[1] ?? ''
const order = { item: '2 × Cream wafers 52 g', seller: 'QuickMart', total: '₹55 incl. delivery', payment: 'saved_at_merchant' }
const press = { target: '#pay' }

test('nothing is bought until the person says yes; a yes works once, for its own purchase only', opts, async () => {
  const { user, task, tools, state } = await setup()
  await assert.rejects(tools.place_order!.run({ approval_id: '00000000-0000-4000-8000-000000000000', ...press }), /No such approval for this task/)
  await assert.rejects(tools.browser_click!.run(press), /request_purchase_approval/, 'the pay button cannot be clicked the ordinary way either')

  const asked = approvalId(await tools.request_purchase_approval!.run(order))
  assert.ok(asked, 'an approval was requested')
  assert.equal(state.stop, true, 'the task stops and waits')
  assert.match(wa.transcript(PHONE).at(-1)!, /^Ready to order\n2 × Cream wafers 52 g\nFrom QuickMart\nTotal ₹55 incl\. delivery\n\n.*card saved in your account.*Reply 👍 to go ahead\.$/, 'they are shown the item, the seller and the total')
  const [t] = await q<{ status: string; waiting_for: string }>(`SELECT status, waiting_for FROM tasks WHERE id = $1`, [task.id])
  assert.deepEqual([t!.status, t!.waiting_for], ['waiting_on_user', 'approval of 2 × Cream wafers 52 g from QuickMart, total ₹55 incl. delivery'])

  await assert.rejects(tools.place_order!.run({ approval_id: asked, ...press }), /has not approved this purchase/, 'not before they answer')
  await questions.answer(asked, false)
  await assert.rejects(tools.place_order!.run({ approval_id: asked, ...press }), /has not approved this purchase/, 'and not after a no')
  assert.equal(await page.title(), 'Checkout', 'the button was never pressed')

  const again = approvalId(await tools.request_purchase_approval!.run(order))
  await questions.answer(again, true)
  await tools.place_order!.run({ approval_id: again, ...press })
  assert.equal(await page.title(), 'ORDERED 1')
  assert.equal(state.ordered, true)
  await assert.rejects(tools.place_order!.run({ approval_id: again, ...press }), /already used\. A new purchase needs a new approval/)
  assert.equal(await page.title(), 'ORDERED 1', 'one yes buys once')

  const other = await tasks.create(user.id, 'Another order', 'in-2', 'whatsapp', 'Order milk.')
  const theirs = await questions.add({ userId: user.id, taskId: other.id, messageId: '', threadKey: '', text: 'Milk', kind: 'purchase', meta: {} })
  await questions.answer(theirs, true)
  await assert.rejects(tools.place_order!.run({ approval_id: theirs, ...press }), /No such approval for this task/, 'a yes to something else does not count')
  const chat = await questions.add({ userId: user.id, taskId: task.id, messageId: '', threadKey: '', text: 'Book it?', kind: 'yes_no', meta: {} })
  await questions.answer(chat, true)
  await assert.rejects(tools.place_order!.run({ approval_id: chat, ...press }), /No such approval for this task/, 'nor does a yes to an ordinary question')
  assert.equal(await page.title(), 'ORDERED 1')
})

test('a dropdown whose choice submits the order is held back without a yes, and chosen through place_order with one', opts, async () => {
  const { tools, state } = await setup()
  await page.setContent(`<html><head><title>Checkout</title></head><body><form onsubmit="event.preventDefault(); document.title='ORDERED'">
    <p>Total ₹55</p><select id="pay-with" onchange="this.form.requestSubmit()"><option>Choose how to pay</option><option>Wallet</option></select><button>Place order</button></form></body></html>`)
  await assert.rejects(tools.browser_select!.run({ target: '#pay-with', option: 'Wallet' }), /request_purchase_approval/)
  await page.waitForTimeout(100)
  assert.equal(await page.title(), 'Checkout', 'nothing was ordered')
  const yes = approvalId(await tools.request_purchase_approval!.run(order))
  await questions.answer(yes, true)
  await tools.place_order!.run({ approval_id: yes, target: '#pay-with', option: 'Wallet' })
  assert.equal(await page.title(), 'ORDERED')
  assert.equal(state.ordered, true)
})

test('paying with a card from the vault asks through a private link, and no card detail appears in chat', opts, async () => {
  const { tools } = await setup()
  const { user } = await setup2s()
  const card = await vault.add(user.id, 'card', 'HDFC', { number: '4111111111111111', exp_month: '12', exp_year: '2031' })
  const t2 = await toolsFor(user, await tasks.create(user.id, 'Order wafers', 'in-3', 'whatsapp', 'x'))
  await t2.tools.request_purchase_approval!.run({ ...order, payment: 'vault_card', card_item_id: card.id })
  void tools
  const said = wa.transcript('+12025550185').at(-1)!
  assert.match(said, /^Ready to order\n2 × Cream wafers 52 g\nFrom QuickMart\nTotal ₹55 incl\. delivery\n\nTo pay with your HDFC ending 1111 from your vault, confirm here with its CVV\. If your bank asks for a code or for an approval in its app, I'll tell you\.\nhttps?:\/\/\S+\/s\/[\w-]+$/)
  assert.doesNotMatch(said, new RegExp(`${card.id}|\\b\\d{12,19}\\b`), 'neither the card number nor its vault id is shown')
})

test('a vault card with its security code saved is approved with a yes in chat, with no link to open', opts, async () => {
  const { user, tools, state } = await setup()
  const card = await vault.add(user.id, 'card', 'Visa', { number: '4111111111111111', exp_month: '12', exp_year: '2031', cvv: '737' })
  const asked = approvalId(await tools.request_purchase_approval!.run({ ...order, payment: 'vault_card', card_item_id: card.id }))
  assert.equal(state.stop, true)
  const said = wa.transcript(PHONE).at(-1)!
  assert.match(said, /^Ready to order\n2 × Cream wafers 52 g\nFrom QuickMart\nTotal ₹55 incl\. delivery\n\nI'll pay with your Visa ending 1111 from your vault\. If your bank asks for a code or for an approval in its app, I'll tell you\. Reply 👍 to go ahead\.$/)
  assert.doesNotMatch(said, /\/s\/|737|4111111111111111/, 'no link, and no card detail')
  await questions.answer(asked, true)
  await tools.place_order!.run({ approval_id: asked, ...press })
  assert.equal(await page.title(), 'ORDERED 1')
})

test('a saved security code is typed only while the task holds their yes to a purchase with that card', opts, async () => {
  const { user, tools } = await setup()
  const card = await vault.add(user.id, 'card', 'Visa', { number: '4111111111111111', exp_month: '12', exp_year: '2031', cvv: '737' })
  const other = await vault.add(user.id, 'card', 'Amex', { number: '378282246310005', exp_month: '12', exp_year: '2031', cvv: '1234' })
  await page.setContent(`<html><head><title>Checkout</title></head><body><p>Total ₹55</p><input id="cvc" aria-label="CVC"><button id="pay">Place order</button></body></html>`)
  const fill = (id: string) => tools.fill_from_vault!.run({ target: '#cvc', item_id: id, field: 'cvv' })
  // A page that asks for the code before anyone said yes gets nothing.
  await assert.rejects(fill(card.id), /yes/)
  assert.equal(await page.inputValue('#cvc'), '')
  const asked = approvalId(await tools.request_purchase_approval!.run({ ...order, payment: 'vault_card', card_item_id: card.id }))
  await assert.rejects(fill(card.id), /yes/, 'not while the question is open')
  await questions.answer(asked, true)
  await fill(card.id)
  assert.equal(await page.inputValue('#cvc'), '737')
  await assert.rejects(fill(other.id), /yes/, 'a yes is for the card it names')
  // Once the order is placed with it, the yes is spent, and the code is not typed again.
  await tools.place_order!.run({ approval_id: asked, ...press })
  await assert.rejects(fill(card.id), /yes/, 'not after the order is placed')
  await q(`UPDATE questions SET meta = meta - 'used' WHERE id = $1`, [asked])
  // A yes that has run out no longer opens it.
  await q(`UPDATE questions SET answered_at = now() - interval '31 minutes' WHERE id = $1`, [asked])
  await assert.rejects(fill(card.id), /yes/)
  // The card's other details are filled as before, ahead of the yes.
  await tools.fill_from_vault!.run({ target: '#cvc', item_id: other.id, field: 'exp_month' })
  assert.equal(await page.inputValue('#cvc'), '12')
})

test('a card saved at the shop uses its CVV from the vault when exactly one vault card has those last four digits', opts, async () => {
  const { user, tools } = await setup()
  const twin = await vault.add(user.id, 'card', 'Visa', { number: '4242424242424242', exp_month: '12', exp_year: '2031', cvv: '737' })
  await page.setContent(`<html><head><title>Checkout</title></head><body><p>Total ₹55</p><input id="cvc" aria-label="CVC"><button id="pay">Place order</button></body></html>`)
  const yes = approvalId(await tools.request_purchase_approval!.run({ ...order, saved_card: 'Visa ending 4242' }))
  await questions.answer(yes, true)
  await tools.fill_from_vault!.run({ target: '#cvc', item_id: twin.id, field: 'cvv' })
  assert.equal(await page.inputValue('#cvc'), '737')
  // Two vault cards with the same last four: which one is meant is not known, so neither is used.
  const b = await setup2s()
  await vault.add(b.user.id, 'card', 'Visa', { number: '4242424242424242', exp_month: '12', exp_year: '2031', cvv: '111' })
  const other = await vault.add(b.user.id, 'card', 'Visa debit', { number: '4000056655665556', exp_month: '12', exp_year: '2031', cvv: '222' })
  await q(`UPDATE vault_items SET hint = '•••• 4242' WHERE id = $1`, [other.id])
  const t = await toolsFor(b.user, await tasks.create(b.user.id, 'Order wafers', 'in-4', 'whatsapp', 'x'))
  const y2 = approvalId(await t.tools.request_purchase_approval!.run({ ...order, saved_card: 'Visa ending 4242' }))
  await questions.answer(y2, true)
  await assert.rejects(t.tools.fill_from_vault!.run({ target: '#cvc', item_id: other.id, field: 'cvv' }), /yes/)
})

test('one yes covers "Proceed to Pay" and the one click that pays, and nothing more', opts, async () => {
  const { TO_PAYMENT } = await import('../src/agent/task.ts')
  for (const b of ['Proceed To Pay', 'Continue to payment', 'Proceed to checkout', 'Go to payment']) assert.ok(TO_PAYMENT.test(b), b)
  for (const b of ['Pay ₹186', 'Place order', 'Pay now', 'Confirm and pay', 'Buy now']) assert.ok(!TO_PAYMENT.test(b), b)
  const { user, tools } = await setup()
  const card = await vault.add(user.id, 'card', 'Visa', { number: '4111111111111111', exp_month: '12', exp_year: '2031', cvv: '737' })
  // A cart whose button leads to a payment page with a CVV box, whose button pays.
  await page.setContent(`<title>Cart</title><p>Total ₹55</p><button id="go" onclick="document.title='Payment';document.body.innerHTML='<h1>Select payment method</h1><p>Total ₹55</p><input id=cvc aria-label=CVC><button id=pay onclick=&quot;document.title=\\'CHARGED \\'+(window.n=(window.n||0)+1)&quot;>Pay ₹55</button>'">Proceed To Pay</button>`)
  const yes = approvalId(await tools.request_purchase_approval!.run({ ...order, payment: 'vault_card', card_item_id: card.id }))
  await questions.answer(yes, true)
  assert.match(String(await tools.place_order!.run({ approval_id: yes, target: '#go' })), /This opened the payment step\. Nothing is paid yet\. The same approval covers the one click that pays/)
  assert.equal(await page.title(), 'Payment')
  // The yes still stands on the payment step, so the saved code is typed there.
  await tools.fill_from_vault!.run({ target: '#cvc', item_id: card.id, field: 'cvv' })
  assert.equal(await page.inputValue('#cvc'), '737')
  await tools.place_order!.run({ approval_id: yes, target: '#pay' })
  assert.equal(await page.title(), 'CHARGED 1')
  // The pay button is still on the page (as while a payment goes through): the yes is spent all the same.
  await assert.rejects(tools.place_order!.run({ approval_id: yes, target: '#pay' }), /already used\. A new purchase needs a new approval/)
  await assert.rejects(tools.fill_from_vault!.run({ target: '#cvc', item_id: card.id, field: 'cvv' }), /yes/, 'nor the code after it')
  assert.equal(await page.title(), 'CHARGED 1', 'one yes pays once')
})

test('paying on delivery still asks first', opts, async () => {
  const { tools, state } = await setup()
  await tools.request_purchase_approval!.run({ ...order, payment: 'cash_on_delivery' })
  assert.match(wa.transcript(PHONE).at(-1)!, /Paying cash or UPI on delivery\. Reply 👍 to place it\.$/)
  assert.equal(state.stop, true)
})

/** A checkout where the page itself has chosen how to pay: `ways` are the options, `chosen` the one checked. */
const payWith = (ways: string[], chosen: number | number[], total = '₹55') => `<html><head><title>Checkout</title></head><body>
  <p>2 × Cream wafers. Total ${total}</p>
  <fieldset><legend>Pay with</legend>${ways.map((w, k) => `<label><input type="${Array.isArray(chosen) ? 'checkbox' : 'radio'}" name="pay"${(Array.isArray(chosen) ? chosen.includes(k) : chosen === k) ? ' checked' : ''}> ${w}</label>`).join('')}</fieldset>
  <button id="pay" onclick="window.n=(window.n||0)+1; document.title='ORDERED '+window.n">Place order</button>
</body></html>`

test('within the limit they set, a prepaid wallet pays without asking, and they are told', opts, async () => {
  const { tools, state } = await setup({ autopayLimit: 500 })
  await page.setContent(payWith(['QuickMart wallet (balance ₹320)', 'Visa ending 4242'], 0))
  const out = await tools.request_purchase_approval!.run({ ...order, payment: 'merchant_wallet' })
  assert.match(String(out), /Approved without asking: within their limit for prepaid balances/)
  assert.equal(state.stop, false, 'the task carries on')
  assert.equal(wa.transcript(PHONE).at(-1), 'Paying ₹55 incl. delivery from your QuickMart wallet for 2 × Cream wafers 52 g, within your no-ask limit.')
  await tools.place_order!.run({ approval_id: approvalId(out), ...press })
  assert.equal(await page.title(), 'ORDERED 1')
})

test('over that limit, or with a card, the same person is asked', opts, async () => {
  const { tools, state } = await setup({ autopayLimit: 50 })
  assert.match(String(await tools.request_purchase_approval!.run({ ...order, payment: 'merchant_wallet' })), /requested/)
  assert.equal(state.stop, true)
  assert.match(wa.transcript(PHONE).at(-1)!, /I'll pay from your wallet balance on the site\. Reply 👍 to go ahead\.$/)
  const b = await setup2({ autopayLimit: 5000 })
  assert.match(String(await b.tools.request_purchase_approval!.run({ ...order, payment: 'saved_at_merchant' })), /requested/, 'a card always asks, whatever the limit')
})
/** A second person, for a second case in one test (`n` for more of them). */
async function setup2(o: { autopayLimit: number }, n = 0) {
  const phone = `+1202555${String(184 + n * 7).padStart(4, '0')}`
  const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `buy2-${n}@mail.impulse.you` })
  await identities.upsert(u.id, 'whatsapp', phone)
  await q(`UPDATE users SET last_user_msg_at = now(), autopay_limit = $2 WHERE id = $1`, [u.id, o.autopayLimit])
  const user = (await users.byId(u.id))!
  return toolsFor(user, await tasks.create(user.id, 'Order', 'in-9', 'whatsapp', 'Order wafers.'))
}

test('a task Impulse started on its own never pays without asking, even from a wallet within the limit', opts, async () => {
  const { tools, state } = await setup({ autopayLimit: 500, instructions: `Renew the parking permit, due today.\n\n${ON_ITS_OWN}` })
  const out = await tools.request_purchase_approval!.run({ ...order, payment: 'merchant_wallet' })
  assert.match(String(out), /Approval [0-9a-f-]{36} requested/)
  assert.equal(state.stop, true, 'it stops and waits for a yes')
  await assert.rejects(tools.place_order!.run({ approval_id: approvalId(out), ...press }), /has not approved this purchase/)
  assert.equal(await page.title(), 'Checkout')
})

test('the faster model never clicks pay: asking for approval makes the task careful, and placing the order hands over', opts, async () => {
  const { user, task } = await setup()
  const fast = await toolsFor(user, task, false)
  const asked = approvalId(await fast.tools.request_purchase_approval!.run(order))
  assert.equal((await tasks.byId(task.id))!.careful, true, 'once money is involved, the task resumes on the careful model')
  await questions.answer(asked, true)
  const again = await toolsFor(user, task, false)
  assert.match(String(await again.tools.place_order!.run({ approval_id: asked, ...press })), /careful model/)
  assert.equal(await page.title(), 'Checkout', 'the pay button was not pressed on the faster model')
  assert.equal(again.state.stop, true)
  assert.match(again.state.escalate ?? '', new RegExp(`Approval ${asked} .* is approved`))
  const [a] = await q<{ used: string | null }>(`SELECT meta->>'used' used FROM questions WHERE id = $1`, [asked])
  assert.notEqual(a!.used, 'true', 'the approval is left for the careful run to use')
  const careful = await toolsFor(user, task, true)
  await careful.tools.place_order!.run({ approval_id: asked, ...press })
  assert.equal(await page.title(), 'ORDERED 1')
})

test('tasks run on the careful model unless started as fast; a finish after a change must look at the page first', opts, async () => {
  const { user } = await setup()
  const { mainTools } = await import('../src/agent/tools.ts')
  const start = mainTools(user, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'start_task')!
  await start.run({ title: 'Book a table', instructions: 'Reserve a table for two at 8.' })
  await start.run({ title: 'Fill the cart', instructions: 'Add Maggi to the Zepto cart. No checkout.', fast: true })
  const rows = await q<{ title: string; careful: boolean }>(`SELECT title, careful FROM tasks WHERE title IN ('Book a table', 'Fill the cart') ORDER BY title`)
  assert.deepEqual(rows.map((r) => [r.title, r.careful]), [['Book a table', true], ['Fill the cart', false]], 'careful unless said otherwise')

  await page.setContent('<html><body><ul id="cart"></ul><button onclick="document.getElementById(\'cart\').innerHTML=\'<li>Maggi</li>\'">Add Maggi</button></body></html>')
  const task = await tasks.create(user.id, 'Fill the cart', 'in-3', 'whatsapp', 'Add Maggi.', false)
  const { tools } = await toolsFor(user, task, false)
  await tools.browser_click!.run({ target: 'text=Add Maggi' })
  assert.match(String(await tools.finish!.run({ result: 'Added Maggi to the cart.', success: true })), /Not finished: the page changed since you last looked/)
  assert.equal((await tasks.byId(task.id))!.status, 'running', 'not reported yet')
  await tools.browser_read!.run({})
  assert.equal(await tools.finish!.run({ result: 'Added Maggi to the cart.', success: true }), 'Done.')
})

test('a room asks like any purchase: the dates, room and cancellation, the total against the guide’s, and nothing charged at a hotel paid on arrival', opts, async () => {
  const { task, tools, state } = await setup({ autopayLimit: 100_000, instructions: 'Book option 3 from my Udaipur guide, Lakend family room (guide K7f2Qa_x)' })
  await page.setContent('<html><body><p>Lakend, Family room. 12 to 15 Dec. Total ₹31,200</p><button id="book" onclick="document.title=\'BOOKED\'">Complete reservation</button></body></html>')
  await assert.rejects(tools.browser_click!.run({ target: '#book' }), /request_purchase_approval/, 'the last button of a stay is a pay button')
  const stay = { item: 'Lakend, family room for 4', seller: 'MakeMyTrip', total: '₹31,200', payment: 'pay_at_property', terms: '12 to 15 Dec, 3 nights in a family room. Free cancellation until 10 Dec', was: '₹29,400' }
  const asked = approvalId(await tools.request_purchase_approval!.run(stay))
  assert.ok(asked, 'a room always asks, even with a no-ask limit set')
  assert.equal(state.stop, true)
  assert.equal(wa.transcript(PHONE).at(-1), 'Ready to book\nLakend, family room for 4\nFrom MakeMyTrip\n12 to 15 Dec, 3 nights in a family room. Free cancellation until 10 Dec.\nTotal ₹31,200, up from ₹29,400 on your guide\n\nNothing is charged now, you pay at the hotel. Reply 👍 to book it.')
  assert.equal((await tasks.byId(task.id))!.status, 'waiting_on_user')
  await assert.rejects(tools.place_order!.run({ approval_id: asked, target: '#book' }), /has not approved/)
  await questions.answer(asked, true)
  await tools.place_order!.run({ approval_id: asked, target: '#book' })
  assert.equal(await page.title(), 'BOOKED')
  // No approval carries a colon, except inside its link.
  for (const said of wa.transcript(PHONE)) assert.doesNotMatch(said.replace(/https?:\/\/\S+/g, ''), /[;—]|(?<!\d):|:(?!\d)/, said)
  // A total that came down says so, and one the same as the guide's says nothing of it.
  const b = await setup2({ autopayLimit: 0 })
  await b.tools.request_purchase_approval!.run({ ...stay, total: '₹28,000' })
  assert.match(wa.transcript('+12025550184').at(-1)!, /\nTotal ₹28,000, down from ₹29,400 on your guide\n/)
  await b.tools.request_purchase_approval!.run({ ...stay, total: '₹29,400', payment: 'saved_at_merchant', saved_card: 'Visa ending 4242' })
  assert.match(wa.transcript('+12025550184').at(-1)!, /^Ready to book\n[\s\S]*\nTotal ₹29,400\n\nI'll pay with your Visa ending 4242 saved on MakeMyTrip\. If your bank asks for a code or for an approval in its app, I'll tell you\. Reply 👍 to go ahead\.$/)
})

test('the total on the page is read at the moment of paying: a higher one asks again, an unreadable one pays nothing', opts, async () => {
  const { task, tools, state } = await setup()
  const yes = approvalId(await tools.request_purchase_approval!.run(order))
  await questions.answer(yes, true)
  state.stop = false
  // Delivery went up between the yes and the payment.
  await page.setContent(`<html><head><title>Checkout</title></head><body><p>Subtotal ₹50</p><p>Delivery ₹10</p><p>Order total</p><p>₹60</p>
    <button id="pay" onclick="document.title='ORDERED'">Place order</button></body></html>`)
  const again = String(await tools.place_order!.run({ approval_id: yes, ...press }))
  assert.match(again, /Approval [0-9a-f-]{36} requested/, 'it asks again')
  assert.equal(await page.title(), 'Checkout', 'and pays nothing')
  assert.equal(state.stop, true)
  assert.match(wa.transcript(PHONE).at(-1)!, /^Ready to order\n2 × Cream wafers 52 g\nFrom QuickMart\nTotal ₹60, up from ₹55\n\n/)
  assert.equal((await tasks.byId(task.id))!.status, 'waiting_on_user')
  const [old] = await q<{ used: string | null }>(`SELECT meta->>'used' used FROM questions WHERE id = $1`, [yes])
  assert.equal(old!.used, null)
  await assert.rejects(tools.place_order!.run({ approval_id: yes, ...press }), /went up/, 'the old yes does not cover the new total')
  const second = approvalId(again)
  await questions.answer(second, true)
  await tools.place_order!.run({ approval_id: second, ...press })
  assert.equal(await page.title(), 'ORDERED', 'the yes to the new total pays it')

  // A total the page does not show cannot be checked, so nothing is paid and the yes is kept for when it shows.
  const b = await setup2({ autopayLimit: 0 })
  await page.setContent(`<html><head><title>Checkout</title></head><body><p>2 × Cream wafers</p><button id="pay" onclick="document.title='ORDERED'">Place order</button></body></html>`)
  const kept = approvalId(await b.tools.request_purchase_approval!.run(order))
  await questions.answer(kept, true)
  await assert.rejects(b.tools.place_order!.run({ approval_id: kept, ...press }), /could not read the order total/)
  assert.equal(await page.title(), 'Checkout')
  // A total in another currency is not a total it can check either.
  await page.setContent(`<html><head><title>Checkout</title></head><body><p>Total $0.66</p><button id="pay" onclick="document.title='ORDERED'">Place order</button></body></html>`)
  await assert.rejects(b.tools.place_order!.run({ approval_id: kept, ...press }), /could not read the order total/)
  // Rounding is no rise, and a lower total is fine. The pay button's own amount counts as a total too.
  await page.setContent(`<html><head><title>Checkout</title></head><body><button id="pay" onclick="document.title='ORDERED'">Pay ₹55.40</button></body></html>`)
  await b.tools.place_order!.run({ approval_id: kept, ...press })
  assert.equal(await page.title(), 'ORDERED')
})

test('a yes left unused for 30 minutes runs out, and the task asks again', opts, async () => {
  const { tools, state } = await setup()
  const yes = approvalId(await tools.request_purchase_approval!.run(order))
  await questions.answer(yes, true)
  await q(`UPDATE questions SET answered_at = now() - interval '31 minutes' WHERE id = $1`, [yes])
  state.stop = false
  const again = String(await tools.place_order!.run({ approval_id: yes, ...press }))
  assert.match(again, /Approval [0-9a-f-]{36} requested/)
  assert.equal(await page.title(), 'Checkout', 'nothing was paid')
  assert.equal(state.stop, true)
  assert.match(wa.transcript(PHONE).at(-1)!, /^Ready to order\n2 × Cream wafers 52 g\nFrom QuickMart\nTotal ₹55 incl\. delivery\n\nYou said yes more than 30 minutes ago, so I'm checking again before I pay\. I'll pay with the card saved in your account there\. If your bank asks for a code or for an approval in its app, I'll tell you\. Reply 👍 to go ahead\.$/)
  await assert.rejects(tools.place_order!.run({ approval_id: yes, ...press }), /more than 30 minutes ago/)
  // Within the 30 minutes it pays.
  const fresh = approvalId(again)
  await questions.answer(fresh, true)
  await q(`UPDATE questions SET answered_at = now() - interval '29 minutes' WHERE id = $1`, [fresh])
  await tools.place_order!.run({ approval_id: fresh, ...press })
  assert.equal(await page.title(), 'ORDERED 1')
  for (const said of wa.transcript(PHONE)) assert.doesNotMatch(said.replace(/https?:\/\/\S+/g, ''), /[;—]|(?<!\d):|:(?!\d)/, said)
})

test('the total they are asked about must name its currency', opts, async () => {
  const { tools } = await setup()
  await assert.rejects(tools.request_purchase_approval!.run({ ...order, total: '55' }), /with its currency/)
  assert.equal(wa.transcript(PHONE).length, 0, 'nothing was asked')
})

test('no-ask holds only while the page has a balance chosen as the way to pay; a card, or nothing chosen, asks', opts, async () => {
  const wallet = { ...order, payment: 'merchant_wallet' }
  const cases: Array<[string, string, boolean]> = [
    ['a card is chosen', payWith(['QuickMart wallet', 'Visa ending 4242'], 1), false],
    ['nothing is chosen', payWith(['QuickMart wallet', 'Visa ending 4242'], -1), false],
    ['a balance and a card together', payWith(['Use QuickMart wallet balance', 'Mastercard •••• 1881'], [0, 1]), false],
    ['UPI is chosen', payWith(['Wallet', 'UPI'], 1), false],
    ['a gift card balance is chosen', payWith(['Gift card balance (₹900)', 'Credit card'], 0), true],
    ['a store credit balance is chosen', payWith(['Store credit', 'Debit card'], 0), true],
    ['a balance box ticked beside a chosen card', `<html><body><p>Total ₹55</p><label><input type="checkbox" checked> Use wallet balance</label><label><input type="radio" name="m" checked> Card</label><label><input type="radio" name="m"> Apple Pay</label><button id="pay">Place order</button></body></html>`, false],
    ['a saved card is chosen', payWith(['Wallet balance', 'Saved card'], 1), false],
  ]
  for (const [k, [why, html, free]] of cases.entries()) {
    await page.setContent(html)
    const who = await setup2({ autopayLimit: 500 }, k)
    const out = String(await who.tools.request_purchase_approval!.run(wallet))
    assert.match(out, free ? /Approved without asking/ : /Approval [0-9a-f-]{36} requested/, why)
  }
})

test('a no-ask yes does not pay once the page has switched to a card', opts, async () => {
  const { tools } = await setup({ autopayLimit: 500 })
  await page.setContent(payWith(['QuickMart wallet', 'Visa ending 4242'], 0))
  const out = await tools.request_purchase_approval!.run({ ...order, payment: 'merchant_wallet' })
  await page.setContent(payWith(['QuickMart wallet', 'Visa ending 4242'], 1))
  await assert.rejects(tools.place_order!.run({ approval_id: approvalId(out), ...press }), /wallet or balance chosen/)
  assert.equal(await page.title(), 'Checkout')
})

test('a bill with a discount is read by what it says to pay, not by its larger item total', opts, async () => {
  const { tools, state } = await setup()
  const yes = approvalId(await tools.request_purchase_approval!.run({ ...order, total: '₹450' }))
  await questions.answer(yes, true)
  state.stop = false
  await page.setContent(`<html><head><title>Checkout</title></head><body><p>Item total ₹500</p><p>Discount ₹80</p><p>Delivery ₹30</p><p>To pay</p><p>₹450</p>
    <button id="pay" onclick="document.title='ORDERED'">Proceed to pay</button><p>You may also like a gift box for ₹999</p></body></html>`)
  await tools.place_order!.run({ approval_id: yes, ...press })
  assert.equal(await page.title(), 'ORDERED')
})

test('a booking with nothing to pay is placed with no total on the page, and asks again if one appears', opts, async () => {
  const { tools, state } = await setup()
  const table = { item: 'Table for 2 at 8 pm, Sat 13 Dec', seller: 'Olive Bistro', total: '₹0', payment: 'pay_at_property' }
  const yes = approvalId(await tools.request_purchase_approval!.run(table))
  await questions.answer(yes, true)
  state.stop = false
  await page.setContent(`<html><head><title>Reserve</title></head><body><p>Table for 2, 8 pm</p><button id="book" onclick="document.title='BOOKED'">Confirm booking</button></body></html>`)
  await tools.place_order!.run({ approval_id: yes, target: '#book' })
  assert.equal(await page.title(), 'BOOKED')
  // The booking was seen made (its finish checks the page), so the place can be booked again.
  await q(`UPDATE questions SET meta = meta || '{"outcome":"placed"}' WHERE id = $1`, [yes])
  const again = approvalId(await tools.request_purchase_approval!.run(table))
  await questions.answer(again, true)
  state.stop = false
  await page.setContent(`<html><head><title>Reserve</title></head><body><p>Deposit to pay now ₹500</p><button id="book" onclick="document.title='BOOKED'">Confirm booking</button></body></html>`)
  assert.match(String(await tools.place_order!.run({ approval_id: again, target: '#book' })), /requested/)
  assert.equal(await page.title(), 'Reserve')
})

test('a booking that charges nothing now reads no total, but its yes still runs out and it always asks', opts, async () => {
  const { tools, state } = await setup({ autopayLimit: 5000 })
  const visit = { item: 'Dermatology visit with Dr Elena Rossi', seller: 'Lakeside Health Clinic', total: 'Nothing now', payment: 'nothing_now', terms: 'Thu 10 Dec at 10.30' }
  const yes = approvalId(await tools.request_purchase_approval!.run(visit))
  assert.ok(yes, 'asked, whatever the no-ask limit')
  assert.match(wa.transcript(PHONE).at(-1)!, /^Ready to book\n[\s\S]*\nNothing is charged now\. Reply 👍 to book it\.$/)
  await questions.answer(yes, true)
  state.stop = false
  await page.setContent(`<html><head><title>Book</title></head><body><p>Consultation fee ₹800, paid at the clinic</p><button id="book" onclick="document.title='BOOKED'">Confirm appointment</button></body></html>`)
  await q(`UPDATE questions SET answered_at = now() - interval '31 minutes' WHERE id = $1`, [yes])
  const asked = String(await tools.place_order!.run({ approval_id: yes, target: '#book' }))
  assert.match(asked, /requested/, 'a yes more than 30 minutes old asks again')
  assert.equal(await page.title(), 'Book')
  const again = approvalId(asked)
  await questions.answer(again, true)
  await tools.place_order!.run({ approval_id: again, target: '#book' })
  assert.equal(await page.title(), 'BOOKED', 'no total is read for a booking that charges nothing now')
})

test('told to pay with their saved card where the shop has none, the task takes their one vault card to the approval, and asks which when they have several', () => {
  // One yes per decision. Live, the task twice stopped to ask "can I pay with the Visa you've stored with me?" and
  // then asked again with the approval, which already names the card: two questions for one purchase.
  assert.match(MAIN_SYSTEM, /One yes per decision/)
  for (const must of [/their vault holds exactly one card, that card is the one they mean/, /request_purchase_approval names that card/, /never a question of its own about whether you may use it/]) assert.match(TASK_SYSTEM, must)
  // With two cards the rule must not choose for them: the approval names one card only, so all they could do with
  // the wrong one is say no. Which card is a decision of its own, asked once.
  for (const must of [/With more than one card in their vault, the one that what they said plainly points to/, /When nothing they said picks one out, which card is theirs to choose/, /ask it once \(ask_person, each card by its name and last four digits\)/, /Never pick between their cards yourself/]) assert.match(TASK_SYSTEM, must)
  assert.doesNotMatch(TASK_SYSTEM, /never a question of its own about which card/)
})
