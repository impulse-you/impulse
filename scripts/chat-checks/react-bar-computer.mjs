// A computer's quick reactions, as WhatsApp Web's (the owner's recordings, 2026-12-05): a pill 41 tall, centred over
// the emoji button that opened it and 2 above it; the emoji under the mouse keeps its size (the type scale's body, 16, issue #394) and sits on a grey
// circle (it grew, with no circle, before); the "+" is plain until the mouse is on it. Nothing is chosen here.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const PILL = '[role=dialog][aria-label="React"]'
const b = await chromium.launch()
for (const scheme of ['light', 'dark']) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript((scheme) => { try { localStorage.setItem('impulse:push-asked', '1'); localStorage.setItem('impulse:theme', scheme) } catch {} }, scheme)
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  // The latest message with words from Impulse, in the middle of the screen so the pill has room above it.
  const index = await p.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-swipe]')]
    const row = rows.filter((e) => { const m = e.querySelector('.chat-msg'); return m && !m.classList.contains('flex-row-reverse') && m.querySelector('[data-bubble]')?.textContent.trim().length > 12 }).pop()
    row?.scrollIntoView({ block: 'center' })
    return row ? rows.indexOf(row) : -1
  })
  const msg = p.locator('[data-swipe]').nth(index).locator('.chat-msg')
  await p.waitForTimeout(400); await msg.hover(); await p.waitForTimeout(400)
  const button = msg.getByRole('button', { name: 'React', exact: true })
  const at = await button.boundingBox()
  await button.click(); await p.waitForTimeout(500)
  const pill = await p.locator(`${PILL} > div`).first().boundingBox()
  const ok = !!at && !!pill
  console.log(`${scheme}: the emoji button opens the quick reactions:`, ok)
  if (ok) {
    const off = pill.x + pill.width / 2 - (at.x + at.width / 2), gap = at.y - (pill.y + pill.height)
    console.log(`${scheme}: the pill is 41 tall (${pill.height.toFixed(1)}), centred over the button (${off.toFixed(1)} off) and 2 above it (${gap.toFixed(1)}):`, Math.abs(pill.height - 41) < 0.6 && Math.abs(off) < 1 && Math.abs(gap - 2) < 0.6)
  }
  // A circle is a painted background on the emoji's round inner span.
  const look = (label) => p.locator(`${PILL} [aria-label="${label}"] > span`).evaluate((e) => {
    const s = getComputedStyle(e), r = e.getBoundingClientRect()
    return { size: s.fontSize, bg: s.backgroundColor, painted: !/rgba\([^)]*,\s*0\)|transparent/.test(s.backgroundColor), round: parseFloat(s.borderRadius) >= r.width / 2 - 0.5, w: r.width, transform: s.transform }
  })
  const labels = await p.locator(`${PILL} [aria-label^="React "]`).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))
  if (labels.length >= 2) {
    const [hovered, other] = [labels[1], labels[2] ?? labels[0]]
    const before = await look(hovered)
    await p.locator(`${PILL} [aria-label="${hovered}"]`).hover(); await p.waitForTimeout(400)
    const on = await look(hovered), beside = await look(other)
    console.log(`${scheme}: the emoji under the mouse keeps its size (${before.size} to ${on.size}, not scaled):`, on.size === '16px' && before.size === '16px' && on.transform === 'none' && Math.abs(on.w - before.w) < 0.5)
    console.log(`${scheme}: and sits on a round grey circle (${on.bg}), the one beside it on none (${beside.bg}):`, on.painted && on.round && !before.painted && !beside.painted)
  } else console.log(`${scheme}: the pill has emoji to hover (${labels.length}):`, false)
  // The "+": the mouse is moved off the pill first.
  await p.mouse.move(5, 5); await p.waitForTimeout(400)
  const plainPlus = await look('More reactions')
  await p.locator(`${PILL} [aria-label="More reactions"]`).hover(); await p.waitForTimeout(400)
  const onPlus = await look('More reactions')
  console.log(`${scheme}: the "+" has no circle until the mouse is on it (${plainPlus.bg}, then ${onPlus.bg}):`, !plainPlus.painted && onPlus.painted && onPlus.round)
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  console.log(`${scheme}: Esc puts the pill away:`, (await p.locator(PILL).count()) === 0)
  await ctx.close()
}
await b.close()
