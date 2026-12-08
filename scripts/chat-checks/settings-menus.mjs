// Settings' rows and their pages, on an iPhone (WebKit), an Android phone (Chromium) and a computer. Each row on
// Settings opens its own page at its own address, under a heading with the row's title, with the Settings tab still
// selected on a phone; Back returns to Settings where it was left, with focus on the row that was opened and no ring
// drawn after a tap or a click. Back is tried both ways in turn: the arrow at the top of the page, and the browser's
// own (a phone's Back button and an iPhone's edge swipe are the same step back). A page opened straight from a link
// has its arrow go to Settings in its place, so a Back from Settings does not return to it. Links into Settings still
// land where they did: a failed connection's line, and the Connectors the Say hi card points to.
//
// The iPhone's swipe back shows its picture of Settings only when Settings' history step lets the browser put its
// scroll back (`auto`), or when the page is scrolled exactly where Settings was left (lib/back.ts keepSwipePictures).
// The picture itself cannot be taken here, so what leads to it is: a row's step is a new step (no replace) made with
// no slide of the page's own (a view transition), from Settings as it was on screen (its rows there, its fonts in, not
// moving), with Settings' step marked `auto`; and Back brings Settings in at its place with no frame anywhere else.
// The chat's steps keep the `manual` mark they had when the picture showed on the owner's phone, and the step from
// the chat list to Settings is marked `auto`, so a swipe from a scrolled Settings shows the list.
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
  // `app`: opened from its Home Screen icon, where the chat is (lib/install.ts canChat).
  const context = async (app) => {
  const ctx = await browser.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(({ plat, app }) => {
    if (plat) Object.defineProperty(navigator, 'platform', { get: () => plat })
    if (app) {
      Object.defineProperty(navigator, 'standalone', { get: () => true })
      const real = window.matchMedia.bind(window)
      window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    }
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
    // Every history step the page makes, with the page as it stood at that moment, and the page's own slides.
    window.__steps = []
    window.__slides = 0
    for (const kind of ['pushState', 'replaceState']) {
      const real = history[kind].bind(history)
      history[kind] = (s, t, u) => {
        window.__steps.push({ kind, to: String(u), at: location.pathname, mark: history.scrollRestoration, y: Math.round(scrollY), rows: document.querySelectorAll('main nav a[href^="/settings/"]').length, fonts: document.fonts?.status })
        return real(s, t, u)
      }
    }
    const slide = document.startViewTransition?.bind(document)
    if (slide) document.startViewTransition = (o) => (window.__slides++, slide(o))
  }, { plat, app })
  return ctx.newPage()
  }
  let p = await context(false)
  const phone = name !== 'Computer'
  const press = (l) => (phone ? l.tap() : l.click())
  await p.goto(base + '/settings', { waitUntil: 'load' })
  await p.locator('main nav a[href^="/settings/"]').first().waitFor({ timeout: 8000 })
  const rows = await p.$$eval('main nav a[href^="/settings/"]', (as) => as.map((a) => ({ href: a.getAttribute('href'), title: a.querySelector('div.min-w-0 > div')?.textContent ?? '' })))
  say(`${name}, Settings lists its pages as rows (${rows.map((r) => r.title).join(', ')})`, rows.length >= 3)
  // What Impulse knows and Reminders and routines have no page any more (as Instinct has neither): no row opens them.
  say(`${name}, no row opens What Impulse knows`, !rows.some((r) => r.href === '/settings/memory' || /what impulse knows/i.test(r.title)))
  say(`${name}, no row opens Reminders and routines`, !rows.some((r) => r.href === '/settings/reminders' || /reminders/i.test(r.title)))

  // The Action Button was removed (owner, 2026-12-08): no row offers it on any device.
  const actionButton = await p.getByRole('link', { name: 'Set up the Action Button' }).count()
  say(`${name}, no row offers the Action Button`, actionButton === 0)
  // Add to Home Screen: in General settings on a phone's browser, never on Settings itself, never on a computer (owner,
  // 2026-12-08).
  const onSettings = await p.getByText('Add to Home Screen').count()
  const general = await p.context().newPage()
  await general.goto(base + '/settings/general', { waitUntil: 'load' })
  await general.locator('main h1').waitFor({ timeout: 6000 }).catch(() => {})
  await general.getByText('Appearance').waitFor({ timeout: 6000 }).catch(() => {})
  const inGeneral = await general.getByRole('button', { name: 'Install' }).count()
  await general.close()
  say(`${name}, Add to Home Screen is ${phone ? 'in General settings' : 'not offered'}, and not on Settings itself`, onSettings === 0 && inGeneral === (phone ? 1 : 0), { onSettings, inGeneral })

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
    const settingsMark = await p.evaluate(() => ((window.__steps = []), (window.__slides = 0), history.scrollRestoration))
    await press(row)
    await p.waitForURL((u) => u.pathname === href, { timeout: 5000 }).catch(() => {})
    await p.waitForFunction((t) => document.querySelector('main h1')?.textContent === t, title, { timeout: 4000 }).catch(() => {})
    const opened = { at: path(p), ...(await p.evaluate(() => ({ heading: document.querySelector('main h1')?.textContent, top: Math.round(window.scrollY) }))) }
    // On a phone the tab bar keeps Settings selected.
    const tab = phone ? await p.locator('nav[data-bottom-nav] a[href="/settings"]').evaluate((a) => a.classList.contains('font-semibold')) : true
    const made = await p.evaluate(() => ({ steps: window.__steps, slides: window.__slides, mark: history.scrollRestoration }))
    const step = made.steps.find((s) => new URL(s.to, base).pathname === href)
    const stepped = {
      oneNewStep: made.steps.length === 1 && step?.kind === 'pushState',
      noSlide: made.slides === 0,
      fromSettingsAsShown: step?.at === '/settings' && step.rows === rows.length && Math.abs(step.y - before) <= 2 && step.fonts === 'loaded',
      settingsMarkedAuto: settingsMark === 'auto' && step?.mark === 'auto',
      pageMarkedAuto: made.mark === 'auto',
    }
    say(`${name}, ${title}'s row makes one new step, with no slide, from Settings as it was on screen at ${before}px, both steps marked auto`, Object.values(stepped).every(Boolean), { ...stepped, settingsMark, ...made })
    // Settings' place, every frame from Back on: Settings is never drawn anywhere but where it was left.
    await p.evaluate(() => {
      window.__frames = []
      const t0 = performance.now()
      const look = () => {
        window.__frames.push({ y: Math.round(scrollY), settings: document.querySelectorAll('main nav a[href^="/settings/"]').length > 0 })
        // Until Settings has been drawn ten times (headless WebKit sometimes stalls its frames for a second or two).
        if (window.__frames.filter((f) => f.settings).length < 10 && performance.now() - t0 < 6000) requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    if (byArrow) await press(p.getByRole('link', { name: 'Back to Settings' }))
    else await p.goBack()
    await p.waitForURL((u) => u.pathname === '/settings', { timeout: 5000 }).catch(() => {})
    // Focus moves on the next frame, which headless WebKit sometimes draws most of a second late.
    await p.waitForFunction((h) => document.activeElement?.getAttribute('href') === h, href, { timeout: 3000 }).catch(() => {})
    await p.waitForTimeout(150)
    await p.waitForFunction(() => window.__frames.filter((f) => f.settings).length >= 10, null, { timeout: 7000 }).catch(() => {})
    const back = await p.evaluate(() => ({ y: Math.round(window.scrollY), focused: document.activeElement?.getAttribute('href'), ring: getComputedStyle(document.activeElement).outlineStyle, mark: history.scrollRestoration }))
    const frames = await p.evaluate(() => window.__frames)
    const elsewhere = frames.filter((f) => f.settings && Math.abs(f.y - before) > 2)
    say(`${name}, Back from ${title} draws Settings only at ${before}px (${frames.filter((f) => f.settings).length} frames), its step still marked auto`, frames.some((f) => f.settings) && elsewhere.length === 0 && back.mark === 'auto', { elsewhere, mark: back.mark })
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

  // A page under a page: Download my data, opened from Data and privacy. Its row makes one new step with no slide,
  // its arrow and Back both return to Data and privacy, and opened straight from a link its arrow goes there in
  // its place. Its code dialog, when there is an export to download, closes on Back and leaves the page where it is.
  await p.goto(base + '/settings', { waitUntil: 'load' })
  await press(p.locator('main nav a[href="/settings/privacy"]'))
  await p.waitForURL((u) => u.pathname === '/settings/privacy', { timeout: 5000 }).catch(() => {})
  const exportRow = p.locator('main a[href="/settings/export"]')
  await exportRow.waitFor({ timeout: 6000 })
  // Bring your data from Instinct: its row, a Choose file button, and a hidden picker that takes a zip.
  const picker = await p.locator('main input[type="file"][aria-label="Instinct export file"]').evaluate((i) => ({ accept: i.accept, hidden: getComputedStyle(i).display === 'none' })).catch(() => undefined)
  const choose = await p.getByRole('button', { name: 'Choose file' }).count()
  say(`${name}, Data and privacy offers Bring your data from Instinct, taking a zip`, !!picker && picker.hidden && /\.zip/.test(picker.accept) && choose === 1 && (await p.getByText('Bring your data from Instinct').count()) === 1, picker)
  for (const byArrow of [true, false]) {
    await p.evaluate(() => ((window.__steps = []), (window.__slides = 0)))
    await press(exportRow)
    await p.waitForURL((u) => u.pathname === '/settings/export', { timeout: 5000 }).catch(() => {})
    await p.waitForFunction(() => document.querySelector('main h1')?.textContent === 'Download my data', null, { timeout: 4000 }).catch(() => {})
    const made = await p.evaluate(() => ({ steps: window.__steps, slides: window.__slides, heading: document.querySelector('main h1')?.textContent, history: !!document.querySelector('main h2, main [class*="font-serif"]') }))
    const exportOk = made.steps.length === 1 && made.steps[0].kind === 'pushState' && made.slides === 0 && made.heading === 'Download my data'
    say(`${name}, Download my data opens from Data and privacy as one new step with no slide, under its heading`, exportOk, made)
    const download = p.getByRole('button', { name: 'Download' })
    // The page draws its state once the exports have loaded; a person with nothing to download has no button.
    if (byArrow) await download.waitFor({ timeout: 4000 }).catch(() => {})
    if (byArrow && (await download.count())) {
      await press(download)
      const dialog = p.getByRole('dialog')
      const shown = await dialog.waitFor({ timeout: 4000 }).then(() => true, () => false)
      const code = await p.locator('[role=dialog] input[autocomplete="one-time-code"][inputmode="numeric"]').count()
      await p.goBack()
      await p.waitForTimeout(600)
      say(`${name}, the download's code dialog shows the code field, and Back closes it and stays on the page`, shown && code === 1 && (await dialog.count()) === 0 && path(p) === '/settings/export')
    }
    if (byArrow) await press(p.getByRole('link', { name: 'Back', exact: true }))
    else await p.goBack()
    await p.waitForURL((u) => u.pathname === '/settings/privacy', { timeout: 5000 }).catch(() => {})
    await p.waitForTimeout(300)
    say(`${name}, ${byArrow ? 'its arrow' : 'Back'} returns to Data and privacy (${path(p)})`, path(p) === '/settings/privacy')
  }
  await p.goto(base + '/settings/export', { waitUntil: 'load' })
  await p.getByRole('link', { name: 'Back', exact: true }).waitFor({ timeout: 8000 })
  await press(p.getByRole('link', { name: 'Back', exact: true }))
  await p.waitForURL((u) => u.pathname === '/settings/privacy', { timeout: 5000 }).catch(() => {})
  say(`${name}, /settings/export opened from a link, its arrow goes to Data and privacy (${path(p)})`, path(p) === '/settings/privacy')

  // The old address of Reminders and routines lands on Settings, with its rows.
  await p.goto(base + '/settings/reminders', { waitUntil: 'load' })
  await p.locator('main nav a[href^="/settings/"]').first().waitFor({ timeout: 8000 }).catch(() => {})
  say(`${name}, /settings/reminders lands on Settings (${path(p)})`, path(p) === '/settings' && (await p.locator('main nav a[href^="/settings/"]').count()) >= 3)
  // The old address of What Impulse knows, which may sit in a message already sent, lands on Account management.
  await p.goto(base + '/settings/memory', { waitUntil: 'load' })
  await p.waitForFunction(() => document.querySelector('main h1')?.textContent === 'Account management', null, { timeout: 6000 }).catch(() => {})
  say(`${name}, /settings/memory lands on Account management (${path(p)})`, path(p) === '/settings/account-management' && (await p.locator('main h1').textContent()) === 'Account management')
  // External data is a row there, as in Instinct: its dialog says what goes, Cancel keeps everything, Delete does it.
  const clear = p.getByRole('button', { name: 'Delete external data' })
  await clear.waitFor({ timeout: 6000 })
  await press(clear)
  const asked = p.getByRole('alertdialog').or(p.getByRole('dialog'))
  const opened = await asked.waitFor({ timeout: 4000 }).then(() => true, () => false)
  const words = opened ? await asked.textContent() : ''
  say(`${name}, External data's Delete asks first, saying what is removed and that accounts are disconnected`, opened && /Delete imported data\?/.test(words) && words.includes('What Impulse kept from your connected accounts is removed, including what it noticed in your mail and calendar, the orders it found there and what it brought over from an Instinct export. Your accounts are disconnected, and you can connect them again at any time.'))
  await press(asked.getByRole('button', { name: 'Cancel' }))
  await asked.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {})
  say(`${name}, Cancel closes it and stays on Account management`, (await asked.count()) === 0 && path(p) === '/settings/account-management')
  await press(clear)
  await asked.waitFor({ timeout: 4000 }).catch(() => {})
  const deleted = p.waitForResponse((r) => r.url().endsWith('/api/me/delete-imported') && r.request().method() === 'POST', { timeout: 6000 }).catch(() => undefined)
  await press(asked.getByRole('button', { name: 'Delete', exact: true }))
  const answer = await deleted
  const toast = await p.getByText('Imported data deleted').waitFor({ timeout: 4000 }).then(() => true, () => false)
  say(`${name}, Delete removes it from Account management and says so`, answer?.status() === 200 && toast, { status: answer?.status(), toast })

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

  if (phone) {
    // The chat's own steps keep `manual`, as when the picture showed on the owner's phone; leaving the chat list
    // for Settings marks the list's step `auto`, so a swipe back from a scrolled Settings shows the list.
    p = await context(true)
    await p.goto(base + '/chats', { waitUntil: 'load' })
    await p.locator('ul[data-ready] li[data-id]').first().waitFor({ timeout: 8000 })
    const listMark = await p.evaluate(() => ((window.__steps = []), history.scrollRestoration))
    await press(p.locator('ul[data-ready] li[data-id] a').first())
    await p.waitForURL((u) => /^\/chat(\/|$)/.test(u.pathname), { timeout: 5000 }).catch(() => {})
    await p.waitForTimeout(500)
    const chatMark = await p.evaluate(() => history.scrollRestoration)
    const intoChat = await p.evaluate(() => window.__steps.find((s) => /^\/chat(\/|$)/.test(new URL(s.to, location.origin).pathname)))
    await p.goBack()
    await p.waitForURL((u) => u.pathname === '/chats', { timeout: 5000 }).catch(() => {})
    await p.waitForTimeout(500)
    await p.evaluate(() => (window.__steps = []))
    await press(p.locator('nav[data-bottom-nav] a[href="/settings"]'))
    await p.waitForURL((u) => u.pathname === '/settings', { timeout: 5000 }).catch(() => {})
    await p.waitForTimeout(500)
    const toSettings = await p.evaluate(() => window.__steps.find((s) => new URL(s.to, location.origin).pathname === '/settings'))
    const settingsNow = await p.evaluate(() => history.scrollRestoration)
    await p.goBack()
    await p.waitForURL((u) => u.pathname === '/chats', { timeout: 5000 }).catch(() => {})
    await p.waitForTimeout(500)
    const listAgain = await p.evaluate(() => history.scrollRestoration)
    const c = { listMark, intoChatMark: intoChat?.mark, chatMark, leftListMark: toSettings?.mark, settingsNow, listAgain }
    say(`${name}, the chat list and a chat keep manual, the list's step is marked auto as Settings opens over it, and manual again on coming back`, listMark === 'manual' && intoChat?.mark === 'manual' && chatMark === 'manual' && toSettings?.mark === 'auto' && settingsNow === 'auto' && listAgain === 'manual', c)
  }

  await browser.close()
}
process.exit(failed ? 1 : 0)
