// On a computer, a message found from the list's search goes to that message in the chat already open beside the
// list, as a starred one does: picking it used to change nothing, since the open chat only looks for a found message
// when it opens. An older message of Impulse's own chat is searched for by its own words.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const inView = (p, id) => p.evaluate((id) => { const e = document.getElementById(`m-${id}`); const s = document.querySelector('[role=log]'); if (!e || !s) return false; const r = e.getBoundingClientRect(), b = s.getBoundingClientRect(); return r.bottom > b.top + 20 && r.top < b.bottom - 20 }, id)
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1420, height: 910 } })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(`${CHAT_BASE}/chat`, { waitUntil: 'load' }); await p.waitForTimeout(2000)
// About 40 back, a text message whose first words no other message has, so the search finds it alone.
const target = await p.evaluate(async () => {
  const items = ((await (await fetch('/api/chat', { credentials: 'include' })).json()).items ?? []).filter((i) => i.kind === 'text')
  const words = (i) => i.text.split('\n')[0].trim().slice(0, 28).trim()
  for (let n = Math.max(0, items.length - 40); n >= 0; n--) {
    const w = words(items[n])
    if (w.length >= 12 && items.filter((i) => i.text.includes(w)).length === 1) return { id: items[n].id, words: w }
  }
})
console.log('an older message to look for:', !!target)
await p.getByRole('textbox', { name: 'Search chats and messages' }).fill(target.words); await p.waitForTimeout(1500)
console.log('away from it before picking it:', !(await inView(p, target.id)))
await p.locator('button.block.w-full').filter({ hasText: /^Impulse/ }).filter({ hasText: target.words }).first().click(); await p.waitForTimeout(2500)
console.log('computer: a found message in the open chat is gone to:', await inView(p, target.id), new URL(p.url()).pathname === '/chat')
await b.close()
