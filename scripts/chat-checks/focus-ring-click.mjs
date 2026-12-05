// A click on a page's background, then any key (Super included): the page itself shows no focus ring, while Tab
// still rings the button it reaches (owner's recording, 2026-12-05: two lines down the page's edges).
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } })
await ctx.addCookies([{ name: 'imp_s', value: process.env.CHAT_SESSION ?? '', url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/settings', { waitUntil: 'load' }); await p.waitForTimeout(1500)
// Just under the page's heading (which spans the page), inside the page but on nothing that can be clicked.
const box = await p.locator('main h1').first().boundingBox()
await p.mouse.click(box.x + box.width / 2, box.y + box.height + 8)
for (const k of ['Meta', 'Shift', 'Escape']) await p.keyboard.press(k)
await p.waitForTimeout(200)
const after = await p.evaluate(() => ({ tag: document.activeElement?.tagName, outline: getComputedStyle(document.activeElement).outlineStyle }))
console.log(`page background clicked, then Super, Shift and Esc (focus on ${after.tag}): no ring on the page:`, after.outline === 'none')
await p.keyboard.press('Tab'); await p.waitForTimeout(200)
const tabbed = await p.evaluate(() => ({ tag: document.activeElement?.tagName, outline: getComputedStyle(document.activeElement).outlineStyle }))
console.log(`then Tab reaches a ${tabbed.tag} with its ring:`, tabbed.outline === 'solid')
await b.close()
