// At the moment the chat is pushed over the list on launch, is the list on screen with its chats?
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
for (const [name, eng, dev, ios] of [['iphone', webkit, devices['iPhone 15'], true], ['android', chromium, devices['Pixel 7'], false]]) {
  const b = await eng.launch()
  const ctx = await b.newContext({ ...dev })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript((ios) => {
    if (ios) { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
    window.__pushes = []
    const push = history.pushState.bind(history)
    history.pushState = (s, t, u) => {
      const row = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent === 'Goa trip')
      const r = row?.getBoundingClientRect()
      window.__pushes.push({ t: Math.round(performance.now()), rows: document.querySelectorAll('li[data-id]').length, to: String(u), listRowVisible: !!r && r.width > 0 && r.top < innerHeight, at: location.pathname })
      return push(s, t, u)
    }
  }, ios)
  for (const [label, start] of [['first open, from /', '/'], ['again, from /', '/'], ['from a notification', '/chat/' + gid]]) {
    const p = await ctx.newPage()
    await p.evaluate?.(() => 0).catch(() => {})
    await p.goto(base + start, { waitUntil: 'load' }); await p.waitForTimeout(2200)
    const pushes = await p.evaluate(() => window.__pushes)
    const shown = new URL(p.url()).pathname + ' len ' + (await p.evaluate(() => history.length))
    await p.goBack({ timeout: 3000 }).catch(() => {}); await p.waitForTimeout(800)
    console.log(`${name} ${label}: showing ${shown}; chat pushed over ${JSON.stringify(pushes[0] ?? null)}; Back -> ${new URL(p.url()).pathname}`)
    await p.close()
  }
  await ctx.close(); await b.close()
}
