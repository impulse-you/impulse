// All the reactions, opened with "+" over a message held near the top of the screen (the owner's recording on Android,
// 2026-12-05): they grew upwards and off the screen. The full set now comes down to stay on screen, in front of the
// lifted message: every emoji in it is inside the screen and is what a finger would reach at its centre.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const MENU = '[role=dialog][aria-label="Message actions"]'
for (const [name, engine, device, setup] of [['iPhone', webkit, devices['iPhone 15'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }], ['Android', chromium, devices['Pixel 7'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)) }]]) {
  const b = await engine.launch()
  const ctx = await b.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(setup)
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  // The earliest message from Impulse with words, which has a screen of messages after it: scrolled to the very top.
  const top = await p.evaluate(async () => {
    const el = [...document.querySelectorAll('[data-swipe]')].find((e) => e.querySelector('.chat-msg:not(.flex-row-reverse) [data-bubble]')?.textContent.trim().length > 20)
    if (!el) return null
    el.scrollIntoView({ block: 'start' }); await new Promise((r) => setTimeout(r, 500))
    const r = el.getBoundingClientRect()
    const o = { pointerType: 'touch', pointerId: 1, clientX: r.left + 60, clientY: r.top + 20, bubbles: true, cancelable: true, isPrimary: true }
    el.dispatchEvent(new PointerEvent('pointerdown', o)); await new Promise((r) => setTimeout(r, 650)); el.dispatchEvent(new PointerEvent('pointerup', o))
    return r.top
  })
  await p.locator(`${MENU} [aria-label="More reactions"]`).waitFor(); await p.waitForTimeout(900)
  const quick = await p.locator(`${MENU} [aria-label^="React "], ${MENU} [aria-label^="Remove "]`).count()
  console.log(`${name}: a message at the top of the screen is held (its top ${top === null ? '-' : Math.round(top)} px down, ${quick} quick reactions):`, top !== null && top < 150 && quick === 7)
  await p.locator(`${MENU} [aria-label="More reactions"]`).click(); await p.waitForTimeout(900)
  const r = await p.evaluate((sel) => {
    const all = [...document.querySelectorAll(`${sel} [aria-label^="React "], ${sel} [aria-label^="Remove "]`)]
    const inside = all.filter((e) => { const q = e.getBoundingClientRect(); return q.width > 0 && q.top >= 0 && q.left >= 0 && q.bottom <= innerHeight && q.right <= innerWidth })
    const front = all.filter((e) => { const q = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2)) })
    const box = all[0]?.closest('[class*="max-h"]')?.getBoundingClientRect()
    return { n: all.length, inside: inside.length, front: front.length, plus: !!document.querySelector(`${sel} [aria-label="More reactions"]`), boxTop: box ? Math.round(box.top) : -1 }
  }, MENU)
  console.log(`${name}: "+" opens the full set (${r.n} emoji):`, r.n > 7 && !r.plus)
  console.log(`${name}: every one is inside the screen (${r.inside} of ${r.n}, the set's top ${r.boxTop} px down):`, r.n > 7 && r.inside === r.n && r.boxTop >= 0)
  console.log(`${name}: every one is in front at its centre (${r.front} of ${r.n}):`, r.n > 7 && r.front === r.n)
  await p.keyboard.press('Escape'); await p.waitForTimeout(400)
  await b.close()
}
