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

/**
 * Every other way to press a control. A pay button and a last-step form, with the mouse resting on harmless
 * text at the top, so a check that looks under the mouse instead of at what has the focus finds nothing.
 */
const KEYS = `<html><body style="margin:0">
  <p id="blank" style="height:120px;margin:0">Your order</p>
  <form id="checkout" onsubmit="event.preventDefault(); document.title='BOOKED'">
    <input id="name" autocomplete="name"><input id="email" type="email"><input id="cc" autocomplete="cc-number">
    <input type="checkbox" id="agree"><label for="agree">I agree</label>
    <textarea id="note"></textarea>
    <select id="month"><option>01</option><option>02</option></select>
    <button id="go">Reserve</button>
  </form>
  <button id="next" onclick="document.getElementById('pay').focus()">Next</button>
  <button id="pay" onclick="document.title='PAID'">Pay ₹412</button>
  <label for="pay" id="lab">Continue</label>
  <form id="s" onsubmit="event.preventDefault(); document.title='SEARCHED'"><input id="search"><button>Search</button></form>
</body></html>`

const session = (): BrowserSession => ({ page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true })
const fresh = async (html = KEYS) => {
  await page.setContent(html)
  await page.mouse.move(5, 5)
}
const centre = async (sel: string): Promise<[number, number]> => {
  const b = (await page.locator(sel).boundingBox())!
  return [b.x + b.width / 2, b.y + b.height / 2]
}

test('on the screen, every key that presses the focused pay button or submits a last-step form is refused', opts, async () => {
  const { computerFor } = await import('../src/agent/screen.ts')
  const tries: Array<[string, string, Record<string, unknown>]> = [
    ['#name', 'type', { text: 'Sam Rao\n' }],
    ['#name', 'type', { text: 'Sam Rao\r' }],
    ['#pay', 'type', { text: ' ' }],
    ['#pay', 'key', { text: 'Return' }],
    ['#pay', 'key', { text: 'shift+Return' }],
    ['#pay', 'key', { text: 'space' }],
    ['#pay', 'key', { text: 'NumpadEnter' }],
    ['#email', 'key', { text: 'Return' }],
    ['#next', 'key', { text: 'Return', repeat: 2 }],
    ['#pay', 'hold_key', { text: 'Return', duration: 0.1 }],
    ['#pay', 'hold_key', { text: 'space', duration: 0.1 }],
    ['#email', 'hold_key', { text: 'Return', duration: 0.1 }],
  ]
  for (const [focus, name, input] of tries) {
    await fresh()
    await page.focus(focus)
    const computer = computerFor(session())
    await assert.rejects(computer(name, input), /request_purchase_approval/, `${name} ${JSON.stringify(input)} on ${focus}`)
    assert.equal(await page.title(), '', `${name} ${JSON.stringify(input)} on ${focus} went through`)
  }
})

test('on the screen, a drag that starts and ends on the pay button, or a click on its label, is refused', opts, async () => {
  const { computerFor } = await import('../src/agent/screen.ts')
  await fresh()
  const [x, y] = await centre('#pay')
  await assert.rejects(computerFor(session())('left_click_drag', { start_coordinate: [x, y], coordinate: [x + 2, y] }), /request_purchase_approval/)
  assert.equal(await page.title(), '')
  await fresh()
  await assert.rejects(computerFor(session())('left_click', { coordinate: await centre('#lab') }), /request_purchase_approval/)
  assert.equal(await page.title(), '')
  // Down on harmless text and up on the button presses nothing: the click lands on what both share.
  await fresh()
  const c = computerFor(session())
  await c('left_mouse_down', { coordinate: [5, 5] })
  await c('mouse_move', { coordinate: [x, y] })
  await c('left_mouse_up', {})
  assert.equal(await page.title(), '')
})

test('a pay button inside a frame is refused by a click on the screen and by Enter', opts, async () => {
  const { computerFor } = await import('../src/agent/screen.ts')
  const FRAMED = `<html><body style="margin:0"><p style="height:60px;margin:0">Checkout</p>
    <iframe id="gw" style="border:0;width:300px;height:100px" srcdoc="<button id=p onclick=&quot;parent.document.title='PAID'&quot;>Pay ₹412</button>"></iframe></body></html>`
  await fresh(FRAMED)
  const frame = page.frameLocator('#gw')
  const b = (await frame.locator('#p').boundingBox())!
  await assert.rejects(computerFor(session())('left_click', { coordinate: [b.x + 5, b.y + 5] }), /request_purchase_approval/)
  assert.equal(await page.title(), '')
  await frame.locator('#p').focus()
  await assert.rejects(computerFor(session())('key', { text: 'Return' }), /request_purchase_approval/)
  const t = await tools()
  await frame.locator('#p').focus()
  await assert.rejects(t.browser_press!.run({ key: 'Enter' }), /request_purchase_approval/)
  assert.equal(await page.title(), '')
})

