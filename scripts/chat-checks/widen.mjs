// A window made wider than the one width (web/src/lib/width.ts) shows the list beside the conversation, whichever
// screen it was on: the chat, a group, or the list on its own (the owner, 2026-12-13: from the list alone it stayed a
// full-width list). And made narrow again, the chat it shows stays.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const b = await chromium.launch()
for (const start of ['/chats', '/chat']) {
  const ctx = await b.newContext({ viewport: { width: 700, height: 800 } })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + start, { waitUntil: 'load' }); await p.waitForTimeout(1500)
  const state = () => p.evaluate(() => ({ path: location.pathname, list: (() => { const a = document.querySelector('aside'); return !!a && getComputedStyle(a).display !== 'none' && a.getBoundingClientRect().width > 0 })(), chat: !!document.querySelector('[data-scroll], [role=log]') }))
  const before = await p.evaluate(() => history.length)
  await p.setViewportSize({ width: 1280, height: 800 }); await p.waitForTimeout(1200)
  const wide = await state()
  const steps = (await p.evaluate(() => history.length)) - before
  await p.setViewportSize({ width: 700, height: 800 }); await p.waitForTimeout(1200)
  const narrow = await state()
  console.log(`from ${start}, widened: the list beside the chat ${wide.list && wide.chat && wide.path === '/chat'}, with no step added ${steps === 0}; narrowed again: the chat alone ${narrow.chat && !narrow.list}`)
  await ctx.close()
}
await b.close()
