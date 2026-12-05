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

test('the last button of a stay is a pay button; a bare Reserve on the way to the form is not', () => {
  for (const label of ['Request to book', 'Confirm reservation', 'Confirm your reservation', 'Complete reservation', 'Complete your reservation', 'Complete booking', 'Reserve now', 'Book now']) assert.match(label, PAY_BUTTON, label)
  for (const label of ['Reserve', "I'll reserve", 'See availability', 'Select rooms', 'Reservation details']) assert.doesNotMatch(label, PAY_BUTTON, label)
})
