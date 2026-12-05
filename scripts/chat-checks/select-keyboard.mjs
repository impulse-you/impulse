// Selecting messages with the keyboard on a computer, as a checkbox is used (review of PR #243, R14.21): once
// selecting has started from a message's menu, another message is a checkbox that takes focus, Space ticks it (the
// bar's "N selected" goes up by one) and Enter unticks it. Nothing is changed: selecting is cancelled at the end.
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
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
// The latest message with words from Impulse, selected from its menu.
const index = await p.evaluate(() => {
  const rows = [...document.querySelectorAll('[data-swipe]')]
  const row = rows.filter((e) => { const m = e.querySelector('.chat-msg'); return m && !m.classList.contains('flex-row-reverse') && m.querySelector('[data-bubble]')?.textContent.trim().length > 12 }).pop()
  row?.scrollIntoView({ block: 'center' })
  return row ? rows.indexOf(row) : -1
})
const msg = p.locator('[data-swipe]').nth(index).locator('.chat-msg')
await p.waitForTimeout(300); await msg.hover(); await p.waitForTimeout(400)
await msg.getByRole('button', { name: 'Message actions' }).click(); await p.waitForTimeout(300)
await p.getByRole('dialog', { name: 'Message actions' }).getByRole('button', { name: 'Select messages' }).click(); await p.waitForTimeout(500)
const bar = p.getByRole('toolbar', { name: /selected$/ })
const count = async () => Number(((await bar.getAttribute('aria-label').catch(() => '')) ?? '').split(' ')[0])
const start = await count()
console.log(`selecting starts from the menu (${start} selected):`, start === 1)
// Another message, not yet ticked, near the one selected.
const other = p.locator('[role=checkbox][aria-checked="false"]').filter({ visible: true }).last()
const focused = (await other.count()) === 1 && (await other.evaluate((e) => (e.focus(), document.activeElement === e)))
console.log(`another message is a checkbox that takes focus:`, focused)
await p.keyboard.press('Space'); await p.waitForTimeout(300)
// Read from the focused message: the locator above, by aria-checked, no longer finds it once ticked.
const ticked = { n: await count(), checked: await p.evaluate(() => document.activeElement?.getAttribute('aria-checked')) }
console.log(`Space ticks it (${start} to ${ticked.n} selected):`, ticked.n === start + 1 && ticked.checked === 'true')
await p.keyboard.press('Enter'); await p.waitForTimeout(300)
const unticked = { n: await count(), checked: await p.evaluate(() => document.activeElement?.getAttribute('aria-checked')) }
console.log(`Enter unticks it (${ticked.n} to ${unticked.n} selected):`, unticked.n === start && unticked.checked === 'false')
await bar.getByRole('button', { name: 'Cancel selection' }).click(); await p.waitForTimeout(300)
console.log('selecting is cancelled, nothing kept:', (await bar.count()) === 0)
await b.close()
