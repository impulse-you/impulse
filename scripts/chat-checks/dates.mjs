// Dates and times in a message are underlined, as WhatsApp's, and a tap offers Add to calendar, Ask Impulse to add it
// and Copy (the owner's screenshot, 2026-12-04). The calendar file it hands over is checked as well.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
const { webkit, devices } = require('playwright-core')
const b = await webkit.launch()
const ctx = await b.newContext({ ...devices['iPhone 15'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' })
  Object.defineProperty(navigator, 'standalone', { get: () => true })
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
})
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
const dates = p.locator('[data-bubble] span[role="button"].underline')
const n = await dates.count()
const words = await dates.allTextContents()
console.log(`dates and times underlined in messages (${n}: ${words.slice(0, 6).join(', ')}):`, n > 0)
const time = p.locator('[data-bubble] span[role="button"].underline', { hasText: '9:25' }).first()
await time.scrollIntoViewIfNeeded(); await time.tap(); await p.waitForTimeout(500)
const sheet = p.getByRole('dialog', { name: /9:25/ })
const choices = (await sheet.getByRole('button').allTextContents()).map((t) => t.trim()).filter(Boolean)
await p.screenshot({ path: `${OUT}/dates-sheet.png` })
console.log(`a tap on "9:25" opens its sheet (${choices.join(', ')}):`, (await sheet.count()) === 1 && ['Add to calendar', 'Ask Impulse to add it', 'Copy'].every((c) => choices.includes(c)))
const ics = await p.evaluate(async () => (await fetch('/api/chat/event.ics?t=Flight&s=2026-12-04T03:55:00.000Z')).text())
console.log('its calendar file is an event at that time:', /BEGIN:VEVENT[\s\S]*DTSTART:20261204T035500Z[\s\S]*END:VEVENT/.test(ics))
await b.close()
