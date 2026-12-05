// Android: the microphone refused in each of Chrome's ways, after Impulse's own "Allow the microphone?" and its
// Continue. Off for Chrome on the phone ("Permission denied by system") points at Chrome's app settings, not Impulse's
// (the owner, 2026-12-05); blocked for the site points at Chrome's site settings; busy is not called blocked.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const b = await chromium.launch()
for (const [name, message, expect] of [['NotAllowedError', 'Permission denied by system', 'The microphone is off for Chrome'], ['NotAllowedError', 'Permission denied', 'The microphone is blocked'], ['NotReadableError', 'Could not start audio source', null]]) {
  const ctx = await b.newContext({ ...devices['Pixel 7'] })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(([name, message]) => {
    Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    navigator.permissions.query = async () => ({ state: 'prompt' })
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException(message, name) }
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  }, [name, message])
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2000)
  await p.getByRole('button', { name: /voice|record|mic/i }).last().tap(); await p.waitForTimeout(600)
  await p.getByRole('button', { name: 'Continue' }).click(); await p.waitForTimeout(600)
  // The "could not start" line is read at once: it clears after 4.5 s, and a wait for a dialog that is not there
  // would outlast it.
  const line = (await p.getByText(/could not be started/).count()) > 0
  const title = await p.getByRole('dialog').locator('h2').first().textContent({ timeout: 1000 }).catch(() => null)
  const body = await p.getByRole('dialog').textContent({ timeout: 1000 }).catch(() => '')
  if (expect) console.log(`${message}: "${expect}"`, title === expect, expect === 'The microphone is blocked' ? body.includes(new URL(CHAT_BASE).host) && !body.includes('App info') : body.includes('Apps › Chrome'))
  else console.log(`${message}: no "blocked" dialog, a line saying it could not start:`, title === null, line)
  await ctx.close()
}
await b.close()
