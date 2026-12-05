// A page people fill in (src/pages/store.ts) in real engines: two people open the same shared checklist, each on
// their own device. A tick on one shows on the other within about a second, over the page's stream, two ticks at the same moment
// both stay, and a cost entered with markup in it shows as plain text on the other device and runs nothing. On a
// locked page a tick from someone else is taken back with a note. Nothing asks on a timer: a page people fill in
// holds one stream and makes no other request while it is open, and a plain page asks for nothing at all.
// iPhone (WebKit), Android (Chromium) and a computer (Chromium).
//
// The pages come from shared-page-seed.ts, which prints PAGE_URL, LOCKED_URL and PLAIN_URL for a server run on a
// test database. Screenshots go to SHOTS (a folder), when set.
//
// With RECYCLE_MS set to the server's IMPULSE_LIVE_MAX_AGE_MS (a server started with streams that last a few
// seconds, and IMPULSE_LIVE_HEARTBEAT_MS of a second, since streams are let go on a heartbeat), it checks only that a page whose stream was let go opens another by itself and still hears a tick.
import { createRequire } from 'node:module'
const url = process.env.PAGE_URL ?? ''
const lockedUrl = process.env.LOCKED_URL ?? ''
const plainUrl = process.env.PLAIN_URL ?? ''
const shots = process.env.SHOTS ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
if (!url || !lockedUrl || !plainUrl) throw new Error('Set PAGE_URL, LOCKED_URL and PLAIN_URL (shared-page-seed.ts prints them).')

/** How long a change may take to reach the other device: it is pushed, so about a second at most. */
const WITHIN = 1500

async function check(name, launch, options, items) {
  const b = await launch()
  const open = async (watch) => {
    const page = await (await b.newContext(options)).newPage()
    watch?.(page)
    page.on('pageerror', (e) => console.log(`${name}: a script error on the page:`, String(e)))
    await page.goto(url, { waitUntil: 'load' })
    await page.waitForFunction(() => !!window.impulse)
    return page
  }
  const a = await open()
  // What the second device asks for while it is open: one stream and, without a timer, nothing more.
  const asked = []
  const other = await open((p) => p.on('request', (r) => r.url().includes('/data') && asked.push(r)))
  const box = (page, key) => page.locator(`#item-${key}`)
  /** Waits until `page` shows the box ticked or not, and says how long it took. */
  const seen = async (page, key, ticked) => {
    const t0 = Date.now()
    await page.waitForFunction(([k, t]) => document.getElementById(`item-${k}`)?.checked === t, [key, ticked], { timeout: WITHIN + 5000, polling: 50 })
    return Date.now() - t0
  }
  const [one, two] = items
  // Start from both unticked.
  for (const k of items) if (await box(a, k).isChecked()) await box(a, k).click()
  await seen(other, one, false)
  await seen(other, two, false)

  await box(a, one).click()
  const ms = await seen(other, one, true)
  console.log(`${name}: a tick on one device showed on the other after ${ms} ms, within about a second:`, ms <= WITHIN)
  await box(other, one).click()
  const back = await seen(a, one, false)
  console.log(`${name}: and taking it off there showed back on the first after ${back} ms:`, back <= WITHIN)

  // Two people tick different things at the same moment: neither undoes the other.
  await Promise.all([box(a, one).click(), box(other, two).click()])
  await Promise.all([seen(a, two, true), seen(other, one, true)])
  console.log(`${name}: two ticks at the same moment both stayed, on both devices:`, (await box(a, one).isChecked()) && (await box(a, two).isChecked()) && (await box(other, one).isChecked()) && (await box(other, two).isChecked()))

  // A cost whose words are markup: the other device shows the words and runs nothing.
  const evil = `<img src=x onerror="window.pwned=1"> ${name} ${Date.now() % 100000}`
  await a.fill('#add input[name=what]', evil)
  await a.fill('#add input[name=amount]', '42')
  await a.fill('#add input[name=paid]', name)
  await a.click('#add button')
  const t0 = Date.now()
  await other.waitForFunction((w) => [...document.querySelectorAll('#costs li')].some((li) => li.textContent.includes(w)), evil, { timeout: WITHIN + 5000, polling: 50 })
  console.log(`${name}: a cost entered on one device showed on the other after ${Date.now() - t0} ms:`, Date.now() - t0 <= WITHIN)
  const ran = await other.evaluate(() => !!window.pwned || !!document.querySelector('#costs img'))
  console.log(`${name}: the markup in it showed as words and ran nothing:`, !ran)

  // After a reload, what was entered is still there.
  const reloaded = asked.length
  await other.reload({ waitUntil: 'load' })
  console.log(`${name}: after a reload the ticks are still there:`, (await box(other, one).isChecked()) && (await box(other, two).isChecked()))
  // A locked page: someone else's tick is taken back, with a note saying why.
  const locked = await (await b.newContext(options)).newPage()
  await locked.goto(lockedUrl, { waitUntil: 'load' })
  await locked.waitForFunction(() => !!window.impulse)
  await locked.locator(`#item-${one}`).dispatchEvent('click')
  await locked.waitForTimeout(600)
  const kept = await locked.evaluate((k) => document.getElementById(`item-${k}`).checked, one)
  const note = await locked.evaluate(() => [...document.querySelectorAll('[role=status]')].map((n) => n.textContent).join(' '))
  console.log(`${name}: on a locked page a tick by someone else is taken back, with a note:`, !kept && /owner/.test(note))

  // Left alone for a while, the page that is filled in asks for nothing more than the stream it holds.
  const before = asked.length
  await other.waitForTimeout(25_000)
  const idle = asked.slice(before).map((r) => r.url())
  if (idle.length) console.log(`${name}: while idle it asked for`, idle.join(' '))
  console.log(`${name}: in 25 s left alone the page people fill in asked for nothing:`, idle.length === 0)
  // Since it was last opened: its one stream, and no read of the data at all, since that came in the page.
  const since = asked.slice(reloaded)
  console.log(`${name}: since it was opened it held one stream and asked for nothing else:`, since.length === 1 && since[0].url().includes('/data/stream'))

  // A plain page whose script uses nothing entered asks the server for nothing while it is open.
  const plain = await (await b.newContext(options)).newPage()
  const plainAsked = []
  plain.on('request', (r) => r.url().includes('/data') && plainAsked.push(r.url()))
  await plain.goto(plainUrl, { waitUntil: 'load' })
  await plain.waitForTimeout(12_000)
  if (plainAsked.length) console.log(`${name}: the plain page asked for`, plainAsked.join(" "))
  console.log(`${name}: a plain page asked for nothing in 12 s:`, plainAsked.length === 0)

  if (shots) {
    // The page rises into view as it opens: the picture is taken once it has.
    await other.waitForTimeout(1500)
    await other.screenshot({ path: `${shots}/${name}.png`, fullPage: true })
    console.log(`${name}: screenshot at ${shots}/${name}.png`)
  }
  await b.close()
}

