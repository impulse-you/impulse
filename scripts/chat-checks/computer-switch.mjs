// On a computer, opening another chat from the list while the docked search is open in this one lands on that chat
// and stays there. Closing a panel takes its history step back out, but one closed by going to another page must
// not: that step back took the person back to the chat they had left (review of PR #243, 2026-12-04).
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1416, height: 936 } })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(`${CHAT_BASE}/chat/${CHAT_GROUP}`, { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
await p.keyboard.press('Control+Alt+Shift+F'); await p.waitForTimeout(800)
await p.locator('a[href="/chat"]').first().click(); await p.waitForTimeout(1500)
const at = new URL(p.url()).pathname
console.log(`search open in a group, then Impulse from the list: on Impulse's chat and still there (${at}):`, at === '/chat')
await b.close()
