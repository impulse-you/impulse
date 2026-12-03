// On a phone the emoji panel and the keyboard trade places in one step, the panel the keyboard's height, so the
// field never moves: by the keyboard button, and by a tap on the field while the emoji are open (that one glided
// while the panel had already gone, so the field dropped and rose back; the owner, 2026-12-04).
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, devices } = require('playwright-core')
const b = await webkit.launch()
const ctx = await b.newContext({ ...devices['iPhone 15'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' })
  Object.defineProperty(navigator, 'standalone', { get: () => true })
  try { localStorage.setItem('impulse:push-asked', '1'); localStorage.setItem('impulse:keyboard-height', '336') } catch {}
})
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
const field = p.locator('textarea').first()
const where = () => field.evaluate((f) => Math.round(f.getBoundingClientRect().top))
// The frame's height changes: does any of them glide?
await p.evaluate(() => {
  const frame = document.querySelector('textarea').closest('[style*="position: fixed"]')
  window.__glides = 0
  new MutationObserver(() => { if (/height \d/.test(frame.style.transition)) window.__glides++ }).observe(frame, { attributes: true, attributeFilter: ['style'] })
})
for (const [how, back] of [['the keyboard button', () => p.getByRole('button', { name: 'Keyboard' }).first().tap()], ['a tap on the field', () => field.tap()]]) {
  await field.tap(); await p.waitForTimeout(500)
  // A person looks at the emoji for a moment before going back: longer than the swap's own quiet time.
  await p.getByRole('button', { name: /emoji/i }).first().tap(); await p.waitForTimeout(1200)
  const withPanel = await where()
  await p.evaluate(() => (window.__glides = 0))
  await back(); await p.waitForTimeout(80)
  const soon = await where()
  await p.waitForTimeout(500)
  const after = await where()
  const glides = await p.evaluate(() => window.__glides)
  console.log(`from the emoji to the keyboard by ${how}: in one step, the field stays (${withPanel}, ${soon}, ${after}, ${glides} glides):`, glides === 0 && Math.abs(soon - withPanel) <= 2 && Math.abs(after - withPanel) <= 2)
  await p.evaluate(() => document.activeElement?.blur()); await p.waitForTimeout(600)
}
await b.close()
