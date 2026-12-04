// A starred message opens at itself: on an iPhone from the list's Starred, and on a computer from Starred inside the
// very chat it is in (the owner, 2026-12-05: neither went to it). An old message is starred for the check and unstarred.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const star = (p, id, on) => p.evaluate(async ([id, on]) => (await fetch('/api/chat/star', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, on }) })).ok, [id, on])
const inView = (p, id) => p.evaluate((id) => { const e = document.getElementById(`m-${id}`); const s = document.querySelector('[role=log]'); if (!e || !s) return false; const r = e.getBoundingClientRect(), b = s.getBoundingClientRect(); return r.bottom > b.top + 20 && r.top < b.bottom - 20 }, id)
for (const kind of ['iphone', 'computer']) {
  const b = kind === 'iphone' ? await webkit.launch() : await chromium.launch()
  const ctx = await b.newContext(kind === 'iphone' ? { ...devices['iPhone 15'] } : { viewport: { width: 1420, height: 910 } })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript((ios) => { if (ios) { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) } try { localStorage.setItem('impulse:push-asked', '1') } catch {} }, kind === 'iphone')
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + (kind === 'iphone' ? '/chats' : '/chat'), { waitUntil: 'load' }); await p.waitForTimeout(2000)
  const old = await p.evaluate(async () => { const r = await (await fetch('/api/chat', { credentials: 'include' })).json(); const t = (r.items ?? []).filter((i) => i.kind === 'text' && !i.starred); return t[Math.max(0, t.length - 40)]?.id })
  await star(p, old, true)
  try {
    if (kind === 'iphone') {
      await p.getByRole('button', { name: 'More options' }).first().click(); await p.waitForTimeout(400)
      await p.getByRole('menuitem', { name: 'Starred messages' }).click(); await p.waitForTimeout(1200)
    } else {
      await p.getByRole('button', { name: /open info/ }).first().click(); await p.waitForTimeout(700)
      await p.getByRole('button', { name: /Starred/ }).first().click(); await p.waitForTimeout(1200)
    }
    // The row of the message starred for the check, found by its own words.
    const words = await p.evaluate(async (id) => { const r = await (await fetch('/api/chat', { credentials: 'include' })).json(); return (r.items.find((i) => i.id === id)?.text ?? '').slice(0, 30) }, old)
    await p.locator('[aria-label="Starred messages"] button.block.w-full').filter({ hasText: words }).first().click(); await p.waitForTimeout(2500)
    console.log(`${kind}: a starred message opens the chat at it:`, await inView(p, old))
  } finally {
    await star(p, old, false)
  }
  await b.close()
}
