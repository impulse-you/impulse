// Settings' rows and their pages, on an iPhone (WebKit), an Android phone (Chromium) and a computer. Each row on
// Settings opens its own page at its own address, under a heading with the row's title, with the Settings tab still
// selected on a phone; Back returns to Settings where it was left, with focus on the row that was opened and no ring
// drawn after a tap or a click. Back is tried both ways in turn: the arrow at the top of the page, and the browser's
// own (a phone's Back button and an iPhone's edge swipe are the same step back). A page opened straight from a link
// has its arrow go to Settings in its place, so a Back from Settings does not return to it. Links into Settings still
// land where they did: a failed connection's line, and the Connectors the Say hi card points to.
//
// The rows are read from the page, so a page added later is checked with no change here. Against a preview
// seeded by scripts/chat-seed.ts:
//
//   CHAT_BASE=http://localhost:3117 CHAT_SESSION=<token> node scripts/chat-checks/settings-menus.mjs
//
// Every line ends in true when it passes.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const base = process.env.CHAT_BASE ?? 'http://localhost:3110'
const token = process.env.CHAT_SESSION ?? ''

const DEVICES = [
  ['iPhone', webkit, devices['iPhone 15'], 'iPhone'],
  ['Android', chromium, devices['Pixel 7'], 'Linux armv8l'],
  ['Computer', chromium, { viewport: { width: 1440, height: 900 } }, undefined],
]
let failed = false
const say = (line, ok, detail) => {
  console.log(`${line}:`, ok)
  if (!ok) (failed = true), detail && console.log('   ', JSON.stringify(detail))
}
const path = (p) => new URL(p.url()).pathname

for (const [name, engine, device, plat] of DEVICES) {
  const browser = await engine.launch()
  const ctx = await browser.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript((plat) => {
    if (plat) Object.defineProperty(navigator, 'platform', { get: () => plat })
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  }, plat)
  const p = await ctx.newPage()
  const phone = name !== 'Computer'
  const press = (l) => (phone ? l.tap() : l.click())
  await p.goto(base + '/settings', { waitUntil: 'load' })
  await p.locator('main nav a[href^="/settings/"]').first().waitFor({ timeout: 8000 })
  const rows = await p.$$eval('main nav a[href^="/settings/"]', (as) => as.map((a) => ({ href: a.getAttribute('href'), title: a.querySelector('div.min-w-0 > div')?.textContent ?? '' })))
  say(`${name}, Settings lists its pages as rows (${rows.map((r) => r.title).join(', ')})`, rows.length >= 5)

  // The Action Button is an iPhone's: its row is in Contact on an iPhone and a computer, never on Android.
  const actionButton = await p.getByRole('link', { name: 'Set up the Action Button' }).count()
  say(`${name}, the Action Button row is ${name === 'Android' ? 'left out' : 'in Contact'}`, name === 'Android' ? actionButton === 0 : actionButton === 1)

  if (!phone) {
    // A row is a link with the hand, lit on hover like the app's other clickable rows.
    const row = p.locator(`main nav a[href="${rows[0].href}"]`)
    await row.scrollIntoViewIfNeeded()
    const look = () => row.evaluate((a) => ({ bg: getComputedStyle(a).backgroundColor, cursor: getComputedStyle(a).cursor }))
    await p.mouse.move(0, 0)
    const still = await look()
    await row.hover()
    await p.waitForTimeout(250)
    const lit = await look()
    say(`${name}, a row shows the hand and lights on hover`, lit.cursor === 'pointer' && lit.bg !== still.bg, { still, lit })
  }

  for (const [i, { href, title }] of rows.entries()) {
    const byArrow = i % 2 === 0
    const row = p.locator(`main nav a[href="${href}"]`)
    await row.evaluate((a) => a.scrollIntoView({ block: 'center' }))
    await p.waitForTimeout(150)
    const before = await p.evaluate(() => Math.round(window.scrollY))
    await press(row)
    await p.waitForURL((u) => u.pathname === href, { timeout: 5000 }).catch(() => {})
    await p.waitForFunction((t) => document.querySelector('main h1')?.textContent === t, title, { timeout: 4000 }).catch(() => {})
    const opened = { at: path(p), ...(await p.evaluate(() => ({ heading: document.querySelector('main h1')?.textContent, top: Math.round(window.scrollY) }))) }
    // On a phone the tab bar keeps Settings selected.
    const tab = phone ? await p.locator('nav[data-bottom-nav] a[href="/settings"]').evaluate((a) => a.classList.contains('font-semibold')) : true
    if (byArrow) await press(p.getByRole('link', { name: 'Back to Settings' }))
    else await p.goBack()
    await p.waitForURL((u) => u.pathname === '/settings', { timeout: 5000 }).catch(() => {})
    // Focus moves on the next frame, which headless WebKit sometimes draws most of a second late.
    await p.waitForFunction((h) => document.activeElement?.getAttribute('href') === h, href, { timeout: 3000 }).catch(() => {})
    await p.waitForTimeout(150)
    const back = await p.evaluate(() => ({ y: Math.round(window.scrollY), focused: document.activeElement?.getAttribute('href'), ring: getComputedStyle(document.activeElement).outlineStyle }))
    const r = {
      address: opened.at === href,
      backToSettings: path(p) === '/settings',
      heading: opened.heading === title,
      top: opened.top === 0,
      tab,
      place: before > 0 && Math.abs(back.y - before) <= 2,
      focused: back.focused === href,
      noRing: back.ring === 'none',
    }
    say(`${name}, ${title} opens ${href} under its heading, at its top${phone ? ' with Settings still selected' : ''}, and ${byArrow ? 'its arrow' : 'Back'} returns to Settings where it was (${before}px), focus on its row with no ring`, Object.values(r).every(Boolean), { ...r, before, ...back, opened })
  }

  // Opened straight from a link, the arrow goes to Settings in the page's place: Back from there leaves Settings.
  await p.goto(base + '/vault', { waitUntil: 'load' })
  const last = rows.at(-1)
  await p.goto(base + last.href, { waitUntil: 'load' })
  await p.getByRole('link', { name: 'Back to Settings' }).waitFor({ timeout: 8000 })
  await press(p.getByRole('link', { name: 'Back to Settings' }))
  await p.waitForURL((u) => u.pathname === '/settings', { timeout: 5000 }).catch(() => {})
  const landed = path(p)
  await p.goBack()
  await p.waitForTimeout(800)
  say(`${name}, ${last.href} opened from a link, its arrow goes to Settings (${landed}), and Back from there goes to where they were before (${path(p)})`, landed === '/settings' && path(p) === '/vault')

  // Links into Settings: a connection that failed says why at the top, once, and the address is cleaned.
  await p.goto(base + '/settings?error=expired', { waitUntil: 'load' })
  const notice = await p.getByRole('alert').filter({ hasText: 'expired' }).waitFor({ timeout: 6000 }).then(() => true, () => false)
  await p.waitForTimeout(300)
  say(`${name}, a connect link that expired comes back to Settings with its line, the address cleaned (${new URL(p.url()).search || 'no query'})`, notice && path(p) === '/settings' && new URL(p.url()).search === '')
  // The Connectors the Say hi card points to (#connectors) are still on Settings itself, as are the connect buttons.
  const connectors = await p.locator('#connectors a[href^="/api/connect/"]').count()
  say(`${name}, Connectors are on Settings itself with their connect buttons (${connectors})`, (await p.locator('#connectors').count()) === 1 && connectors > 0)

  await browser.close()
}
process.exit(failed ? 1 : 0)
