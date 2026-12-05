// An iPhone's swipe back from the screen's edge slides the screen itself; the page must not slide it again, or the
// screen flickers (the owner, 2026-12-04). A slow swipe, held at the edge for longer than the allowance from its
// start, used to get the page's slide as well. The page's slides are view transitions: this counts them.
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
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  // Counts the page's own slides, and lets each one finish at once.
  window.__slides = 0
  document.startViewTransition = (o) => {
    window.__slides++
    const run = typeof o === 'function' ? o : o?.update
    const done = Promise.resolve(run?.())
    return { finished: done, ready: done, updateCallbackDone: done, skipTransition() {}, types: new Set() }
  }
})
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chats', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
await p.getByText('Impulse', { exact: true }).first().click(); await p.waitForTimeout(1200)
const opened = await p.evaluate(() => window.__slides)
const touch = (type, x) => p.evaluate(({ type, x }) => { const e = new Event(type, { bubbles: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: 400, identifier: 7 }] }); window.dispatchEvent(e) }, { type, x })
// A slow swipe back: down at the edge, held for a second and a half, across, lifted, and the phone goes back.
await touch('touchstart', 8)
await p.waitForTimeout(1500)
await touch('touchmove', 300)
await touch('touchend', 300)
const before = await p.evaluate(() => window.__slides)
await p.evaluate(() => history.back()); await p.waitForTimeout(800)
const after = await p.evaluate(() => window.__slides)
console.log(`opening a chat from the list slides it in (${opened}):`, opened > 0)
console.log(`a slow swipe back from the edge: the page adds no slide of its own (${after - before}), on the list again:`, after === before && new URL(p.url()).pathname === '/chats')
// And forward again from the right edge, iOS's swipe forward, which slides the screen itself too (the owner's
// recording, 2026-12-04: the chat slid in twice).
await p.waitForTimeout(1000)
await touch('touchstart', 385)
await touch('touchmove', 100)
await touch('touchend', 100)
const fwdBefore = await p.evaluate(() => window.__slides)
await p.evaluate(() => history.forward()); await p.waitForTimeout(800)
const fwdAfter = await p.evaluate(() => window.__slides)
console.log(`a swipe forward from the right edge: the page adds no slide of its own (${fwdAfter - fwdBefore}), in the chat again:`, fwdAfter === fwdBefore && /^\/chat(\/|$)/.test(new URL(p.url()).pathname))
// A plain tap near the right edge (a row's time or unread count) is not the phone's swipe: the chat slides in as usual.
await p.evaluate(() => history.back()); await p.waitForTimeout(1200)
const tapBefore = await p.evaluate(() => window.__slides)
await touch('touchstart', 385)
await touch('touchend', 385)
await p.getByText('Impulse', { exact: true }).first().click(); await p.waitForTimeout(1200)
const tapAfter = await p.evaluate(() => window.__slides)
console.log(`a tap near the right edge then opening a chat: it slides in (${tapAfter - tapBefore}):`, tapAfter - tapBefore === 1)
await b.close()
