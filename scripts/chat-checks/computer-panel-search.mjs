// A computer: Search, from the header's button or Ctrl+Alt+Shift+F, with Contact info open (review of PR #243). The
// search takes the panel's place, as Search inside Contact info does; it used to draw nothing while the keyboard
// stopped starting a message.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1420, height: 910 } })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
for (const how of ['the Search button', 'Ctrl+Alt+Shift+F']) {
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
  const info = p.getByRole('complementary', { name: 'Contact info' })
  const search = p.getByRole('complementary', { name: 'Search messages' })
  await p.getByRole('button', { name: /open info/ }).click(); await p.waitForTimeout(600)
  const open = await info.isVisible()
  if (how === 'the Search button') await p.locator('header button[aria-label="Search"]').click()
  else await p.keyboard.press('Control+Alt+Shift+F')
  await p.waitForTimeout(500)
  console.log(`${how} with Contact info open: the search shows in its place:`, open && (await search.isVisible()) && !(await info.isVisible().catch(() => false)))
  await p.keyboard.press('Escape'); await p.waitForTimeout(400)
  const closed = !(await search.isVisible().catch(() => false)) && !(await info.isVisible().catch(() => false))
  const field = p.locator('textarea[aria-label=Message]')
  await field.fill(''); await p.waitForTimeout(100)
  await p.locator('[role=log]').click({ position: { x: 300, y: 300 } })
  await p.keyboard.type('hi'); await p.waitForTimeout(200)
  console.log(`${how}: Esc closes it, and typing starts a message again:`, closed && (await field.inputValue()) === 'hi')
  await field.fill(''); await p.waitForTimeout(300)
  await p.close()
}
await b.close()
