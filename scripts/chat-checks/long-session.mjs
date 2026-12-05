import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const token = CHAT_SESSION
const base = CHAT_BASE
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1420, height: 910 } })
await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
const log = p.locator('[role=log]')
// Load older pages until more than 320 are loaded.
for (let i = 0; i < 9; i++) { await log.evaluate((s) => (s.scrollTop = 0)); await p.waitForTimeout(900) }
const loaded = await p.locator('.chat-msg').count()
console.log('drawn after loading older pages:', loaded)
if (loaded <= 320) {
  console.log('long session: skipped, the chat has too few messages (needs more than 320 loaded)')
  await b.close()
  process.exit(0)
}
// Back to the newest: at most 300 are drawn.
await log.evaluate((s) => (s.scrollTop = s.scrollHeight)); await p.waitForTimeout(800)
console.log('drawn at the newest:', await p.locator('.chat-msg').count())
// Scroll up a little: everything comes back, and what was on screen stays put.
const mark = p.locator('.chat-msg').nth(-12)
const before = await mark.evaluate((e) => e.getBoundingClientRect().top)
const id = await mark.evaluate((e) => e.closest('[id^=m-]')?.id)
await log.evaluate((s) => (s.scrollTop -= 300)); await p.waitForTimeout(800)
const after = await p.locator('#' + id).evaluate((e) => e.getBoundingClientRect().top)
console.log('drawn after scrolling up:', await p.locator('.chat-msg').count(), '| the same message moved by', Math.round(after - before), 'px (scrolled 300)')
await b.close()
