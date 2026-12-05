// Android: Continue in "Allow the microphone?" with the microphone busy says it could not be started, and that line
// goes by itself after a few seconds as every other line of the recorder's does (review of PR #243: it stayed).
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const b = await chromium.launch()
const ctx = await b.newContext({ ...devices['Pixel 7'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
  const real = window.matchMedia.bind(window)
  window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
  navigator.permissions.query = async () => ({ state: 'prompt' })
  navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Could not start audio source', 'NotReadableError') }
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
})
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
await p.getByRole('button', { name: 'Record voice note' }).tap(); await p.waitForTimeout(600)
await p.getByRole('button', { name: 'Continue' }).click(); await p.waitForTimeout(600)
const line = p.getByText(/could not be started/)
const shown = (await line.count()) > 0
await p.waitForTimeout(4500)
console.log('the busy line shows, then goes by itself:', shown && (await line.count()) === 0)
await b.close()
