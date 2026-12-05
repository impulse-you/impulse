// On a computer Esc closes Archived, as WhatsApp Web's (review of PR #243). The group is archived for the check and
// put back after it.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1420, height: 910 } })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(1500)
const state = (archive) => p.evaluate(async ([thread, archive]) => (await fetch('/api/chat/state', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ thread, archive }) })).ok, [CHAT_GROUP, archive])
await state(true)
await p.reload({ waitUntil: 'load' }); await p.waitForTimeout(1800)
try {
  await p.getByRole('button', { name: /^Archived/ }).first().click(); await p.waitForTimeout(500)
  const open = (await p.getByRole('button', { name: 'Back to chats' }).count()) > 0
  await p.keyboard.press('Escape'); await p.waitForTimeout(500)
  const closed = (await p.getByRole('button', { name: 'Back to chats' }).count()) === 0
  console.log('computer: Esc closes Archived:', open && closed)
} finally {
  await state(false)
}
await b.close()
