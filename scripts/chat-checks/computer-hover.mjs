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
const ctx = await b.newContext({ viewport: { width: 1420, height: 910 }, colorScheme: 'light', deviceScaleFactor: 1 })
await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2200)
const msg = p.locator('.chat-msg').filter({ hasText: 'Your flight 6E512' }).last()
await msg.hover(); await p.waitForTimeout(500)
const arrow = msg.getByRole('button', { name: 'Message actions' })
console.log('arrow shows on hover:', await arrow.evaluate((e) => getComputedStyle(e).opacity))
await p.screenshot({ path: `${OUT}/dh-hover.png` })
await arrow.click(); await p.waitForTimeout(400)
const card = p.getByRole('dialog', { name: 'Message actions' })
console.log('actions card:', await card.isVisible(), (await card.innerText()).replace(/\n/g, ' | '))
console.log('cursor on Reply:', await card.getByRole('button', { name: 'Reply' }).evaluate((e) => getComputedStyle(e).cursor))
await p.screenshot({ path: `${OUT}/dh-card.png` })
await p.keyboard.press('Escape'); await p.waitForTimeout(300)
console.log('closed by Esc:', !(await card.isVisible().catch(() => false)))
// A 🙏 left by an earlier run is taken back first, so the reaction below is a new one.
await msg.hover(); await p.waitForTimeout(400)
await msg.getByRole('button', { name: 'React', exact: true }).click(); await p.waitForTimeout(300)
const left = p.getByRole('dialog', { name: 'React' }).getByRole('button', { name: 'Remove 🙏' })
if (await left.count()) {
  await left.click(); await p.waitForTimeout(3000)
  await msg.hover(); await p.waitForTimeout(400)
  await msg.getByRole('button', { name: 'React', exact: true }).click(); await p.waitForTimeout(300)
}
await p.getByRole('dialog', { name: 'React' }).getByRole('button', { name: 'React 🙏' }).click(); await p.waitForTimeout(3000)
console.log('reaction landed:', await msg.getByLabel(/^Reactions:.*🙏/).count())
await p.screenshot({ path: `${OUT}/dh-react.png` })
await b.close()
