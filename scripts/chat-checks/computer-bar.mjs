// The message bar on a computer (issue #242): "+", emoji, the field and the mic or Send all centred on the bar's
// own middle, and the mic the same size as Send, empty and while typing.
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
const field = p.locator('textarea[aria-label=Message]')
const measure = () => field.evaluate((f) => {
  const bar = f.closest('[data-bar]')
  const mid = (e) => { const r = e.getBoundingClientRect(); return { mid: r.top + r.height / 2, h: r.height } }
  const m = mid(bar)
  return [['field', mid(f)], ...[...bar.querySelectorAll('button')].map((x) => [x.getAttribute('aria-label'), mid(x)])].map(([n, v]) => ({ n, off: Math.round((v.mid - m.mid) * 10) / 10, h: v.h }))
})
const empty = await measure()
await field.fill('Hello there')
const typed = await measure()
await field.fill('')
const off = (list) => list.filter((x) => Math.abs(x.off) > 0.5).map((x) => `${x.n} ${x.off}px`)
console.log('empty, everything centred:', off(empty).length === 0, off(empty).join(', '))
console.log('typing, everything centred:', off(typed).length === 0, off(typed).join(', '))
const mic = empty.find((x) => x.n === 'Record voice note')?.h, send = typed.find((x) => x.n === 'Send')?.h
console.log(`mic ${mic}px and Send ${send}px the same size:`, mic === send)
await b.close()
