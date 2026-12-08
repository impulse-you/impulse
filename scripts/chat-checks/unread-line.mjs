// The "new messages" line in a chat: drawn in neutral ink, like the day's chip (the owner did not want red,
// 2026-12-08), and gone when the app is put away and brought back, as WhatsApp's is: what was on screen was read.
// iPhone (WebKit), Android (Chromium) and a computer (Chromium).
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const require = createRequire(import.meta.url)
const { chromium, webkit, devices } = require('playwright-core')
const base = CHAT_BASE
for (const [name, eng, dev, app] of [['iPhone', webkit, devices['iPhone 15'], true], ['Android', chromium, devices['Pixel 7'], true], ['Computer', chromium, { viewport: { width: 1440, height: 900 } }, false]]) {
  const b = await eng.launch()
  const ctx = await b.newContext({ ...dev })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(({ app, gid }) => {
    if (app) Object.defineProperty(navigator, 'standalone', { get: () => true })
    if (app) {
      const real = window.matchMedia.bind(window)
      window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    }
    try {
      localStorage.setItem('impulse:push-asked', '1')
      // Read up to long ago, once: everything since is new on the first open.
      if (!sessionStorage.getItem('check:marked')) {
        localStorage.setItem('impulse:chat-read:' + gid, '2000-01-01T00:00:00.000Z')
        sessionStorage.setItem('check:marked', '1')
      }
    } catch {}
  }, { app, gid: CHAT_GROUP })
  const p = await ctx.newPage()
  await p.goto(base + '/chat/' + CHAT_GROUP, { waitUntil: 'load' })
  const line = p.locator(`#unread-${CHAT_GROUP}`)
  const shown = await line.waitFor({ timeout: 8000 }).then(() => true, () => false)
  const look = shown ? await line.evaluate((el) => {
    const c = getComputedStyle(el).color.match(/\d+(\.\d+)?/g).map(Number)
    return { color: getComputedStyle(el).color, reddish: c[0] - Math.max(c[1], c[2]) > 40 }
  }) : undefined
  console.log(`${name}: the new messages line shows on opening, in neutral ink (${look?.color}):`, shown && !!look && !look.reddish)
  // Put away and brought back.
  await p.evaluate(() => {
    for (const v of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })
      document.dispatchEvent(new Event('visibilitychange'))
    }
  })
  await p.waitForTimeout(500)
  console.log(`${name}: put away and brought back, the line is gone:`, (await line.count()) === 0)
  await b.close()
}
