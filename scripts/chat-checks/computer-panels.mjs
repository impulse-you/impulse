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
for (const scheme of ['light', 'dark']) {
  const ctx = await b.newContext({ viewport: { width: 1420, height: 910 }, colorScheme: scheme })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
  await p.screenshot({ path: `${OUT}/dp-${scheme}-chat.png` })
  await p.getByRole('button', { name: /open info/ }).click(); await p.waitForTimeout(600)
  console.log(scheme, 'panel docked:', await p.getByRole('complementary', { name: 'Contact info' }).isVisible())
  await p.screenshot({ path: `${OUT}/dp-${scheme}-info.png` })
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  console.log(scheme, 'closed by Esc:', !(await p.getByRole('complementary', { name: 'Contact info' }).isVisible().catch(() => false)))
  await ctx.close()
}
await b.close()
