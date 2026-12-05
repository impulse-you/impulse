// Android, a call on the earpiece: its buttons answer only a fingertip's quick tap, not the cheek (lib/cheek.ts), and
// still do after the call is minimised and brought back (review of PR #243: the screen brought back was a new one, and
// the cheek's touch pressed its buttons). The dark screen comes 4 s after the call is brought back, not at once.
// The call's server is played by the check: /api/call answers an id and the socket sends sound.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
const ctx = await b.newContext({ ...devices['Pixel 7'], permissions: ['microphone'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
  const real = window.matchMedia.bind(window)
  window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
  // Chrome on Android lists the call's routes as its microphones (components/call-sheet.tsx, pickAndroidRoute).
  const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = () => open({ audio: true })
  navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', label: 'Headset earpiece', deviceId: 'ear', groupId: '' }, { kind: 'audioinput', label: 'Speakerphone', deviceId: 'loud', groupId: '' }, { kind: 'audiooutput', label: 'default', deviceId: 'default', groupId: '' }]
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
})
const p = await ctx.newPage()
await p.route(/\/api\/call$/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"check-call-0000"}' }))
await p.routeWebSocket(/\/api\/voice\/stream/, (ws) => {
  let t
  ws.onMessage((m) => {
    if (!String(m).includes('"start"') || t) return
    const payload = Buffer.alloc(160, 0xff).toString('base64')
    t = setInterval(() => ws.send(JSON.stringify({ event: 'media', media: { payload } })), 100)
  })
  ws.onClose(() => clearInterval(t))
})
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
const cdp = await ctx.newCDPSession(p)
const centre = async (l) => { const r = await l.boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
// A cheek: a touch wider than a fingertip. A fingertip: narrow and quick.
const press = async (l, wide) => {
  const at = { ...(await centre(l)), ...(wide ? { radiusX: 60, radiusY: 60 } : { radiusX: 8, radiusY: 8 }) }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] }); await p.waitForTimeout(wide ? 250 : 80)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(300)
}
const sheet = p.getByRole('dialog', { name: 'Call with Impulse' })
const mute = sheet.getByRole('button', { name: /^(Mute|Unmute)$/ })
const muted = async () => (await mute.getAttribute('aria-pressed')) === 'true'
const dark = () => p.getByRole('button', { name: /Screen off at the ear/ }).count().then((n) => n > 0)
await p.getByRole('button', { name: 'Voice call', exact: true }).tap()
await sheet.getByRole('button', { name: 'Speaker', exact: true }).waitFor({ timeout: 8000 })
const ear = (await sheet.getByRole('button', { name: 'Speaker', exact: true }).getAttribute('aria-pressed')) === 'false'
await press(mute, true)
const cheekFirst = !(await muted())
await press(mute, false)
const tapFirst = await muted()
await press(mute, false)
console.log('on the earpiece the cheek does not press Mute, a fingertip does:', ear && cheekFirst && tapFirst && !(await muted()))
// Minimised and brought back at once.
const bar = p.getByRole('button', { name: /Tap to return to call/ })
await press(sheet.getByRole('button', { name: 'Minimise call' }), false)
const small = await bar.isVisible()
await press(bar, false)
await press(mute, true)
const cheekAfter = !(await muted())
await press(mute, false)
const tapAfter = await muted()
await press(mute, false)
console.log('minimised and brought back, the cheek still does not press Mute, a fingertip does:', small && cheekAfter && tapAfter && !(await muted()))
// Minimised longer than the dark screen's 4 s, and brought back.
await press(sheet.getByRole('button', { name: 'Minimise call' }), false)
await p.waitForTimeout(5000)
await press(bar, false)
console.log('minimised 5 s and brought back, the screen is not dark at once:', (await sheet.isVisible()) && !(await dark()))
await p.waitForTimeout(4600)
console.log('left alone 4 s after, the screen goes dark:', await dark())
await p.getByRole('button', { name: /Screen off at the ear/ }).click({ delay: 800 })
await p.waitForTimeout(400)
console.log('a long press brings it back:', !(await dark()) && (await sheet.isVisible()))
await press(sheet.getByRole('button', { name: 'End call' }), false)
await p.waitForTimeout(500)
await b.close()
