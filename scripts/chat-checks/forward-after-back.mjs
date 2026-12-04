// Back from a chat opened out of a panel over the list (Starred) passes the panel's leftover step and lands on the
// list; Forward then reopens the chat, passing that step the other way (review of PR #243: it was sent straight back).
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
await p.goto(CHAT_BASE + '/chats', { waitUntil: 'load' }); await p.waitForTimeout(1800)
// One starred message to open (starring is the person's own mark, so the check leaves it starred, as it found none).
await p.evaluate(async () => {
  const r = await (await fetch('/api/chat', { credentials: 'include' })).json()
  const m = (r.items ?? []).filter((i) => i.kind === 'text').pop()
  if (m) await fetch('/api/chat/star', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: m.id, on: true }) })
})
await p.getByRole('button', { name: 'More options' }).first().click(); await p.waitForTimeout(400)
await p.getByRole('menuitem', { name: 'Starred messages' }).click(); await p.waitForTimeout(900)
const hit = p.locator('button.block.w-full').first()
await hit.click(); await p.waitForTimeout(1500)
const opened = new URL(p.url()).pathname
await p.goBack(); await p.waitForTimeout(1200)
const back = new URL(p.url()).pathname
await p.goForward(); await p.waitForTimeout(1500)
const forward = new URL(p.url()).pathname
console.log(`a starred message opens ${opened}, Back lands on ${back}, Forward reopens it:`, /^\/chat/.test(opened) && back === '/chats' && forward === opened)
await b.close()
