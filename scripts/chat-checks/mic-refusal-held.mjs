// Android: the microphone allowed for the site but refused as a press starts recording (review of PR #243). Off for
// Chrome on the phone ("Permission denied by system") points at Chrome's app settings, as Continue's refusal does, not
// at the site's; blocked for the site still points at Chrome's site settings.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const b = await chromium.launch()
for (const [message, expect] of [['Permission denied by system', 'The microphone is off for Chrome'], ['Permission denied', 'The microphone is blocked']]) {
  const ctx = await b.newContext({ ...devices['Pixel 7'] })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript((message) => {
    Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    navigator.permissions.query = async () => ({ state: 'granted' })
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException(message, 'NotAllowedError') }
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  }, message)
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
  await p.getByRole('button', { name: 'Record voice note' }).tap(); await p.waitForTimeout(800)
  const title = await p.getByRole('dialog').locator('h2').first().textContent().catch(() => null)
  console.log(`${message}, on a press, says "${expect}":`, title === expect)
  await ctx.close()
}
await b.close()
