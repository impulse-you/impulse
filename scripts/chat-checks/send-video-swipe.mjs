// The send screen with two videos (review of PR #243): one playing is stopped when another comes into view, by a tap
// on its thumbnail or a swipe. The one beside stays drawn, so it used to play on, out of sight and with no
// controls left to stop it. The videos are recorded from a canvas in the page itself.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const b = await chromium.launch()
const ctx = await b.newContext({ ...devices['Pixel 7'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)); try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
const clip = Buffer.from(await p.evaluate(async () => {
  const c = document.createElement('canvas'); c.width = 160; c.height = 120
  const g = c.getContext('2d')
  const r = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm' })
  const parts = []
  r.ondataavailable = (e) => parts.push(e.data)
  let n = 0
  const draw = window.setInterval(() => { g.fillStyle = `hsl(${(n += 20) % 360} 70% 50%)`; g.fillRect(0, 0, 160, 120) }, 60)
  r.start(); await new Promise((ok) => setTimeout(ok, 2500)); r.stop(); await new Promise((ok) => (r.onstop = ok)); window.clearInterval(draw)
  const bytes = new Uint8Array(await new Blob(parts, { type: 'video/webm' }).arrayBuffer())
  let s = ''; for (const x of bytes) s += String.fromCharCode(x)
  return btoa(s)
}), 'base64')
await p.locator('input[type=file][accept="image/*,video/*"]:not([capture])').setInputFiles([{ name: 'one.webm', mimeType: 'video/webm', buffer: clip }, { name: 'two.webm', mimeType: 'video/webm', buffer: clip }])
await p.waitForTimeout(800)
const stage = p.getByRole('dialog', { name: 'Send' })
const first = stage.locator('video[playsinline]').first()
await first.evaluate((v) => ((v.muted = true), (v.loop = true), v.play()))
await p.waitForTimeout(400)
const playing = await first.evaluate((v) => !v.paused)
await stage.getByRole('button', { name: 'Show two.webm' }).click(); await p.waitForTimeout(600)
const after = await first.evaluate((v) => (v.paused ? 'paused' : 'playing'))
console.log('the first video plays, then stops when the next is shown:', playing && after === 'paused', `(before: ${playing ? 'playing' : 'still'}, after: ${after})`)
// The second, playing, and a swipe back to the first.
const second = stage.locator('video[playsinline]').nth(1)
await second.evaluate((v) => ((v.muted = true), (v.loop = true), v.play()))
await p.waitForTimeout(400)
const playing2 = await second.evaluate((v) => !v.paused)
const cdp = await ctx.newCDPSession(p)
const box = await stage.locator('div.touch-pan-y').boundingBox()
const y = box.y + box.height / 2
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 60, y }] })
for (let x = 60; x <= 320; x += 40) (await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x + x, y }] }), await p.waitForTimeout(16))
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(700)
const back = (await stage.getByRole('button', { name: 'Show one.webm' }).getAttribute('aria-current')) === 'true'
console.log('the second plays, then stops on a swipe back to the first:', playing2 && back && (await second.evaluate((v) => v.paused)))
await stage.getByRole('button', { name: 'Cancel' }).click()
await b.close()