test('structured presses with a modifier or a newline, and a click on a pay button\'s label, are refused', opts, async () => {
  const t = await tools()
  for (const key of ['Shift+Enter', 'Control+Enter', 'NumpadEnter', '\n', '\r', 'Space', ' ']) {
    await fresh()
    await page.focus('#pay')
    await assert.rejects(t.browser_press!.run({ key }), /request_purchase_approval/, JSON.stringify(key))
    assert.equal(await page.title(), '', JSON.stringify(key))
  }
  await fresh()
  await assert.rejects(t.browser_click!.run({ target: '#lab' }), /request_purchase_approval/)
  await assert.rejects(t.browser_click!.run({ target: 'text=Continue' }), /request_purchase_approval/)
  assert.equal(await page.title(), '')
  // Typing a newline into a field with fill() never presses Enter: kept as a guard.
  await fresh()
  await t.browser_type!.run({ target: '#name', text: 'Sam\nRao' })
  assert.equal(await page.title(), '')
})

test('the keys of ordinary typing still go through on a pay form', opts, async () => {
  const { computerFor } = await import('../src/agent/screen.ts')
  const t = await tools()
  await fresh()
  await page.focus('#name')
  const c = computerFor(session())
  assert.equal(await c('type', { text: 'Sam Rao Kumar' }), 'OK')
  assert.equal(await page.inputValue('#name'), 'Sam Rao Kumar')
  await page.focus('#note')
  assert.equal(await c('type', { text: 'Ring twice\nLeave at the door' }), 'OK')
  assert.equal(await c('key', { text: 'Return' }), 'OK')
  await page.focus('#agree')
  assert.equal(await c('key', { text: 'space' }), 'OK')
  assert.equal(await page.isChecked('#agree'), true)
  await page.focus('#name')
  assert.equal(await c('key', { text: 'Tab' }), 'OK')
  await t.browser_select!.run({ target: '#month', option: '02' })
  await page.focus('#agree')
  await t.browser_press!.run({ key: 'Space' })
  assert.equal(await page.title(), '')
  await page.focus('#search')
  assert.equal(await c('type', { text: 'wafers\n' }), 'OK')
  assert.equal(await page.title(), 'SEARCHED')
})

test('Hindi pay buttons, in Devanagari and in Hinglish, pay wherever they are; a bare Buy, Book or Reserve in Hindi needs the last step', opts, async () => {
  const pays = ['भुगतान करें', '₹412 का भुगतान करें', 'अभी भुगतान करें', 'अभी खरीदें', 'ऑर्डर करें', 'अपना ऑर्डर प्लेस करें', 'ऑर्डर की पुष्टि करें', 'बुकिंग की पुष्टि करें', 'पेमेंट करें', 'Payment karein', 'Order karein', 'Order place karo', 'Booking confirm kijiye', 'Abhi kharidein', 'Pay karein ₹412']
  for (const label of pays) assert.match(label, PAY_BUTTON, label)
  for (const label of ['भुगतान पर जाएं', 'कार्ट में जोड़ें', 'खरीदने के लिए आगे बढ़ें', 'जारी रखें', 'Cart mein daalein', 'Aage badhein']) assert.doesNotMatch(label, PAY_BUTTON, label)
  const t = await tools()
  // Each pays in a form that asks for nothing, so its words alone decide.
  for (const label of ['भुगतान करें', 'Order karein']) {
    await page.setContent(MIDWAY.replace("I'll reserve", label))
    await assert.rejects(t.browser_click!.run({ target: '#go' }), /request_purchase_approval/, label)
  }
  // A bare word: on the last step it books, half-way it does not. The nukta is written both ways a keyboard makes it.
  for (const label of ['खरीदें', 'बुक करें', 'आरक्षित करें', 'रिज़र्व करें', 'रिज़र्व करें', 'Kharidein']) {
    await page.setContent(LAST(label, { card: true }))
    await assert.rejects(t.browser_click!.run({ target: '#go' }), /request_purchase_approval/, label)
    assert.equal(await page.title(), '', label)
    await page.setContent(MIDWAY.replace("I'll reserve", label))
    await t.browser_click!.run({ target: '#go' })
    assert.equal(await page.title(), 'DETAILS', label)
  }
})

