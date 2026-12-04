// The hover arrow on a computer sits where WhatsApp Web's does (issue #242; the owner's WhatsApp Web, measured
// 2026-12-04): 24 by 18, 5 from the message's right edge and 7 from its top, over a fade in the message's colour, and
// never over a sender's name. Like WhatsApp's it may fade the end of the first line under it. Every message in every
// chat, light theme.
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
      const block = arrow.parentElement.getBoundingClientRect()
      const off = [Math.round(block.right - a.right), Math.round(a.top - block.top), Math.round(a.width), Math.round(a.height)]
      if (off.join() !== '5,7,24,18') out.push(`arrow at ${off.join(',')} (right, top, width, height; want 5,7,24,18) on "${msg.textContent.slice(0, 30)}"`)
      if (!arrow.previousElementSibling?.style.background.includes('radial-gradient')) out.push(`no fade behind the arrow on "${msg.textContent.slice(0, 30)}"`)
      const name = msg.querySelector('[data-bubble] span.truncate.font-semibold')
      for (const g of name ? [...name.getClientRects()] : []) if (g.right > a.left && g.left < a.right && g.bottom > a.top && g.top < a.bottom) out.push(`the name "${name.textContent}" under the arrow`)
    }
    return { n, out }
  })
  console.log(`${id === 'impulse' ? 'Impulse' : 'group'}: arrows on ${faults.n} messages, all in WhatsApp Web's place: ${faults.out.length === 0}`)
  for (const f of faults.out) console.log('   ' + f)
}
await b.close()
