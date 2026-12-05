// Speaker in a call on Android (the owner's Galaxy, 2026-12-05). Chrome on Android lists one speaker, "default", and
// the phone's call routes as microphones; the call is put on the earpiece by opening "Headset earpiece", and Speaker
// moves it by opening "Speakerphone". A switch takes the phone a moment: with no sign of his tap he pressed again,
// which switched it straight back. So a tap turns the button at once (pressed, and busy while the phone moves the
// call), says "Switching to the loudspeaker…" and then "On the loudspeaker", and a second tap meanwhile is let go.
// With a Bluetooth headset the call stays where it is and Speaker is off. In dark and in light the pressed Speaker's
// icon is dark on its white circle (it was white on white in dark).
//
// Stand-ins, as the test browser has no call routes and no Impulse to talk to: the microphones Chrome on Android
// lists, a microphone that takes 600 ms to open on a named route, and the call's server (its id and its socket, which
// sends nothing, so the call stays "Calling…" and its screen never goes dark under the taps). No call is stored.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
for (const [scheme, headset] of [['dark', false], ['light', false], ['light', true]]) {
  const ctx = await b.newContext({ ...devices['Pixel 7'], permissions: ['microphone'], colorScheme: scheme })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(([scheme, headset]) => {
    Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
    const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    try { localStorage.setItem('impulse:push-asked', '1'); localStorage.setItem('impulse:theme', scheme) } catch {}
    window.__mics = []
    const md = navigator.mediaDevices
    md.enumerateDevices = async () => {
      const dev = (kind, deviceId, label) => ({ kind, deviceId, label, groupId: '', toJSON() { return this } })
      return [dev('audiooutput', 'default', 'Default'), dev('audioinput', 'default', 'Default'), dev('audioinput', '0', 'Speakerphone'), dev('audioinput', '2', 'Headset earpiece'), ...(headset ? [dev('audioinput', '3', 'Bluetooth headset')] : [])]
    }
    const gum = md.getUserMedia.bind(md)
    md.getUserMedia = async (c) => {
      const id = c?.audio?.deviceId?.exact
      window.__mics.push(id === '2' ? 'Headset earpiece' : id === '0' ? 'Speakerphone' : id === '3' ? 'Bluetooth headset' : 'default')
      if (id) await new Promise((r) => setTimeout(r, 600))
      return gum({ audio: true })
    }
  }, [scheme, headset])
  const p = await ctx.newPage()
  await p.route('**/api/call', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: '00000000-0000-4000-8000-00000000c4ec' }) }))
  await p.routeWebSocket(/\/api\/voice\/stream/, () => {})
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  await p.getByRole('button', { name: 'Voice call', exact: true }).click()
  const call = p.getByRole('dialog', { name: 'Call with Impulse' })
  await call.getByText('Calling…').waitFor({ timeout: 8000 }).catch(() => {})
  const mics = () => p.evaluate(() => window.__mics)
  if (headset) {
    await p.waitForTimeout(2000)
    const off = call.locator('[aria-label^="Speaker"]')
    const label = await off.getAttribute('aria-label')
    // On a call that is going (a call that failed shows the same button).
    const going = await call.getByText('Calling…').isVisible().catch(() => false)
    console.log(`with a Bluetooth headset: on a call that is going, Speaker is off ("${label}"):`, going && (await off.count()) === 1 && (await off.isDisabled()) && label !== 'Speaker')
    console.log(`with a Bluetooth headset: no other microphone is opened (${(await mics()).join(', ')}):`, JSON.stringify(await mics()) === JSON.stringify(['default']))
  } else {
    const speaker = call.locator('[aria-label="Speaker"]')
    await speaker.waitFor({ timeout: 8000 }).catch(() => {})
    console.log(`${scheme}: the call opens the earpiece (${(await mics()).join(', ')}), Speaker live:`, JSON.stringify(await mics()) === JSON.stringify(['default', 'Headset earpiece']) && (await speaker.count()) === 1 && (await speaker.getAttribute('aria-pressed')) === 'false')
    // Timed in the page: the first touch, the button turning (pressed and busy), and each thing the line says.
    await speaker.evaluate((btn) => {
      const t = (window.__t = { lines: [], clicks: 0 })
      btn.addEventListener('click', () => t.clicks++, true)
      const first = () => t.down ?? (t.down = performance.now())
      document.addEventListener('touchstart', first, { capture: true, once: true })
      document.addEventListener('pointerdown', first, { capture: true, once: true })
      new MutationObserver(() => { if (t.turned === undefined && btn.getAttribute('aria-pressed') === 'true' && btn.getAttribute('aria-busy') === 'true') t.turned = performance.now() }).observe(btn, { attributes: true })
      const line = [...btn.closest('[role=dialog]').querySelectorAll('[aria-live]')].pop()
      new MutationObserver(() => { const s = line.textContent.trim(); if (s && s !== t.lines[t.lines.length - 1]) t.lines.push(s) }).observe(line, { childList: true, characterData: true, subtree: true })
    })
    const box = await speaker.boundingBox()
    await speaker.tap(); await p.waitForTimeout(150)
    await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await p.waitForTimeout(1100)
    const t = await p.evaluate(() => window.__t)
    const after = { pressed: await speaker.getAttribute('aria-pressed'), busy: await speaker.getAttribute('aria-busy') }
    const took = t.turned !== undefined && t.down !== undefined ? t.turned - t.down : NaN
    console.log(`${scheme}: one tap turns Speaker pressed and busy at once (${Number.isNaN(took) ? '-' : Math.round(took)} ms):`, took >= 0 && took <= 100)
    console.log(`${scheme}: and says where the call is going, then where it is (${t.lines.join(' / ')}):`, t.lines[0] === 'Switching to the loudspeaker…' && t.lines[t.lines.length - 1] === 'On the loudspeaker' && after.pressed === 'true' && after.busy === 'false')
    console.log(`${scheme}: a second tap 150 ms later (${t.clicks} taps reached it) is let go, one more microphone opened (${(await mics()).join(', ')}):`, t.clicks === 2 && JSON.stringify(await mics()) === JSON.stringify(['default', 'Headset earpiece', 'Speakerphone']))
    // The pressed Speaker: a white circle, its icon dark (the app's own ink, near white in dark, is the control).
    const c = await speaker.evaluate((btn) => {
      // Any CSS colour (the icon's is oklch) read back as its pixel.
      const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
      const lum = (s) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = s; pen.fillRect(0, 0, 1, 1); const [r, g, b] = pen.getImageData(0, 0, 1, 1).data; return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 }
      const ink = document.createElement('span'); ink.className = 'text-ink'; document.body.append(ink)
      const inkColour = getComputedStyle(ink).color; ink.remove()
      const s = getComputedStyle(btn)
      return { icon: s.color, back: s.backgroundColor, iconLum: lum(s.color), backLum: lum(s.backgroundColor), ink: inkColour, inkLum: lum(inkColour) }
    })
    console.log(`${scheme}: the pressed Speaker's icon is dark on white (${c.icon} on ${c.back}; the app's ink is ${c.ink}):`, c.iconLum < 0.25 && c.backLum > 0.9 && (scheme === 'light' || c.inkLum > 0.75))
  }
  await call.getByRole('button', { name: 'End call' }).click().catch(() => {}); await p.waitForTimeout(500)
  await ctx.close()
}
await b.close()
