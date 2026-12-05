// Android: "Share to another app" on a photo whose file the server refuses (review of PR #243). The refusal's page was
// handed to the share sheet as the photo; now a file that could not be had is left out, and the text, if any, goes
// alone. The photo's file is answered with a 403 page when fetched for sharing; the picture in the chat still draws.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const b = await chromium.launch()
const ctx = await b.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
  const real = window.matchMedia.bind(window)
  window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
  window.__shared = []
  navigator.share = async (d) => { window.__shared.push({ text: d.text, files: (d.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size })) }) }
  navigator.canShare = () => true
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
})
let refused = 0
await ctx.route(/\/m\//, (r) => (r.request().resourceType() === 'fetch' ? (refused++, r.fulfill({ status: 403, contentType: 'text/html', body: '<!doctype html><h1>403 Forbidden</h1>' })) : r.continue()))
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
await p.evaluate(async () => {
  const el = [...document.querySelectorAll('[data-swipe]')].filter((e) => e.querySelector('[data-media] img')).pop()
  el.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 300))
  const r = el.getBoundingClientRect()
  const o = { pointerType: 'touch', pointerId: 7, clientX: r.left + r.width / 2, clientY: r.top + Math.min(40, r.height / 2), bubbles: true, cancelable: true, isPrimary: true }
  el.dispatchEvent(new PointerEvent('pointerdown', o))
  await new Promise((r) => setTimeout(r, 650))
  el.dispatchEvent(new PointerEvent('pointerup', o))
})
await p.waitForTimeout(800)
await p.getByRole('button', { name: 'Forward', exact: true }).first().click(); await p.waitForTimeout(1500)
const btn = p.getByRole('button', { name: 'Share to another app' })
const offered = (await btn.count()) > 0
if (offered) (await btn.click(), await p.waitForTimeout(500))
const got = await p.evaluate(() => window.__shared.pop())
console.log('the refused file is fetched for sharing:', refused > 0)
console.log('the 403 page is never shared as the photo, and the text goes alone:', offered && !!got?.text && got.files.length === 0, `(shared: ${JSON.stringify(got)})`)
await b.close()
