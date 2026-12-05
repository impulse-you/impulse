// A call on the earpiece darkens its screen, as the phone is at the ear (a web page cannot read the proximity sensor
// that turns WhatsApp's screen off). The owner, 2026-12-05: on a call the screen went dark and holding a finger on it
// never brought the controls back, and the way back should be said in big type. About 4 s after the call connects
// on the earpiece a black cover with "Long press anywhere to bring the screen back" fills the screen; a quick tap
// leaves it; a touch held 700 ms (a real touch, through the browser's own input) brings back the call's buttons.
//
// Stand-ins, as in call-speaker.mjs: Chrome on Android's microphones (so the call goes to the earpiece), and the
// call's server, whose socket sends one frame of silence so the call connects. No call is stored.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const COVER = '[aria-label="Screen off at the ear. Long press anywhere to bring the screen back."]'
const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
const ctx = await b.newContext({ ...devices['Pixel 7'], permissions: ['microphone'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript((cover) => {
  Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
  const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  window.__mics = []
  const md = navigator.mediaDevices
  md.enumerateDevices = async () => {
    const dev = (kind, deviceId, label) => ({ kind, deviceId, label, groupId: '', toJSON() { return this } })
    return [dev('audiooutput', 'default', 'Default'), dev('audioinput', 'default', 'Default'), dev('audioinput', '0', 'Speakerphone'), dev('audioinput', '2', 'Headset earpiece')]
  }
  const gum = md.getUserMedia.bind(md)
  md.getUserMedia = async (c) => {
    const id = c?.audio?.deviceId?.exact
    window.__mics.push(id === '2' ? 'Headset earpiece' : id === '0' ? 'Speakerphone' : 'default')
    if (id) await new Promise((r) => setTimeout(r, 600))
    return gum({ audio: true })
  }
  // When the call's clock first shows (it has connected) and when the cover first comes.
  window.__t = {}
  addEventListener('DOMContentLoaded', () => new MutationObserver(() => {
    const t = window.__t
    if (t.connected === undefined && [...document.querySelectorAll('[role=dialog][aria-label="Call with Impulse"] [aria-live]')].some((e) => /^\d+:\d\d$/.test(e.textContent.trim()))) t.connected = performance.now()
    if (t.dark === undefined && document.querySelector(cover)) t.dark = performance.now()
  }).observe(document.body, { childList: true, subtree: true, characterData: true }))
}, COVER)
const p = await ctx.newPage()
const silence = Buffer.alloc(160, 0xff).toString('base64')
await p.route('**/api/call', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: '00000000-0000-4000-8000-00000000c4ec' }) }))
await p.routeWebSocket(/\/api\/voice\/stream/, (ws) => ws.onMessage((m) => { if (String(m).includes('"start"')) ws.send(JSON.stringify({ event: 'media', media: { payload: silence } })) }))
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
await p.getByRole('button', { name: 'Voice call', exact: true }).click()
const call = p.getByRole('dialog', { name: 'Call with Impulse' })
await p.locator(COVER).waitFor({ timeout: 12000 }).catch(() => {})
const t = await p.evaluate(() => window.__t)
const after = t.connected !== undefined && t.dark !== undefined ? (t.dark - t.connected) / 1000 : NaN
console.log(`the call connects on the earpiece (${(await p.evaluate(() => window.__mics)).join(', ')}):`, t.connected !== undefined && (await p.evaluate(() => window.__mics)).includes('Headset earpiece'))
const cover = await p.locator(COVER).evaluate((e) => { const r = e.getBoundingClientRect(); return { full: r.left <= 0 && r.top <= 0 && r.right >= innerWidth && r.bottom >= innerHeight, words: e.textContent.trim(), back: getComputedStyle(e).backgroundColor, top: e.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2)) } }).catch(() => null)
console.log(`about 4 s after it connects (${Number.isNaN(after) ? '-' : after.toFixed(1)} s) a dark cover fills the screen, in front:`, after >= 3.5 && after <= 5.5 && !!cover && cover.full && cover.top && cover.back === 'rgb(0, 0, 0)')
console.log(`it says "${cover?.words ?? '-'}":`, cover?.words === 'Long press anywhere to bring the screen back')
// Real touches: a fingertip's width, through the browser's own input.
const cdp = await ctx.newCDPSession(p)
const vp = p.viewportSize()
const touch = async (ms) => {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: vp.width / 2, y: vp.height / 2, radiusX: 10, radiusY: 10, id: 1 }] })
  await p.waitForTimeout(ms)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}
await touch(80); await p.waitForTimeout(900)
console.log('a quick tap leaves it:', (await p.locator(COVER).count()) === 1)
await touch(700); await p.waitForTimeout(300)
const buttons = await Promise.all(['Speaker', 'Mute', 'End call'].map((n) => call.getByRole('button', { name: n, exact: true }).isVisible().catch(() => false)))
console.log(`a touch held 700 ms brings the screen back, with the call's buttons (${buttons.filter(Boolean).length} of 3):`, (await p.locator(COVER).count()) === 0 && buttons.every(Boolean))
// The call ended with a fingertip's quick tap, which is what its buttons answer at the ear.
const end = await call.getByRole('button', { name: 'End call', exact: true }).boundingBox()
if (end) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: end.x + end.width / 2, y: end.y + end.height / 2, radiusX: 10, radiusY: 10, id: 1 }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await p.waitForTimeout(500)
}
await ctx.close()
await b.close()