/** A stream the server lets go is opened again by the page, and a tick still arrives at once after it. */
async function recycled(name, launch, options, key) {
  const b = await launch()
  const open = async () => {
    const page = await (await b.newContext(options)).newPage()
    await page.goto(url, { waitUntil: 'load' })
    await page.waitForFunction(() => !!window.impulse)
    return page
  }
  const a = await open()
  const streams = []
  const other = await open()
  other.on('request', (r) => r.url().includes('/data/stream') && streams.push(r.url()))
  // Longer than a stream lasts and the wait before the browser opens it again.
  await other.waitForTimeout(Number(process.env.RECYCLE_MS) * 1.2 + 3000)
  console.log(`${name}: the stream was let go and opened again by itself:`, streams.length >= 1)
  const box = (page) => page.locator(`#item-${key}`)
  const was = await box(a).isChecked()
  await box(a).click()
  const t0 = Date.now()
  await other.waitForFunction(([k, t]) => document.getElementById(`item-${k}`)?.checked === t, [key, !was], { timeout: 8000, polling: 50 })
  const ms = Date.now() - t0
  console.log(`${name}: after that a tick still showed on the other device after ${ms} ms, within about a second:`, ms <= WITHIN)
  await b.close()
}

if (process.env.RECYCLE_MS) {
  await recycled('iphone', () => webkit.launch(), { ...devices['iPhone 15'] }, 'eggplant')
  await recycled('android', () => chromium.launch(), { ...devices['Pixel 7'] }, 'garlic')
  await recycled('computer', () => chromium.launch(), { viewport: { width: 1280, height: 860 } }, 'parsley')
  process.exit(0)
}

await check('iphone', () => webkit.launch(), { ...devices['iPhone 15'] }, ['eggplant', 'lemons'])
await check('android', () => chromium.launch(), { ...devices['Pixel 7'] }, ['garlic', 'feta'])
await check('computer', () => chromium.launch(), { viewport: { width: 1280, height: 860 } }, ['parsley', 'berries'])
