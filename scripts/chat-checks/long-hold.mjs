// A long message held for its menu keeps its size, as WhatsApp's does (the owner, 2026-12-04: shrunk to fit, it became
// very thin): the lifted copy is as wide as the message, and shows its top part cut off where the room ends.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const base = process.env.CHAT_BASE ?? 'http://localhost:3110'
const long = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a very long message that keeps going.`).join(' ')
for (const [name, eng, dev, init] of [['iPhone', webkit, devices['iPhone 15'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }], ['Android', chromium, devices['Pixel 7'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)) }]]) {
  const b = await eng.launch(); const ctx = await b.newContext({ ...dev })
  await ctx.addCookies([{ name: 'imp_s', value: process.env.CHAT_SESSION ?? '', url: base }]); await ctx.addInitScript(init)
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(base + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  if (name === 'iPhone' && !(await p.evaluate(() => document.body.textContent.includes('Line 40 of a very long')))) {
    await p.locator('textarea[aria-label=Message]').fill(long)
    await p.getByRole('button', { name: 'Send' }).click(); await p.waitForTimeout(1500)
  }
  const r = await p.evaluate(async () => {
    const row = [...document.querySelectorAll('[data-swipe]')].reverse().find((e) => e.textContent.includes('Line 40 of a very long'))
    const bubble = row.querySelector('[data-bubble]'); const before = bubble.getBoundingClientRect()
    const x = before.left + 40, y = Math.min(innerHeight - 150, Math.max(150, before.top + 60))
    row.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', pointerId: 3, clientX: x, clientY: y, bubbles: true, cancelable: true, isPrimary: true }))
    await new Promise((res) => setTimeout(res, 700))
    const dlg = document.querySelector('[role=dialog][aria-label="Message actions"]')
    const copy = dlg?.querySelector('[data-bubble]'), cr = copy?.getBoundingClientRect(), holder = copy?.parentElement?.getBoundingClientRect()
    row.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', pointerId: 3, clientX: x, clientY: y, bubbles: true, cancelable: true, isPrimary: true }))
    return { bubbleW: Math.round(before.width), bubbleH: Math.round(before.height), copyW: cr && Math.round(cr.width), shownH: holder && Math.round(holder.height), clipped: !!copy && getComputedStyle(copy.parentElement).overflow === 'hidden' }
  })
  console.log(`${name}: a long message held keeps its width (${r.copyW} of ${r.bubbleW} px), cut off at ${r.shownH} px:`, !!r.copyW && r.copyW >= r.bubbleW - 1 && r.clipped)
  await b.close()
}
