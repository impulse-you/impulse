import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const token = CHAT_SESSION
const base = CHAT_BASE
const tag = process.argv[2] ?? 'now'
const b = await chromium.launch()
for (const scheme of ['dark', 'light']) {
  const ctx = await b.newContext({ viewport: { width: 1420, height: 910 }, colorScheme: scheme, deviceScaleFactor: 2 })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2500)
  await p.screenshot({ path: `${OUT}/desk-${tag}-${scheme}.png` })
  await ctx.close()
}
await b.close()
