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
const ctx = await b.newContext({ ...devices['Pixel 7'] })
await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)); try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
let chooser
p.on('filechooser', (f) => (chooser = f))
const attach = p.getByRole('button', { name: 'Attach' })
await attach.tap(); await p.waitForTimeout(500)
console.log('a tap opens the attach panel:', await p.getByRole('button', { name: 'Keyboard' }).first().getAttribute('aria-expanded') === 'true', '| no picker:', !chooser)
await p.goBack(); await p.waitForTimeout(400)
// A real held touch, as a finger: Chrome turns it into a long press and sends no click after it.
const box = await attach.boundingBox()
const cdp = await ctx.newCDPSession(p)
const at = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at }); await p.waitForTimeout(1300)
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(600)
console.log('a hold opens the photos:', !!chooser, chooser ? '| accepts ' + (await chooser.element().getAttribute('accept')) : '', '| and not the panel:', (await p.getByRole('button', { name: 'Keyboard' }).count()) === 0)
await b.close()
