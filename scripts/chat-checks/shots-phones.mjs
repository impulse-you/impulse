import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
// A real Android phone reports an ARM chip; the test browser reports x86 unless told.
const ARM = () => Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
const { chromium, webkit, devices } = require('playwright-core')
const token = CHAT_SESSION
const gid = CHAT_GROUP
const base = CHAT_BASE
const tag = process.argv[2] ?? 'now'
for (const [name, eng, dev, ios] of [['iphone', webkit, devices['iPhone 15'], true], ['android', chromium, devices['Pixel 7'], false]]) {
  const b = await eng.launch()
  for (const scheme of ['light', 'dark']) {
    const ctx = await b.newContext({ ...dev, colorScheme: scheme })
    await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
    await ctx.addInitScript((ios) => { if (ios) { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) } else { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)) } try { localStorage.setItem('impulse:push-asked', '1') } catch {} }, ios)
    const p = await ctx.newPage()
    for (const [what, path] of [['one', '/chat'], ['group', '/chat/' + gid]]) {
      await p.goto(base + path, { waitUntil: 'load' }); await p.waitForTimeout(2200)
      await p.screenshot({ path: `${OUT}/ph-${tag}-${name}-${scheme}-${what}.png` })
    }
    await ctx.close()
  }
  await b.close()
}
