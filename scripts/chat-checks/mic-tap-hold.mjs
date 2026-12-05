// A tap on the mic goes straight to the locked bar, never showing the held one; only a real hold shows "Slide to
// cancel" (the owner, 2026-12-05: a tap flashed the held bar first, on Android and on an iPhone). Android, real touches.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
const ctx = await b.newContext({ ...devices['Pixel 7'], permissions: ['microphone'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)); try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2500)
// Watch for "Slide to cancel" ever appearing.
await p.evaluate(() => { window.__held = false; new MutationObserver(() => { if (document.body.textContent.includes('Slide to cancel')) window.__held = true }).observe(document.body, { subtree: true, childList: true, characterData: true }) })
const cdp = await ctx.newCDPSession(p)
const at = async () => { const r = await p.locator('button[aria-label="Record voice note"]').boundingBox(); return [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] }
let pt = await at()
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt }); await p.waitForTimeout(150)
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(1200)
const tapHeld = await p.evaluate(() => window.__held)
const locked = (await p.getByRole('button', { name: 'Pause recording' }).count()) > 0
console.log('a tap goes straight to the locked bar, never the held one:', locked && !tapHeld)
await p.getByRole('button', { name: 'Delete recording' }).tap(); await p.waitForTimeout(1500)
pt = await at()
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt }); await p.waitForTimeout(700)
const held = (await p.getByText('Slide to cancel').count()) > 0
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(800)
console.log('a hold shows the held bar:', held)
await b.close()
