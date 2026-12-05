// The jump-down button never covers what is under the conversation (issue #242): with a reply strip open, as the
// owner saw its close button covered on his iPhone, it floats above the strip. iPhone, Android and a computer.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const iphone = () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }
const android = () => {
  Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
  const real = window.matchMedia.bind(window)
  window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
}
for (const [name, engine, device, setup] of [['iPhone', webkit, devices['iPhone 15'], iphone], ['Android', chromium, devices['Pixel 7'], android], ['computer', chromium, { viewport: { width: 1440, height: 900 } }, null]]) {
  const b = await engine.launch()
  const ctx = await b.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  if (setup) await ctx.addInitScript(setup)
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  // Scrolled up, so the button shows.
  await p.evaluate(() => { const s = document.querySelector('[data-scroll]') ?? document.querySelector('[role=log]'); s.scrollTop = Math.max(0, s.scrollTop - 900); s.dispatchEvent(new Event('scroll')) })
  await p.waitForTimeout(600)
  const gap = () => p.evaluate(() => {
    const btn = document.querySelector('button[aria-label*="jump to latest" i], button[aria-label="Jump to latest"]')
    const field = document.querySelector('textarea[aria-label=Message]')
    if (!btn || !field) return null
    // The top of what is under the conversation: the reply strip's row when open, and the field's own bar.
    const cancel = document.querySelector('button[aria-label="Cancel reply"]')
    const tops = [field.parentElement.getBoundingClientRect().top, ...(cancel ? [cancel.parentElement.getBoundingClientRect().top] : [])]
    return Math.round(Math.min(...tops) - btn.getBoundingClientRect().bottom)
  })
  const before = await gap()
  // Open a reply, as from a message's menu.
  const opened = await p.evaluate(() => {
    const m = [...document.querySelectorAll('[data-swipe]')].at(-3)
    m?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }))
    return !!m
  })
  await p.waitForTimeout(500)
  await p.getByRole('menuitem', { name: 'Reply' }).or(p.getByRole('button', { name: 'Reply' })).first().click({ timeout: 3000 }).catch(() => {})
  await p.waitForTimeout(600)
  await p.evaluate(() => { const s = document.querySelector('[data-scroll]') ?? document.querySelector('[role=log]'); s.scrollTop = Math.max(0, s.scrollTop - 900); s.dispatchEvent(new Event('scroll')) })
  await p.waitForTimeout(600)
  const replyOpen = await p.getByRole('button', { name: /Cancel reply|Close reply/i }).count()
  const after = await gap()
  // A finger that lands just beside either button still lands on it (a near miss must not go to something else).
  const nearMiss = await p.evaluate(() => {
    const hit = (b, dx, dy) => { const r = b.getBoundingClientRect(); return document.elementFromPoint(dx < 0 ? r.left + dx : r.right + dx, r.top + r.height / 2 + dy)?.closest('button') === b }
    const x = document.querySelector('button[aria-label="Cancel reply"]'), j = document.querySelector('button[aria-label*="ump to latest"]')
    return { x: !!x && hit(x, -9, 0) && hit(x, 0, -18), j: !!j && hit(j, -6, 0) && hit(j, 6, 0) }
  })
  console.log(`${name}: button clear of the bar ${before}px, and of the reply strip ${after}px (reply open: ${replyOpen > 0}):`, before !== null && after !== null && before >= 8 && after >= 8 && replyOpen > 0)
  console.log(`${name}: a near miss still lands on the reply's close button and on the jump-down button:`, nearMiss.x && nearMiss.j)
  await b.close()
}
