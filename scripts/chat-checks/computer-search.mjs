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
await p.getByRole('button', { name: 'Search', exact: true }).click(); await p.waitForTimeout(300)
const panel = p.getByRole('complementary', { name: 'Search messages' })
console.log('search docks on the right:', await panel.isVisible())
await panel.getByLabel('Search the conversation').fill('flight'); await p.waitForTimeout(400)
const results = panel.getByRole('list').getByRole('button')
console.log('results:', await results.count(), '|', (await results.first().innerText()).replace(/\n/g, ' | '))
await results.first().click(); await p.waitForTimeout(900)
console.log('the message is in view:', await p.locator('.chat-msg').filter({ hasText: 'Your flight 6E512' }).last().isVisible())
await p.screenshot({ path: `${OUT}/desk-search.png` })
await p.keyboard.press('Escape'); await p.waitForTimeout(300)
console.log('Esc closes it:', !(await panel.isVisible().catch(() => false)))
await b.close()