test('a pay button inside a shadow root is found; Enter with nothing focused presses nothing; a page that cannot be read is taken to pay', opts, async () => {
  const { pressCommits } = await import('../src/agent/task.ts')
  await fresh(`<html><body style="margin:0"><p style="height:60px;margin:0">Pay ₹412 below</p><pay-box></pay-box>
    <script>customElements.define('pay-box', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<button id=b onclick="document.title=\\'PAID\\'">Pay ₹412</button>' } })</script></body></html>`)
  const inner = page.locator('pay-box >> #b')
  const b = (await inner.boundingBox())!
  assert.equal(await pressCommits(page, { x: b.x + 5, y: b.y + 5 }), true)
  await inner.focus()
  assert.equal(await pressCommits(page, { key: 'Enter' }), true)
  assert.equal(await pressCommits(page, { key: 'Tab' }), false)
  // With nothing focused, Enter goes to the page, which is no control, even though the page's text says pay.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  assert.equal(await pressCommits(page, { key: 'Enter' }), false)
  const gone = { mainFrame: () => ({ evaluateHandle: async () => { throw new Error('Target closed') } }) } as unknown as Page
  assert.equal(await pressCommits(gone, { x: 1, y: 1 }), true)
  assert.equal(await pressCommits(gone, { key: 'Enter' }), true)
  assert.equal(await pressCommits(gone, { key: 'a' }), false, 'a letter presses nothing, so the page is not read')
  assert.equal(await page.title(), '')
})

test('a pay button in a payment provider\'s frame from another site is refused by a click and by Enter; scrolling over it moves the cursor there', opts, async () => {
  const { computerFor } = await import('../src/agent/screen.ts')
  const ctx = await browser.newContext()
  const p = await ctx.newPage()
  await p.route('https://shop.test/**', (r) => r.fulfill({ contentType: 'text/html', body: `<html><body style="margin:0"><p style="height:60px;margin:0">Checkout</p><iframe id="gw" style="border:0;width:300px;height:100px" src="https://gateway.test/pay"></iframe></body></html>` }))
  await p.route('https://gateway.test/**', (r) => r.fulfill({ contentType: 'text/html', body: `<button id="p" onclick="document.title='PAID'">Pay ₹412</button>` }))
  await p.goto('https://shop.test/')
  const gw = p.frame({ url: /gateway\.test/ })!
  const s: BrowserSession = { page: async () => p, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const b = (await p.frameLocator('#gw').locator('#p').boundingBox())!
  const at: [number, number] = [b.x + 5, b.y + 5]
  await assert.rejects(computerFor(s)('left_click', { coordinate: at }), /request_purchase_approval/)
  await gw.focus('#p')
  await assert.rejects(computerFor(s)('key', { text: 'Return' }), /request_purchase_approval/)
  // A scroll leaves the mouse where it scrolled, so a press there is checked at that point.
  const c = computerFor(s)
  await c('scroll', { coordinate: at, scroll_direction: 'down', scroll_amount: 0 })
  await assert.rejects(c('left_mouse_down', {}), /request_purchase_approval/)
  assert.equal(await gw.title(), '')
  await ctx.close()
})

/** A pay form whose dropdown submits it when changed, and a sort menu that does the same on a results page. */
const SUBMITS_ON_CHANGE = `<html><body>
  <form id="pf" onsubmit="event.preventDefault(); document.title='PAID'"><select id="plan" onchange="this.form.requestSubmit()"><option>Choose</option><option>UPI</option></select>
    <select id="when"><option>Pay now</option><option>Pay at property</option></select><button>Pay ₹412</button></form>
  <form id="sort" onsubmit="event.preventDefault(); document.title='SORTED'"><select id="by" onchange="setTimeout(() => this.form.requestSubmit(), 50)"><option>Relevance</option><option>Price</option></select><button>Go</button></form>
</body></html>`

test('a dropdown is judged by what it causes: a change that submits a paying form is held back, other choices go through', opts, async () => {
  const t = await tools()
  await page.setContent(SUBMITS_ON_CHANGE)
  await assert.rejects(t.browser_select!.run({ target: '#plan', option: 'UPI' }), /request_purchase_approval/)
  await page.waitForTimeout(100)
  assert.equal(await page.title(), '', 'the pay form was not submitted')
  // Choosing when to pay, in the same form, pays nothing.
  assert.match(String(await t.browser_select!.run({ target: '#when', option: 'Pay at property' })), /Selected/)
  // The hold is gone once the call ends: the form's own button still submits it.
  await page.click('#pf button')
  assert.equal(await page.title(), 'PAID')
  // A sort menu that submits its form a moment later is no payment.
  await page.setContent(SUBMITS_ON_CHANGE)
  await t.browser_select!.run({ target: '#by', option: 'Price' })
  await page.waitForFunction(() => document.title === 'SORTED', undefined, { timeout: 2000 })
})
