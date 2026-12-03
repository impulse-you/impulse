// Opening "+" and closing it by a tap outside leaves the conversation where it was: at the bottom, the last message
// whole above the bar (the owner's screen recording, 2026-12-04: it scrolled up and hid part of the last message).
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, devices } = require('playwright-core')
const b = await webkit.launch()
const ctx = await b.newContext({ ...devices['iPhone 15'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' })
  Object.defineProperty(navigator, 'standalone', { get: () => true })
  try { localStorage.setItem('impulse:push-asked', '1'); localStorage.setItem('impulse:keyboard-height', '336') } catch {}
})
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1500)
const gap = () => p.evaluate(() => { const s = window.__scroller(); return Math.round(s.scrollHeight - s.scrollTop - s.clientHeight) })
await p.evaluate(() => { window.__scroller = () => { let e = document.querySelector('[id^="m-"]'); while (e && !(getComputedStyle(e).overflowY === 'auto' || getComputedStyle(e).overflowY === 'scroll')) e = e.parentElement; return e } })
const before = await gap()
await p.getByRole('button', { name: 'Attach' }).first().tap(); await p.waitForTimeout(700)
const open = await gap()
// A tap on the conversation, above the panel.
await p.touchscreen.tap(200, 300); await p.waitForTimeout(900)
const after = await gap()
console.log(`"+" opened and closed by a tap outside: still at the bottom (${before}, open ${open}, after ${after} from the bottom):`, before <= 2 && after <= 2)
await b.close()
