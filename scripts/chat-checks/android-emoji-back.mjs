// An installed Android app (display-mode standalone), opened fresh: from "/" and straight onto a chat (a
// notification, or Android restoring the app where it was). Back must reach the Chats list, not leave.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
// A real Android phone reports an ARM chip; the test browser reports x86 unless told.
const ARM = () => Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
const { chromium, devices } = require('playwright-core')
const token = CHAT_SESSION
const base = CHAT_BASE
const b = await chromium.launch()
// With the emoji panel open in the keyboard's place, Android's Back closes the panel and stays in the chat, as it
// does the keyboard (the owner, 2026-12-05: it left for the list).
const ctx = await b.newContext({ ...devices['Pixel 7'] })
await ctx.addInitScript(ARM)
await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  const real = window.matchMedia.bind(window)
  window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
})
const p = await ctx.newPage()
await p.goto(base + '/', { waitUntil: 'load' }); await p.waitForTimeout(2000)
await p.getByRole('button', { name: /^Emoji/ }).first().tap(); await p.waitForTimeout(800)
const open = await p.evaluate(() => !!document.querySelector('.chat [role="listbox"], .chat .grid.grid-cols-8'))
// Android's Back, as Chrome delivers it: a close request (Esc in the test browser).
await p.keyboard.press('Escape'); await p.waitForTimeout(900)
const where = new URL(p.url()).pathname
const closed = !(await p.evaluate(() => !!document.querySelector('.chat .grid.grid-cols-8')))
console.log(`emoji open (${open}), then Android's Back: the panel closes and the chat stays (${where}):`, open && closed && where.startsWith('/chat') && where !== '/chats')
await ctx.close()
await b.close()
