// An installed Android app (display-mode standalone), opened fresh: from "/" and straight onto a chat (a
// notification, or Android restoring the app where it was). Back must reach the Chats list, not leave.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
// A real Android phone reports an ARM chip; the test browser reports x86 unless told.
const ARM = () => Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
const { chromium, devices } = require('playwright-core')
const token = CHAT_SESSION
const base = CHAT_BASE
const b = await chromium.launch()
for (const start of ['/', '/chat']) {
  const ctx = await b.newContext({ ...devices['Pixel 7'] })
  await ctx.addInitScript(ARM)
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => {
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  })
  const p = await ctx.newPage()
  await p.goto(base + start, { waitUntil: 'load' }); await p.waitForTimeout(2000)
  const at = new URL(p.url()).pathname
  const len = await p.evaluate(() => history.length)
  // Android's Back, as Chrome delivers it: a close request (Esc in the test browser), which a page that opened its
  // chat by itself, without a tap, cannot reach through the history (Chrome skips such entries on its own Back).
  await p.keyboard.press('Escape'); await p.waitForTimeout(800)
  const after = new URL(p.url()).pathname
  // A panel over the chat (its info): Back closes the panel first, then leaves the chat for the list.
  let panel = ''
  if (start === '/') {
    await p.getByText('Impulse', { exact: true }).first().click(); await p.waitForTimeout(1200)
    await p.getByRole('button', { name: /open info/ }).click(); await p.waitForTimeout(600)
    const open = await p.getByText('Media, links and docs').count()
    await p.keyboard.press('Escape'); await p.waitForTimeout(700)
    const closed = (await p.getByText('Media, links and docs').count()) === 0 && new URL(p.url()).pathname.startsWith('/chat')
    await p.keyboard.press('Escape'); await p.waitForTimeout(800)
    panel = String(open > 0 && closed && new URL(p.url()).pathname === '/chats')
  }
  // From the list, a chat again and Back once more: still the list (no extra entries).
  let again = ''
  if (after === '/chats') { await p.getByText('Impulse', { exact: true }).first().click(); await p.waitForTimeout(1200); await p.getByRole('button', { name: 'Back to chats' }).click(); await p.waitForTimeout(800); again = ' | chat then its back arrow: ' + new URL(p.url()).pathname }
  // A reload of the chat does not stack another list.
  await p.goto(base + '/chat', { waitUntil: 'load' }).catch(() => {}); await p.waitForTimeout(800)
  console.log(`opened at ${start}: showing ${at}, history ${len}, after Back: ${after}${again}`)
  console.log(`opened at ${start}: Android's Back (a close request, no tap first) reaches the list:`, at.startsWith('/chat') && after === '/chats')
  if (panel) console.log(`opened at ${start}: Back closes a panel over the chat first, then reaches the list:`, panel === 'true')
  await ctx.close()
}
await b.close()
