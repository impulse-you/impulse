// A link card's picture and panel never run past their message (the owner's screenshot, 2026-12-04): a message is at
// most 85% of its row, less with the forward button beside it, and its card once took its width from the screen.
// Narrows a message with a wide card to 291 pixels, as on his iPhone, and measures.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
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
const r = await p.evaluate(async () => {
  // A link card is a link out with a picture in it.
  const cards = [...document.querySelectorAll('[data-bubble] a[target="_blank"]')].filter((a) => a.querySelector('img'))
  const out = []
  for (const card of cards) {
    const bub = card.closest('[data-bubble]')
    bub.style.maxWidth = '291px'
    await new Promise((r) => requestAnimationFrame(r))
    const c = card.getBoundingClientRect(), m = bub.firstElementChild.getBoundingClientRect()
    out.push(c.left >= m.left - 0.5 && c.right <= m.right + 0.5 ? 'inside' : `${Math.round(c.right - m.right)}px past`)
    // And as a card alone, with no words under it (a message that is only a link).
    bub.querySelectorAll('p').forEach((x) => x.remove())
    await new Promise((r) => requestAnimationFrame(r))
    const c2 = card.getBoundingClientRect(), m2 = bub.firstElementChild.getBoundingClientRect()
    out.push(c2.left >= m2.left - 0.5 && c2.right <= m2.right + 0.5 ? 'alone inside' : `alone ${Math.round(c2.right - m2.right)}px past`)
  }
  return out
})
console.log(`link cards stay inside a narrow message (${r.join(', ')}):`, r.length > 0 && r.every((x) => x.endsWith('inside')))
await b.close()
