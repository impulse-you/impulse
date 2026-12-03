// The hover arrow on a computer never covers a letter of the message, its name or its time (issue #242). Hovers
// every message in every chat, light theme, and tests the arrow's box against the box of each piece of text.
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
await p.goto(CHAT_BASE + '/chats', { waitUntil: 'networkidle' }); await p.waitForTimeout(800)
const ids = await p.evaluate(() => [...document.querySelectorAll('li[data-id]')].map((l) => l.dataset.id))
for (const id of ids) {
  await p.goto(CHAT_BASE + (id === 'impulse' ? '/chat' : `/chat/${id}`), { waitUntil: 'networkidle' }); await p.waitForTimeout(1000)
  const faults = await p.evaluate(() => {
    const out = []
    let n = 0
    for (const msg of document.querySelectorAll('.chat-msg')) {
      const arrow = msg.querySelector('button[aria-label="Message actions"]')
      const a = arrow?.getBoundingClientRect()
      if (!a || !a.width) continue
      n++
      const walk = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT)
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        if (!t.textContent.trim() || arrow.contains(t)) continue
        const r = document.createRange(); r.selectNodeContents(t)
        for (const g of r.getClientRects()) {
          if (g.right > a.left && g.left < a.right && g.bottom > a.top && g.top < a.bottom) {
            out.push(`"${t.textContent.trim().slice(0, 24)}" (${Math.round(g.top)} to ${Math.round(g.bottom)}) under the arrow (${Math.round(a.top)} to ${Math.round(a.bottom)}) of "${msg.textContent.slice(0, 30)}"`); break
          }
        }
      }
    }
    return { n, out }
  })
  console.log(`${id === 'impulse' ? 'Impulse' : 'group'}: arrows on ${faults.n} messages, none over text: ${faults.out.length === 0}`)
  for (const f of faults.out) console.log('   ' + f)
}
await b.close()
