// A bank's code for a payment is the person's to give. The task asks them for it in chat, types it once without
// the model ever seeing it, stops when it does not come in the page's time, and nothing takes it from their mail.
// And a payment whose outcome is not known is checked on the site's orders page before anything is paid again.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, type Browser, type Page } from 'playwright-core'
import { bankCodeLate, runTask, setBrowserFactory, takeBankCode, taskTools } from '../src/agent/task.ts'
import type { BrowserSession } from '../src/agent/browser.ts'
import { events, identities, questions, tasks, users, type Task, type User } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { hideBankCodes } from '../src/connect/codes.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import '../src/routes.ts'

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p))
const opts = { skip: !hasDb ? 'TEST_DATABASE_URL not set' : exe ? false : 'no local Chromium' }
const wa = new FakeChannel('whatsapp')
const PHONE = '+12025550421'
let browser: Browser
let page: Page

// Pressing Place order opens the bank's page, which asks for the code it texted.
const CHECKOUT = `<html><head><title>Checkout</title></head><body>
  <p>2 × Cream wafers. Total ₹55</p>
  <button id="pay" onclick="document.title='BANK'; document.body.innerHTML='<p>Enter the OTP sent to your phone. Valid for 3 minutes.</p><input id=otp><button id=go>Submit</button>'">Place order</button>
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
  await page.goto('about:blank')
  await page.setContent(CHECKOUT)
})
after(async () => {
  uninstall()
  setBrowserFactory(undefined)
  await browser?.close()
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function person(): Promise<User> {
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'code1@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  await q(`UPDATE users SET last_user_msg_at = now(), name = 'Sam Rao' WHERE id = $1`, [u.id])
  return (await users.byId(u.id))!
}
async function toolsFor(user: User, task: Task, bankCode?: string) {
  const state: { stop: boolean; ordered: boolean; careful: boolean; finishAttempts: number; cancelled: boolean; bankCode?: string } = { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false, ...(bankCode ? { bankCode } : {}) }
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const tools = Object.fromEntries((await taskTools(user, task, session, state)).map((t) => [t.name, t]))
  return { tools, state, session }
}
const approvalId = (out: unknown) => String(out).match(/Approval(?: id)? ([0-9a-f-]{36})/)?.[1] ?? ''
const order = { item: '2 × Cream wafers 52 g', seller: 'QuickMart', total: '₹55', payment: 'saved_at_merchant', saved_card: 'Visa ending 4242' }

/** A task that has pressed pay, with the bank's page now asking for its code. */
async function paid() {
  const user = await person()
  const task = await tasks.create(user.id, 'Order wafers', 'in-1', 'whatsapp', 'Order 2 packs of cream wafers from QuickMart.')
  const { tools, state } = await toolsFor(user, task)
  const yes = approvalId(await tools.request_purchase_approval!.run(order))
  await questions.answer(yes, true)
  state.stop = false
  await tools.place_order!.run({ approval_id: yes, target: '#pay' })
  assert.equal(await page.title(), 'BANK')
  return { user, task, tools, state, yes }
}

test('the bank’s code is asked for in chat, within the page’s time, and the task waits for it', opts, async () => {
  const { user, task, tools, state, yes } = await paid()
  const out = String(await tools.ask_bank_code!.run({ minutes: 3 }))
  assert.match(out, /Stop now/)
  assert.equal(state.stop, true)
  assert.equal(wa.transcript(PHONE).at(-1), 'Your bank is asking for the code it just sent you, for ₹55 at QuickMart. Send it to me here within 3 minutes.')
  const t = (await tasks.byId(task.id))!
  assert.deepEqual([t.status, t.waitingFor], ['waiting_on_user', "the bank's code for ₹55 at QuickMart"])
  const [late] = await q<{ run_at: Date; payload: { taskId: string; approvalId: string } }>(`SELECT run_at, payload FROM jobs WHERE kind = 'bank_code_late'`)
  assert.ok(late, 'a check is queued for when the page’s time is up')
  assert.ok(Math.abs(late!.run_at.getTime() - (Date.now() + 4 * 60_000)) < 10_000, 'the page’s time, and a minute for their message to reach Impulse')
  assert.deepEqual([late!.payload.taskId, late!.payload.approvalId], [task.id, yes])
  // Before anything was paid there is no bank code to ask for.
  const fresh = await toolsFor(user, await tasks.create(user.id, 'Another', null, 'whatsapp', 'x'))
  await assert.rejects(fresh.tools.ask_bank_code!.run({}), /only after place_order/)
})

test('when the bank asks for an approval in its app, they are told in chat and the task watches the page move on', opts, async () => {
  const { user, task, tools, state } = await paid()
  // The bank's page waits for a tap in its app, then moves on by itself.
  await page.setContent(`<title>Bank</title><p>Approve this payment of ₹55 in your bank app</p><script>setTimeout(() => { document.title = 'DONE'; document.body.innerHTML = '<h1>Order placed</h1>' }, 1500)</script>`)
  const out = String(await tools.wait_for_bank_app!.run({ minutes: 1 }))
  assert.equal(wa.transcript(PHONE).at(-1), "Your bank is asking you to approve ₹55 at QuickMart in its app. I'll carry on as soon as you do.")
  assert.match(out, /Order placed/)
  assert.equal(state.stop, false, 'the task carries on by itself, nobody has to reply')
  // A page that never moves on is left to check_orders, never to a second press of pay.
  await page.setContent(`<title>Bank</title><p>Approve this payment of ₹55 in your bank app</p>`)
  assert.match(String(await tools.wait_for_bank_app!.run({ minutes: 0.05 })), /has not moved on[\s\S]*Never press pay again[\s\S]*check_orders/)
  // Before anything was paid there is no bank approval to wait for.
  const fresh = await toolsFor(user, await tasks.create(user.id, 'Another', null, 'whatsapp', 'x'))
  await assert.rejects(fresh.tools.wait_for_bank_app!.run({}), /only after place_order/)
  void task
})

test('the code they send is typed once, and the model never sees it', opts, async () => {
  const { user, task, tools } = await paid()
  await tools.ask_bank_code!.run({ minutes: 5 })
  // Their answer resumes the task. The code is taken out of what the model is shown.
  const taken = await takeBankCode(task, 'They said: the code is 482913')
  assert.equal(taken.code, '482913')
  assert.equal(taken.resume, 'They said: the code is [the code they sent, which enter_bank_code types for you]')
  assert.deepEqual(await takeBankCode(task, 'Another 777111'), { resume: 'Another 777111' }, 'a code is taken once for each ask')
  const run = await toolsFor(user, task, '482913')
  // The code box here is in no form: the bank's button is named to send it, and nothing is used up until it is.
  await assert.rejects(run.tools.enter_bank_code!.run({ target: '#otp' }), /in no form/)
  assert.match(String(await run.tools.enter_bank_code!.run({ target: '#otp', submit: '#go' })), /Typed/)
  assert.equal(await page.inputValue('#otp'), '482913')
  await assert.rejects(run.tools.enter_bank_code!.run({ target: '#otp' }), /already used/, 'the same code is never typed twice')

  // Through a real resumed run: the model's first look holds no code.
  await tools.ask_bank_code!.run({ minutes: 5 })
  setBrowserFactory(async () => { throw new Error('no browser is needed for this') })
  const m = new ScriptedModel([{ text: 'Waiting.' }]).install()
  await runTask({ id: 'j1', kind: 'task_run', userId: user.id, payload: { taskId: task.id, resume: 'The person sent the code 556677.' }, attempts: 1 })
  assert.doesNotMatch(m.shown(0), /556677/)
  assert.match(m.shown(0), /\[the code they sent, which enter_bank_code types for you\]/)
  m.done()
  uninstall()
})

test('a bank page whose button says it confirms the payment still takes the code', opts, async () => {
  const { user, task, tools } = await paid()
  await page.setContent(`<html><head><title>BANK</title></head><body><form onsubmit="event.preventDefault(); document.title='PAID '+this.otp.value"><p>Enter the OTP. Valid for 3 minutes.</p><input id="otp" name="otp"><button>Confirm payment</button></form></body></html>`)
  await tools.ask_bank_code!.run({ minutes: 3 })
  const taken = await takeBankCode(task, 'The code for the ₹1250 payment is 482913')
  assert.equal(taken.code, '482913', 'an amount is not the code')
  assert.equal(taken.resume, 'The code for the ₹1250 payment is [the code they sent, which enter_bank_code types for you]')
  const run = await toolsFor(user, task, taken.code)
  await run.tools.enter_bank_code!.run({ target: '#otp' })
  await page.waitForFunction(() => document.title !== 'BANK')
  assert.equal(await page.title(), 'PAID 482913', 'typed and sent with the page\'s own form')
})

test('a code that does not come in time stops the task and tells them; one that came in time stops nothing', opts, async () => {
  const { user, task, tools, yes } = await paid()
  await tools.ask_bank_code!.run({ minutes: 3 })
  const [job] = await q<{ id: string; payload: Record<string, unknown> }>(`SELECT id, payload FROM jobs WHERE kind = 'bank_code_late'`)
  await bankCodeLate({ id: job!.id, kind: 'bank_code_late', userId: user.id, payload: job!.payload, attempts: 1 })
  const t = (await tasks.byId(task.id))!
  assert.equal(t.status, 'failed')
  const told = (await events.pending(user.id)).find((e) => e.kind === 'task_failed')
  assert.match(String((told?.payload as { error?: string }).error), /The bank's code did not come within 3 minutes, so the payment to QuickMart was not finished\./)
  await bankCodeLate({ id: job!.id, kind: 'bank_code_late', userId: user.id, payload: job!.payload, attempts: 1 })
  assert.equal((await events.pending(user.id)).filter((e) => e.kind === 'task_failed').length, 1, 'told once')

  // In time: the code was given and the task carries on, so the check does nothing.
  const again = await tasks.create(user.id, 'Order again', null, 'whatsapp', 'x')
  const other = await toolsFor(user, again)
  await q(`UPDATE questions SET meta = meta || '{"outcome":"placed"}' WHERE id = $1`, [yes])
  const y2 = approvalId(await other.tools.request_purchase_approval!.run(order))
  await questions.answer(y2, true)
  other.state.stop = false
  await page.setContent(CHECKOUT)
  await other.tools.place_order!.run({ approval_id: y2, target: '#pay' })
  await other.tools.ask_bank_code!.run({ minutes: 3 })
  await takeBankCode(again, '123456')
  await tasks.update(again.id, { status: 'running', waitingFor: null })
  const [job2] = await q<{ id: string; payload: Record<string, unknown> }>(`SELECT id, payload FROM jobs WHERE kind = 'bank_code_late' AND payload->>'taskId' = $1`, [again.id])
  await bankCodeLate({ id: job2!.id, kind: 'bank_code_late', userId: user.id, payload: job2!.payload, attempts: 1 })
  assert.equal((await tasks.byId(again.id))!.status, 'running')
})

test('a payment whose outcome is unknown is checked on the orders page before anything is paid again', opts, async () => {
  const { user, task, yes } = await paid()
  // The run ended with the payment in doubt (the bank's page, a crash). A new task for the same shop must look first.
  const retry = await tasks.create(user.id, 'Try the wafers again', null, 'whatsapp', 'Order 2 packs of cream wafers from QuickMart again.')
  const { tools, state } = await toolsFor(user, retry)
  await page.setContent(CHECKOUT)
  await assert.rejects(tools.request_purchase_approval!.run(order), /may have gone through[^]*check_orders/)
  assert.equal(state.stop, false, 'nothing was asked')
  // Another shop is not held up by it.
  await page.setContent(CHECKOUT)
  assert.match(String(await tools.request_purchase_approval!.run({ ...order, seller: 'FreshCo' })), /requested/)
  state.stop = false

  const m = new ScriptedModel([], [
    { orders_page: false, placed: false, seen: 'a checkout page' },
    { orders_page: true, placed: true, seen: 'Order #QM-1 for 2 × Cream wafers, ₹55, today' },
  ]).install()
  try {
    await page.setContent('<html><body><h1>Checkout</h1></body></html>')
    assert.match(String(await tools.check_orders!.run({ seller: 'QuickMart' })), /not the orders page/)
    await page.setContent('<html><body><h1>Your orders</h1><p>Order #QM-1. 2 × Cream wafers. ₹55. Today</p></body></html>')
    assert.match(String(await tools.check_orders!.run({ seller: 'QuickMart' })), /went through[^]*Do not pay again/)
    assert.match(String(m.decisions[1]!.messages[0]!.content), /2 × Cream wafers 52 g[^]*QuickMart[^]*₹55/)
    m.done()
  } finally {
    uninstall()
  }
  const [a] = await q<{ outcome: string }>(`SELECT meta->>'outcome' outcome FROM questions WHERE id = $1`, [yes])
  assert.equal(a!.outcome, 'placed')
  // Found on the orders page, the order goes in their past orders once, under the purchase it was.
  const recorded = await q<{ item: string; task_id: string }>(`SELECT item, task_id FROM orders WHERE approval_id = $1`, [yes])
  assert.deepEqual(recorded.map((r) => [r.item, r.task_id]), [['2 × Cream wafers 52 g', task.id]])
  // Now known, the shop can be paid again (a second order is a new yes).
  await page.setContent(CHECKOUT)
  assert.match(String(await tools.request_purchase_approval!.run(order)), /requested/)

  // Not on the orders page: it did not go through, and paying again is allowed.
  await q(`UPDATE questions SET meta = meta - 'outcome' WHERE id = $1`, [yes])
  const n = new ScriptedModel([], [{ orders_page: true, placed: false, seen: 'No orders in the last month' }]).install()
  try {
    await page.setContent('<html><body><h1>Your orders</h1><p>No orders yet</p></body></html>')
    assert.match(String(await tools.check_orders!.run({ seller: 'QuickMart' })), /did not go through/)
  } finally {
    uninstall()
  }
  assert.equal((await q<{ outcome: string }>(`SELECT meta->>'outcome' outcome FROM questions WHERE id = $1`, [yes]))[0]!.outcome, 'not_placed')
  void task
})

test('a bank’s payment code is never read from the inbox; a sign-in code still is', () => {
  const bank = 'Example Bank. 482911 is your OTP for a transaction of INR 1,250.00 at QUICKMART on your card ending 4242. Valid for 5 minutes.'
  assert.doesNotMatch(hideBankCodes(bank), /482911/)
  assert.match(hideBankCodes(bank), /INR 1,250\.00/, 'the amount stays readable')
  assert.equal(hideBankCodes('Your sign-in code is 482913. It expires in 10 minutes.'), 'Your sign-in code is 482913. It expires in 10 minutes.')
  // An ordinary order mail keeps its numbers: only a code for paying is hidden.
  const order = 'Your order #48291 of ₹1,250 is confirmed. Paid with card ending 4242. Delivery code 4821, valid till 6 pm.'
  assert.equal(hideBankCodes(order), order)
  // A bank that calls it a one-time password, before the number or after it, is hidden the same.
  for (const said of ['Your one-time password is 482911 for the payment of USD 40.00.', 'Payment of USD 40.00 at QUICKMART. 482911 is your one-time password.', 'Purchase at QUICKMART. Your one time password: 482911']) {
    assert.doesNotMatch(hideBankCodes(said), /482911/, said)
  }
  assert.match(hideBankCodes('Your one-time password is 482911 for the payment of USD 40.00.'), /USD 40\.00/, 'the amount stays readable')
  // This is also what hides a code in what is not one mail (an export of a chat, the profile), so it stays a rule
  // about the number beside the word, and other numbers there are left alone.
  const long = 'They paid USD 40.00 by card in 2024 for order 48291, and a week later asked whether the bank had sent a one-time password yet.'
  assert.match(hideBankCodes(long), /in 2024 for order 48291/)
  // A mail about a password that is not a one-time code keeps its numbers.
  const reset = 'Your password was changed. Payment of USD 40.00 for order 48291177 is confirmed.'
  assert.equal(hideBankCodes(reset), reset)
})

test('a finish the page shows done settles the payment, so the shop can be paid again later', opts, async () => {
  const { user, tools, yes } = await paid()
  await page.setContent('<html><body><h1>Thank you</h1><p>Order #QM-1 placed. ₹55</p></body></html>')
  const m = new ScriptedModel([], [{ supported: true, missing: '' }]).install()
  try {
    assert.equal(await tools.finish!.run({ result: 'Ordered 2 packs of cream wafers, order #QM-1, ₹55.', success: true }), 'Done.')
    m.done()
  } finally {
    uninstall()
  }
  assert.equal((await q<{ outcome: string }>(`SELECT meta->>'outcome' outcome FROM questions WHERE id = $1`, [yes]))[0]!.outcome, 'placed')
  assert.equal((await questions.unsettled({ userId: user.id })).length, 0)
})

test('a failure the page confirms settles the payment as not made, so the shop can be tried again', opts, async () => {
  const { user, tools, yes } = await paid()
  await page.setContent('<html><body><h1>Payment failed</h1><p>Your bank declined the card. No order was placed.</p></body></html>')
  const m = new ScriptedModel([], [{ supported: true, missing: '' }]).install()
  try {
    assert.equal(await tools.finish!.run({ result: 'The bank declined the card, nothing was ordered.', success: false }), 'Done.')
  } finally {
    uninstall()
  }
  assert.equal((await q<{ outcome: string }>(`SELECT meta->>'outcome' outcome FROM questions WHERE id = $1`, [yes]))[0]!.outcome, 'not_placed')
  assert.equal((await questions.unsettled({ userId: user.id })).length, 0)
})
