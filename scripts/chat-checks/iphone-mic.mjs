// The mic on an iPhone (issue #242): its touches land on the phone's own switch, see-through, laid exactly over it
// and carrying the mic's own handlers, so a tap and a slide to cancel or lock tick there (lib/haptics.ts). Android
// and a computer have no such switch.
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
  const r = await p.evaluate(() => {
    const props = (el) => el && el[Object.keys(el).find((k) => k.startsWith('__reactProps'))]
    const mic = document.querySelector('button[aria-label="Record voice note"]')
    const sw = document.querySelector('input[switch][data-mic-switch]')
    const m = mic.getBoundingClientRect()
    const hit = document.elementFromPoint(m.left + m.width / 2, m.top + m.height / 2)
    if (!sw) return { switch: false, hitsMic: mic.contains(hit) }
    const s = sw.getBoundingClientRect()
    const same = ['onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel'].every((k) => typeof props(sw)[k] === 'function' && props(sw)[k] === props(mic)[k])
    return { switch: true, hitsSwitch: hit === sw, overMic: Math.abs(s.left - m.left) < 1 && Math.abs(s.top - m.top) < 1 && Math.abs(s.width - m.width) < 1, sameHandlers: same }
  })
  if (name === 'iPhone') console.log(`iPhone: a touch on the mic lands on the switch over it, with the mic's handlers:`, r.switch && r.hitsSwitch && r.overMic && r.sameHandlers)
  else console.log(`${name}: no switch, a touch lands on the mic:`, !r.switch && r.hitsMic)
  await b.close()
}
