// The tasks list and a task's page (R2.22), on an iPhone (WebKit), an Android phone (Chromium) and a computer. The
// list shows what is under way, then what Impulse suggests, each row with its state and the doc made for it, and on a
// phone the Tasks tab is selected. A row opens the task's page at its own address as a new step (no replace, no slide
// of the page's own), under a heading with its title; the arrow is Back itself and returns to the list where it was,
// and the browser's own Back does the same. A task's page opened straight from a link has its arrow go to the list in
// its place. Remind me answers at once. Start is never pressed here: it would message the person.
//
// Against a preview seeded by scripts/chat-seed.ts, with tasks of every state added (one running with a doc, one
// waiting on the person, one suggested), and the server started with IMPULSE_WORKER=0:
//
//   CHAT_BASE=http://localhost:3131 CHAT_SESSION=<token> node scripts/chat-checks/task-page.mjs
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
    window.__steps = []
    window.__slides = 0
    for (const kind of ['pushState', 'replaceState']) {
      const real = history[kind].bind(history)
      history[kind] = (s, t, u) => {
        window.__steps.push({ kind, to: String(u), at: location.pathname })
        return real(s, t, u)
      }
    }
    const slide = document.startViewTransition?.bind(document)
    if (slide) document.startViewTransition = (o) => (window.__slides++, slide(o))
  }, plat)
  const p = await ctx.newPage()
  const phone = name !== 'Computer'
  const press = (l) => (phone ? l.tap() : l.click())

  await p.goto(base + '/tasks', { waitUntil: 'load' })
  await p.locator('main a[href^="/t/"]').first().waitFor({ timeout: 8000 })
  const sections = await p.$$eval('main h2', (hs) => hs.map((h) => h.textContent ?? ''))
  say(`${name}, the list shows what is under way, then what Impulse suggests (${sections.join(', ')})`, /^Under way/.test(sections[0] ?? '') && sections.some((s) => /^Suggested/.test(s)))
  const rows = await p.$$eval('main a[href^="/t/"]', (as) => as.map((a) => ({ href: a.getAttribute('href'), title: a.querySelector('span.min-w-0 > span')?.textContent ?? '', text: a.textContent ?? '' })))
  say(`${name}, each row says where it stands`, rows.length >= 3 && rows.every((r) => /Working|Needs input|Suggested|Done/.test(r.text)), rows)
  say(`${name}, a row shows the doc made for it`, rows.some((r) => /Questions for your mentor chat/.test(r.text)))
  if (phone) say(`${name}, the Tasks tab is selected`, await p.locator('nav[data-bottom-nav] a[href="/tasks"]').evaluate((a) => a.classList.contains('font-semibold')))

  for (const [i, { href, title }] of rows.slice(0, 2).entries()) {
    const byArrow = i % 2 === 0
    await p.evaluate(() => ((window.__steps = []), (window.__slides = 0)))
    await press(p.locator(`main a[href="${href}"]`))
    await p.waitForURL((u) => u.pathname === href, { timeout: 5000 }).catch(() => {})
    await p.waitForFunction((t) => document.querySelector('main h1')?.textContent === t, title, { timeout: 5000 }).catch(() => {})
    const opened = { at: path(p), heading: await p.evaluate(() => document.querySelector('main h1')?.textContent) }
    const steps = await p.evaluate(() => ({ steps: window.__steps, slides: window.__slides }))
    say(`${name}, "${title}" opens at its own address under its title`, opened.at === href && opened.heading === title, opened)
    say(`${name}, it opens as a new step with no slide of its own`, steps.steps.length === 1 && steps.steps[0].kind === 'pushState' && steps.slides === 0, steps)
    say(`${name}, it says what the person can do from the app`, (await p.getByText('To add to it or change it, write to Impulse in your app.').count()) === 1)
    if (byArrow) await press(p.getByRole('link', { name: 'Back to Tasks' }))
    else await p.goBack()
    await p.waitForURL((u) => u.pathname === '/tasks', { timeout: 5000 }).catch(() => {})
    await p.locator(`main a[href="${href}"]`).waitFor({ timeout: 5000 }).catch(() => {})
    say(`${name}, ${byArrow ? 'the arrow' : 'the browser’s Back'} returns to the list`, path(p) === '/tasks' && (await p.locator(`main a[href="${href}"]`).count()) === 1)
  }

  // Straight from a link: the arrow puts the list in this page's place.
  const suggested = rows.find((r) => /Suggested/.test(r.text))
  if (suggested) {
    const direct = await ctx.newPage()
    await direct.goto(base + suggested.href, { waitUntil: 'load' })
    await direct.locator('main h1').waitFor({ timeout: 6000 }).catch(() => {})
    const buttons = await direct.$$eval('main button', (bs) => bs.map((b) => b.textContent?.trim()))
    say(`${name}, a suggestion offers Start, Remind me, Done and Hide`, ['Start task', 'Remind me', 'Done', 'Hide'].every((b) => buttons.includes(b)), buttons)
    await (phone ? direct.getByRole('button', { name: 'Remind me' }).tap() : direct.getByRole('button', { name: 'Remind me' }).click())
    say(`${name}, Remind me answers at once`, await direct.getByText('Impulse will remind you in the morning.').waitFor({ timeout: 5000 }).then(() => true, () => false))
    const before = await direct.evaluate(() => history.length)
    await (phone ? direct.getByRole('link', { name: 'Back to Tasks' }).tap() : direct.getByRole('link', { name: 'Back to Tasks' }).click())
    await direct.waitForURL((u) => u.pathname === '/tasks', { timeout: 5000 }).catch(() => {})
    say(`${name}, opened from a link, the arrow puts the list in its place`, path(direct) === '/tasks' && (await direct.evaluate(() => history.length)) === before)
    await direct.close()
  }
  await browser.close()
}
process.exitCode = failed ? 1 : 0
