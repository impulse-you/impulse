import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
// A real Android phone reports an ARM chip; the test browser reports x86 unless told.
const ARM = () => Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
const { webkit, chromium, devices } = require('playwright-core')
const token = CHAT_SESSION
const base = CHAT_BASE
// A finger's drag on a row through touch-type pointer events.
const drag = (p, id, dx) => p.evaluate(async ({ id, dx }) => {
  const el = document.querySelector(`li[data-id="${id}"] .chat-row`); const r = el.getBoundingClientRect()
  const o = (x) => ({ pointerType: 'touch', pointerId: 3, clientX: x, clientY: r.top + r.height / 2, bubbles: true, cancelable: true, isPrimary: true })
  const x0 = r.left + r.width / 2
  el.dispatchEvent(new PointerEvent('pointerdown', o(x0)))
  for (let i = 1; i <= 12; i++) { el.dispatchEvent(new PointerEvent('pointermove', o(x0 + (dx * i) / 12))); await new Promise((r) => setTimeout(r, 16)) }
  el.dispatchEvent(new PointerEvent('pointerup', o(x0 + dx)))
}, { id, dx })
const hold = (p, id) => p.evaluate(async (id) => {
  const el = document.querySelector(`li[data-id="${id}"] .chat-row`); const r = el.getBoundingClientRect()
  const o = { pointerType: 'touch', pointerId: 5, clientX: r.left + 120, clientY: r.top + r.height / 2, bubbles: true, cancelable: true, isPrimary: true }
  el.dispatchEvent(new PointerEvent('pointerdown', o)); await new Promise((r) => setTimeout(r, 650)); el.dispatchEvent(new PointerEvent('pointerup', o))
}, id)
// iPhone
{
  const b = await webkit.launch()
  const ctx = await b.newContext({ ...devices['iPhone 15'], deviceScaleFactor: 3 })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }); try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(base + '/chats', { waitUntil: 'load' }); await p.waitForTimeout(1800)
  const group = await p.evaluate(() => [...document.querySelectorAll('li[data-id]')].map((l) => l.dataset.id).find((x) => x !== 'impulse'))
  await drag(p, group, -200); await p.waitForTimeout(500)
  await p.screenshot({ path: `${OUT}/rows-left.png` })
  console.log('left actions:', await p.evaluate((g) => [...document.querySelectorAll(`li[data-id="${g}"] button`)].map((b) => b.textContent.trim()).filter(Boolean).join(', '), group))
  await drag(p, group, 200); await p.waitForTimeout(400); await drag(p, group, 200); await p.waitForTimeout(500)
  await p.screenshot({ path: `${OUT}/rows-right.png` })
  await drag(p, group, -200); await p.waitForTimeout(400)
  await p.getByRole('button', { name: 'More', exact: true }).first().click().catch(() => {})
  await p.waitForTimeout(600)
  if (!(await p.getByRole('dialog').count())) { await hold(p, group); await p.waitForTimeout(700) }
  console.log('More sheet:', await p.getByRole('dialog').innerText().then((t) => t.replace(/\n+/g, ' | ')).catch(() => 'none'))
  await p.screenshot({ path: `${OUT}/rows-more.png` })
  await b.close()
}
// Android
{
  const b = await chromium.launch()
  const ctx = await b.newContext({ ...devices['Pixel 7'] })
  await ctx.addInitScript(() => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)) })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(base + '/chats', { waitUntil: 'load' }); await p.waitForTimeout(1800)
  await drag(p, 'impulse', 200); await p.waitForTimeout(400)
  console.log('Android: a swipe moves the row:', await p.evaluate(() => document.querySelector('li[data-id="impulse"] .chat-row').style.transform || 'no'))
  await hold(p, 'impulse'); await p.waitForTimeout(500)
  console.log('Android after a hold:', await p.getByRole('toolbar').getAttribute('aria-label').catch(() => 'no bar'))
  const g = await p.evaluate(() => [...document.querySelectorAll('li[data-id]')].map((l) => l.dataset.id).find((x) => x !== 'impulse'))
  await p.locator(`li[data-id="${g}"] a`).click(); await p.waitForTimeout(400)
  console.log('then a tap on another row:', await p.getByRole('toolbar').getAttribute('aria-label').catch(() => 'no bar'), '| still on the list:', p.url().endsWith('/chats'))
  await p.screenshot({ path: `${OUT}/rows-android.png` })
  await p.goBack(); await p.waitForTimeout(400)
  console.log('Back clears it:', await p.getByRole('toolbar').count() === 0, '| still on the list:', p.url().endsWith('/chats'))
  await b.close()
}
