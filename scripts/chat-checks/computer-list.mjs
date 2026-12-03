// Chat rows on a computer stand apart (issue #242): a hovered row's highlight never runs into the open chat's.
// Measures the drawn highlight of each row and the gap to the next one, with the second row hovered.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1000)
await p.locator('li[data-id]').nth(1).hover(); await p.waitForTimeout(300)
const gaps = await p.evaluate(() => [...document.querySelectorAll('li[data-id]')].map((li) => {
  // The highlight is the first element in the row with a background colour of its own.
  const lit = [li, ...li.querySelectorAll('*')].find((e) => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)')
  const r = (lit ?? li).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, lit: !!lit }
}).map((r, i, all) => (i ? Math.round(r.top - all[i - 1].bottom) : null)).slice(1))
console.log('gaps between rows:', gaps.join(', '))
console.log('the open and the hovered row stand apart:', gaps.every((g) => g >= 2))
await b.close()
