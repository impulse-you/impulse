// Android: a press slid to the bin, or let go, before the microphone has opened (review of PR #243: slid to the bin,
// it went on recording unseen, and the next held press sent it). The microphone that opens after such a press is
// closed again at once. A quick tap still records, on the locked bar. The fake microphone is made slow to open
// (0.8 s), so each press ends before it is ready, and slid to the bin it opens while the bin is still on screen.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
const ctx = await b.newContext({ ...devices['Pixel 7'], permissions: ['microphone'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
  const real = window.matchMedia.bind(window)
  window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
  const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  window.__streams = []
  navigator.mediaDevices.getUserMedia = async (c) => { await new Promise((r) => setTimeout(r, 800)); const s = await open(c); window.__streams.push(s); return s }
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
})
const p = await ctx.newPage()
// A note that would be sent is counted and kept out of the preview's chat.
let sent = 0
await p.route(/\/api\/chat\/upload/, (r) => (sent++, r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Not in this check."}' })))
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2500)
const cdp = await ctx.newCDPSession(p)
const mic = async () => { const r = await p.locator('button[aria-label="Record voice note"]').boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
const touch = (type, pt) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pt ? [pt] : [] })
const live = () => p.evaluate(() => window.__streams.filter((s) => s.getTracks().some((t) => t.readyState === 'live')).length)
const bar = async () => (await p.getByRole('button', { name: /^(Pause recording|Delete recording|Send voice note)$/ }).count()) > 0
// Slid to the bin before the microphone opened.
let o = await mic()
await touch('touchStart', o); await p.waitForTimeout(100)
for (const dx of [-20, -60, -100, -140]) (await touch('touchMove', { x: o.x + dx, y: o.y }), await p.waitForTimeout(40))
await touch('touchEnd'); await p.waitForTimeout(2500)
console.log('slid to the bin early: the microphone that opens after is closed, and no bar shows:', (await p.evaluate(() => window.__streams.length)) === 1 && (await live()) === 0 && !(await bar()))
// Held, then let go before the microphone opened.
o = await mic()
await touch('touchStart', o); await p.waitForTimeout(450)
await touch('touchEnd'); await p.waitForTimeout(2500)
console.log('let go early: the microphone that opens after is closed, and nothing is sent:', (await p.evaluate(() => window.__streams.length)) === 2 && (await live()) === 0 && !(await bar()) && sent === 0, sent ? `(${sent} note sent)` : '')
// A quick tap: the locked bar at once, and it records once the microphone opens.
o = await mic()
await touch('touchStart', o); await p.waitForTimeout(120)
await touch('touchEnd'); await p.waitForTimeout(2500)
console.log('a tap still records on the locked bar:', (await live()) === 1 && (await bar()))
await p.getByRole('button', { name: 'Delete recording' }).tap(); await p.waitForTimeout(800)
console.log('and Delete closes the microphone, sending nothing:', (await live()) === 0 && sent === 0)
await b.close()
