import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
const { chromium, webkit, devices } = require('playwright-core')
const token = CHAT_SESSION
const base = CHAT_BASE
const tag = process.argv[2] ?? 'now'
const app = (ios) => {
  if (ios) { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }
  else { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)) }
  try { localStorage.setItem('impulse:push-asked', '1'); localStorage.setItem('impulse:draft:impulse', 'Also book a cab for 6') } catch {}
}
for (const [name, eng, dev, ios] of [['iphone', webkit, devices['iPhone 15'], true], ['android', chromium, devices['Pixel 7'], false]]) {
  const b = await eng.launch()
  for (const scheme of ['light', 'dark']) {
    const ctx = await b.newContext({ ...dev, colorScheme: scheme })
    await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
    await ctx.addInitScript(app, ios)
    const p = await ctx.newPage()
    await p.goto(base + '/chats', { waitUntil: 'load' }); await p.waitForTimeout(2000)
    await p.screenshot({ path: `${OUT}/ls-${tag}-${name}-${scheme}.png` })
    await ctx.close()
  }
  await b.close()
}
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1420, height: 910 }, colorScheme: 'light' })
await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
const row = p.locator('li[data-id]').nth(1)
await row.hover(); await p.waitForTimeout(500)
await row.getByRole('button', { name: /chat options/ }).click(); await p.waitForTimeout(400)
console.log('row menu:', (await p.getByRole('menu').innerText()).replace(/\n/g, ' | '))
await p.screenshot({ path: `${OUT}/ls-${tag}-desk.png` })
await b.close()
