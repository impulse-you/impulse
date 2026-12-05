// Every control that can be clicked shows the hand, on every page of the app (issue #242): Tailwind v4 and the
// latest shadcn stopped giving buttons a pointer, and styles.css puts it back. Prints any control that lacks it.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
let bad = 0
for (const path of ['/chat', '/settings', '/vault', '/connections']) {
  await p.goto(CHAT_BASE + path, { waitUntil: 'networkidle' }); await p.waitForTimeout(500)
  const missing = await p.evaluate(() => [...document.querySelectorAll('button, a[href], summary, select, [role=button], [role=tab], [role=menuitem], [role=switch], [role=checkbox]')]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.matches(':disabled, [aria-disabled=true]') })
    .filter((e) => getComputedStyle(e).cursor !== 'pointer')
    .map((e) => `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 30)}"`))
  bad += missing.length
  console.log(`${path}: every clickable control shows the hand: ${missing.length === 0}${missing.length ? ' | without: ' + missing.slice(0, 6).join('; ') : ''}`)
}
await b.close()
process.exit(bad ? 1 : 0)
