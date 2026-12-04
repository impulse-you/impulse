// A tap on a chat row's picture or name opens the chat, never the swipe actions hidden under the row (the owner,
// 2026-12-05: the picture marked the chat unread and the name pinned it). iPhone, WebKit.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, devices } = require('playwright-core')
const b = await webkit.launch(); const ctx = await b.newContext({ ...devices['iPhone 15'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }); try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage(); await p.goto(CHAT_BASE + '/chats', { waitUntil: 'load' }); await p.waitForTimeout(2000)
const hits = await p.evaluate(() => {
  const row = document.querySelector('.chat a[href*="/chat"]'); const r = row.getBoundingClientRect()
  const hit = (x, y) => { const e = document.elementFromPoint(x, y); return e?.closest('button') ? 'action' : e?.closest('a') ? 'row' : 'other' }
  return [hit(r.left + 30, r.top + r.height / 2), hit(r.left + 110, r.top + 18), hit(r.right - 30, r.top + r.height / 2)]
})
console.log('iphone: a tap on a row\'s picture, name or time lands on the row, not a hidden action:', hits.every((h) => h === 'row'), hits.join(' '))
await b.close()
