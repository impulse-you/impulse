import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const token = CHAT_SESSION
const base = CHAT_BASE
const b = await chromium.launch()
// A computer
{
  const ctx = await b.newContext({ viewport: { width: 1420, height: 910 } })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
  const msgs = p.locator('.chat-msg')
  const one = msgs.filter({ hasText: 'Your flight 6E512' }).last()
  await one.hover(); await p.waitForTimeout(400)
  await one.getByRole('button', { name: 'Message actions' }).click(); await p.waitForTimeout(300)
  await p.getByRole('button', { name: 'Select messages' }).click(); await p.waitForTimeout(300)
  await p.getByRole('checkbox').nth(-2).click(); await p.waitForTimeout(200)
  console.log('computer:', await p.getByRole('toolbar').getAttribute('aria-label'), '| checked:', await p.locator('[role=checkbox][aria-checked=true]').count())
  // A picked message shows only its tick, as WhatsApp's: the row itself is not tinted (the owner, 2026-12-04).
  console.log('computer: picked messages are not tinted, only ticked:', await p.evaluate(() => [...document.querySelectorAll('[role=checkbox][aria-checked=true]')].every((r) => getComputedStyle(r).backgroundColor === 'rgba(0, 0, 0, 0)')))
  await p.getByRole('toolbar').getByRole('button', { name: 'Forward' }).click(); await p.waitForTimeout(400)
  console.log('computer: forward picker for both:', await p.getByRole('dialog').count() > 0)
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  console.log('computer: Esc clears the selection:', await p.getByRole('toolbar').count() === 0)
  await ctx.close()
}
// Android, installed
{
  const ctx = await b.newContext({ ...devices['Pixel 7'] })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)); try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
  await p.evaluate(async () => {
    const el = [...document.querySelectorAll('[data-swipe]')].find((e) => e.textContent.includes('Your flight 6E512'))
    const r = el.getBoundingClientRect()
    const o = { pointerType: 'touch', pointerId: 7, clientX: r.left + 60, clientY: r.top + 20, bubbles: true, cancelable: true, isPrimary: true }
    el.dispatchEvent(new PointerEvent('pointerdown', o))
    await new Promise((r) => setTimeout(r, 650))
    el.dispatchEvent(new PointerEvent('pointerup', o))
  })
  await p.waitForTimeout(800)
  await p.getByRole('button', { name: 'Select', exact: true }).click(); await p.waitForTimeout(300)
  await p.getByRole('checkbox').nth(-2).click(); await p.waitForTimeout(200)
  console.log('android:', await p.getByRole('toolbar').getAttribute('aria-label'))
  await p.goBack(); await p.waitForTimeout(500)
  console.log('android: Back clears the selection, still in the chat:', await p.getByRole('toolbar').count() === 0, new URL(p.url()).pathname)
  await ctx.close()
}
await b.close()
