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
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1'); localStorage.removeItem('impulse:draft:impulse') } catch {} })
const p = await ctx.newPage()
await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
await p.locator('[role=log]').click({ position: { x: 300, y: 300 } })
await p.keyboard.press('Control+Alt+Shift+F'); await p.waitForTimeout(300)
console.log('Ctrl+Alt+Shift+F opens search:', await p.getByLabel('Search the conversation').isVisible())
await p.keyboard.press('Escape'); await p.waitForTimeout(300)
console.log('Esc closes it:', !(await p.getByLabel('Search the conversation').isVisible().catch(() => false)))
await p.locator('[role=log]').click({ position: { x: 300, y: 300 } })
await p.keyboard.type('hi'); await p.waitForTimeout(200)
console.log('typing anywhere starts a message:', JSON.stringify(await p.locator('textarea[aria-label=Message]').inputValue()))
await p.locator('textarea[aria-label=Message]').fill('')
await p.locator('[role=log]').click({ position: { x: 300, y: 300 } })
await p.keyboard.press('Control+Alt+E'); await p.waitForTimeout(300)
console.log('Ctrl+Alt+E opens emoji:', await p.getByRole('listbox', { name: 'Emoji' }).isVisible())
await p.keyboard.press('Control+Alt+N'); await p.waitForTimeout(400)
console.log('Ctrl+Alt+N opens New group:', await p.getByRole('dialog').filter({ hasText: /group/i }).count())
await b.close()
