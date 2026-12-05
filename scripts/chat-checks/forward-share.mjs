// "Forward to" passes a message on to another app (the owner, 2026-12-05: to someone on WhatsApp, Messages or
// Telegram). On a phone its share sheet opens with the text, or with the picture itself; on a computer without one (Linux,
// Firefox) the text goes to WhatsApp, Telegram or mail by their share links.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const base = CHAT_BASE
const b = await chromium.launch()
// A computer with no share sheet
{
  const ctx = await b.newContext({ viewport: { width: 1420, height: 910 } })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
  const one = p.locator('.chat-msg').filter({ hasText: 'Your flight 6E512' }).last()
  await one.hover(); await p.waitForTimeout(400)
  await one.getByRole('button', { name: 'Message actions' }).click(); await p.waitForTimeout(300)
  await p.getByRole('button', { name: 'Forward', exact: true }).first().click(); await p.waitForTimeout(500)
  const wa = await p.getByRole('dialog').getByRole('link', { name: 'WhatsApp' }).getAttribute('href').catch(() => '')
  console.log('computer: WhatsApp, Telegram and Email offered with the message text:', decodeURIComponent(wa ?? '').startsWith('https://wa.me/?text=') && decodeURIComponent(wa).includes('Your flight 6E512'), (await p.getByRole('dialog').getByRole('link', { name: /^(Telegram|Email)$/ }).count()) === 2)
  await ctx.close()
}
// Android, with its share sheet: what it is handed is recorded
{
  const ctx = await b.newContext({ ...devices['Pixel 7'] })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    window.__shared = []
    navigator.share = async (d) => { window.__shared.push({ text: d.text, files: (d.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size })) }) }
    navigator.canShare = () => true
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  })
  const p = await ctx.newPage()
  await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
  const hold = (pick) => p.evaluate(async (pick) => {
    const el = [...document.querySelectorAll('[data-swipe]')].filter((e) => (pick === 'photo' ? e.querySelector('[data-media] img') : pick === 'video' ? e.querySelector('[data-media] video') : e.textContent.includes('Your flight 6E512'))).pop()
    el.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 300))
    const r = el.getBoundingClientRect()
    const o = { pointerType: 'touch', pointerId: 7, clientX: r.left + r.width / 2, clientY: r.top + Math.min(40, r.height / 2), bubbles: true, cancelable: true, isPrimary: true }
    el.dispatchEvent(new PointerEvent('pointerdown', o))
    await new Promise((r) => setTimeout(r, 650))
    el.dispatchEvent(new PointerEvent('pointerup', o))
    return el.textContent
  }, pick)
  for (const pick of ['text', 'photo']) {
    await hold(pick); await p.waitForTimeout(800)
    await p.getByRole('button', { name: 'Forward', exact: true }).first().click(); await p.waitForTimeout(400)
    const btn = p.getByRole('button', { name: 'Share to another app' })
    await btn.waitFor({ timeout: 8000 })
    await btn.click(); await p.waitForTimeout(500)
    const got = await p.evaluate(() => window.__shared.pop())
    const closed = (await p.getByRole('dialog', { name: 'Forward to' }).count()) === 0
    if (pick === 'text') console.log('android: the share sheet gets the message text, and Forward closes:', !!got && got.text?.startsWith('Your flight 6E512') && !got.files.length, closed)
    else console.log('android: the share sheet gets the picture itself:', !!got && got.files.length > 0 && got.files.every((f) => f.type.startsWith('image/') && f.size > 1000), closed, got && JSON.stringify(got.files))
  }
  // A video: nothing is downloaded as Forward opens (it is meant for one of the person's chats as often as not); the
  // first tap fetches it, the second shares it (review of PR #243).
  {
    let fetched = 0
    p.on('request', (r) => /\.mp4(\?|$)/.test(r.url()) && r.resourceType() === 'fetch' && fetched++)
    await hold('video'); await p.waitForTimeout(800)
    await p.getByRole('button', { name: 'Forward', exact: true }).first().click(); await p.waitForTimeout(1200)
    const before = fetched
    await p.getByRole('button', { name: 'Share to another app' }).click()
    const ready = p.getByRole('button', { name: 'Ready. Tap to share' })
    await ready.waitFor({ timeout: 10000 })
    await ready.click(); await p.waitForTimeout(500)
    const got = await p.evaluate(() => window.__shared.pop())
    console.log('android: a video is not downloaded as Forward opens, only on the tap, and the next tap shares it:', before === 0 && fetched > 0, !!got && got.files.some((f) => f.type === 'video/mp4' && f.size > 1000))
  }
  await ctx.close()
}
await b.close()
