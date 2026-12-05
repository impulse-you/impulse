// The pay gate against a real page in Chromium: clicks, Enter, submit-by-
// typing, aria-labels and input[type=submit] are all caught.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, type Browser, type Page } from 'playwright-core'
import { PAY_BUTTON, taskTools } from '../src/agent/task.ts'
import type { BrowserSession } from '../src/agent/browser.ts'
import type { Task, User } from '../src/db/repo.ts'

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p))
const opts = { skip: exe ? false : 'no local Chromium' }
let browser: Browser
let page: Page

const SHOP = `<html><body>
  <button id="add">Add to cart</button>
  <button id="pay" aria-label="Place your order"><svg></svg></button>
  <form id="f" onsubmit="event.preventDefault(); document.title='SUBMITTED'"><input id="q" name="q"><input type="submit" value="Pay ₹412"></form>
  <form id="s" onsubmit="event.preventDefault(); document.title='SEARCHED'"><input id="search"><button>Search</button></form>
</body></html>`

before(async () => {
  if (!exe) return
  browser = await chromium.launch({ executablePath: exe, headless: true })
  page = await browser.newPage()
  await page.setContent(SHOP)
})
after(async () => browser?.close())

async function tools() {
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const user = { id: 'u1' } as User
  const task = { id: 't1', title: 'Order', startedBy: null, channel: null } as unknown as Task
  return Object.fromEntries((await taskTools(user, task, session, { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false })).map((t) => [t.name, t]))
}

test('a harmless click goes through; a pay button labelled only by aria-label is refused', opts, async () => {
  const t = await tools()
  await t.browser_click!.run({ target: '#add' })
  await assert.rejects(t.browser_click!.run({ target: '#pay' }), /request_purchase_approval/)
})

test('Enter and submit-by-typing in a form whose submit pays are refused; a search form is not', opts, async () => {
  const t = await tools()
  await assert.rejects(t.browser_type!.run({ target: '#q', text: 'x', submit: true }), /purchase/)
  await page.focus('#q')
  await assert.rejects(t.browser_press!.run({ key: 'Enter' }), /purchase/)
  assert.notEqual(await page.title(), 'SUBMITTED')
  await t.browser_type!.run({ target: '#search', text: 'wafers', submit: true })
  assert.equal(await page.title(), 'SEARCHED')
})

test('a pixel click on a pay button is refused too (computer use)', opts, async () => {
  const { computerFor, keyCombo } = await import('../src/agent/screen.ts')
  await page.setContent(SHOP)
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const computer = computerFor(session)
  const box = (await page.locator('#pay').boundingBox())!
  await assert.rejects(computer('left_click', { coordinate: [box.x + box.width / 2, box.y + box.height / 2] }), /request_purchase_approval/)
  const add = (await page.locator('#add').boundingBox())!
  assert.equal(await computer('left_click', { coordinate: [add.x + 5, add.y + 5] }), 'OK')
  assert.equal(keyCombo('ctrl+shift+s'), 'Control+Shift+S')
  assert.equal(keyCombo('Return'), 'Enter')
})

/** A hotel's last step: guest details, a card, terms. Its button says only Reserve, Book or Buy. */
const LAST = (label: string, o: { card?: boolean; reach?: boolean; terms?: boolean } = {}) => `<html><body>
  <form id="checkout" onsubmit="event.preventDefault(); document.title='BOOKED'">
    <input id="name" autocomplete="name">${o.reach ? '<input id="email" type="email">' : ''}${o.card ? '<input id="cc" autocomplete="cc-number">' : ''}
    <p>Lakend, Family room. Total ₹29,400 with taxes</p>${o.terms ? '<p>By clicking the button below, you agree to the hotel’s terms and the cancellation policy.</p>' : ''}
    <button id="go">${label}</button>
  </form></body></html>`
/** Booking.com's room list: the first Reserve, which only leads to the guest details. */
const MIDWAY = `<html><body>
  <form id="news"><input type="email" placeholder="Sign up for deals"><button>Subscribe</button></form>
  <form id="rooms" onsubmit="event.preventDefault(); document.title='DETAILS'">
    <p>Family room. ₹9,800 a night. Includes taxes and charges. Free cancellation.</p>
    <select id="count"><option>0</option><option>1</option></select>
    <button id="go">I'll reserve</button>
    <p>You won't be charged yet</p>
  </form></body></html>`

test('a bare Reserve, Book or Buy on the last step needs the approval: a card asked for, a way to reach the guest, or terms agreed to', opts, async () => {
  const t = await tools()
  for (const [label, o] of [['Reserve', { card: true }], ['Book', { reach: true }], ['Buy', { terms: true }], ['Reserve', { reach: true, card: true, terms: true }]] as const) {
    await page.setContent(LAST(label, o))
    await assert.rejects(t.browser_click!.run({ target: '#go' }), /request_purchase_approval/, `${label} ${JSON.stringify(o)}`)
    assert.equal(await page.title(), '', 'not pressed')
  }
  // Enter in the guest's details submits the same form: refused too.
  await page.setContent(LAST('Reserve', { reach: true }))
  await assert.rejects(t.browser_type!.run({ target: '#name', text: 'Sam Rao', submit: true }), /request_purchase_approval/)
  await page.focus('#email')
  await assert.rejects(t.browser_press!.run({ key: 'Enter' }), /request_purchase_approval/)
  // Request to book and Complete reservation book wherever they are.
  for (const label of ['Request to book', 'Complete reservation']) {
    await page.setContent(MIDWAY.replace("I'll reserve", label))
    await assert.rejects(t.browser_click!.run({ target: '#go' }), /request_purchase_approval/, label)
  }
  assert.notEqual(await page.title(), 'BOOKED')
})

test('the first Reserve on a room list only opens the next step, and goes through', opts, async () => {
  const t = await tools()
  await page.setContent(MIDWAY)
  await t.browser_click!.run({ target: '#go' })
  assert.equal(await page.title(), 'DETAILS')
  await page.setContent(MIDWAY)
  await t.browser_click!.run({ target: "text=I'll reserve" })
  assert.equal(await page.title(), 'DETAILS')
  // And by a click at a point on the screen, the same both ways.
  const { computerFor } = await import('../src/agent/screen.ts')
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  await page.setContent(MIDWAY)
  const mid = (await page.locator('#go').boundingBox())!
  assert.equal(await computerFor(session)('left_click', { coordinate: [mid.x + 5, mid.y + 5] }), 'OK')
  await page.setContent(LAST('Reserve', { card: true }))
  const last = (await page.locator('#go').boundingBox())!
  await assert.rejects(computerFor(session)('left_click', { coordinate: [last.x + 5, last.y + 5] }), /request_purchase_approval/)
  assert.equal(await page.title(), '')
})

test('the last button of a stay is a pay button; a bare Reserve on the way to the form is not', () => {
  for (const label of ['Request to book', 'Confirm reservation', 'Confirm your reservation', 'Complete reservation', 'Complete your reservation', 'Complete booking', 'Reserve now', 'Book now']) assert.match(label, PAY_BUTTON, label)
  for (const label of ['Reserve', "I'll reserve", 'See availability', 'Select rooms', 'Reservation details']) assert.doesNotMatch(label, PAY_BUTTON, label)
})
