// An installed Android app (display-mode standalone), opened fresh: from "/" and straight onto a chat (a
// notification, or Android restoring the app where it was). Back must reach the Chats list, not leave.
//
// The page takes Back itself (a close watcher) only on a chat with nothing beneath it: Chrome draws its picture of
// the page beneath during the back gesture only for a step back it makes itself. Everywhere else (a chat opened from
// the list, a panel over a chat) no close watcher is open, and the browser's own Back is used here.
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
    // How many close watchers the page has open: each would take Back from Chrome.
    const Real = window.CloseWatcher
    window.__watchers = 0
    if (Real) window.CloseWatcher = class extends Real {
      constructor(...a) {
        super(...a)
        window.__watchers++
        let gone = false
        const end = () => void (!gone && ((gone = true), window.__watchers--))
        this.addEventListener('close', end)
        this.end = end
      }
      destroy() {
        this.end()
        super.destroy()
      }
    }
  })
  const p = await ctx.newPage()
  await p.goto(base + start, { waitUntil: 'load' }); await p.waitForTimeout(2000)
  const at = new URL(p.url()).pathname
  const len = await p.evaluate(() => history.length)
  const watched = await p.evaluate(() => window.__watchers)
  // Android's Back, as Chrome delivers it to a close watcher: a close request (Esc in the test browser).
  await p.keyboard.press('Escape'); await p.waitForTimeout(800)
  const after = new URL(p.url()).pathname
  const listWatchers = await p.evaluate(() => window.__watchers)
  // From the list, a chat: the list is beneath, so no close watcher, and the browser's Back reaches the list.
  await p.getByText('Impulse', { exact: true }).first().click(); await p.waitForTimeout(1200)
  const fromList = await p.evaluate(() => window.__watchers)
  // A panel over it (its info): still none; Back closes the panel first, then leaves the chat for the list.
  await p.getByRole('button', { name: /open info/ }).click(); await p.waitForTimeout(600)
  const open = await p.getByText('Media, links and docs').count()
  const panelWatchers = await p.evaluate(() => window.__watchers)
  await p.goBack(); await p.waitForTimeout(700)
  const closed = (await p.getByText('Media, links and docs').count()) === 0 && new URL(p.url()).pathname.startsWith('/chat')
  await p.goBack(); await p.waitForTimeout(800)
  const panel = open > 0 && closed && new URL(p.url()).pathname === '/chats' && fromList === 0 && panelWatchers === 0
  // A chat again and its back arrow: still the list (no extra entries).
  await p.getByText('Impulse', { exact: true }).first().click(); await p.waitForTimeout(1200); await p.getByRole('button', { name: 'Back to chats' }).click(); await p.waitForTimeout(800)
  const again = new URL(p.url()).pathname
  // A panel over a chat with nothing beneath: the panel's step is beneath it now, so the close watcher goes while it
  // is open and comes back once it closes.
  await p.goto(base + '/chat', { waitUntil: 'load' }).catch(() => {}); await p.waitForTimeout(1500)
  const aloneAgain = await p.evaluate(() => window.__watchers)
  await p.getByRole('button', { name: /open info/ }).click(); await p.waitForTimeout(600)
  const overAlone = await p.evaluate(() => window.__watchers)
  await p.goBack(); await p.waitForTimeout(700)
  const backAlone = await p.evaluate(() => window.__watchers)
  await p.keyboard.press('Escape'); await p.waitForTimeout(800)
  const alonePanel = { aloneAgain, overAlone, backAlone, at: new URL(p.url()).pathname }
  console.log(`opened at ${start}: showing ${at}, history ${len}, close watchers ${watched}, after Back: ${after} | chat then its back arrow: ${again}`)
  // From its icon (/) the app now stays on the list, as WhatsApp does (owner, 2026-12-08), with no close watcher, so
  // Android's Back leaves the app as it does from WhatsApp's list. From a chat's address it opens on the chat.
  if (start === '/') console.log(`opened at /: the app stays on the list, which has no close watcher:`, at === '/chats' && watched === 0)
  else console.log(`opened at ${start}: Android's Back (a close request, no tap first) reaches the list, and the list has no close watcher:`, at.startsWith('/chat') && watched === 1 && after === '/chats' && listWatchers === 0)
  console.log(`opened at ${start}: a chat opened from the list, and a panel over it, leave Back to Chrome (no close watcher); Back closes the panel first, then reaches the list:`, panel, panel ? '' : JSON.stringify({ open, closed, fromList, panelWatchers }))
  console.log(`opened at ${start}: a panel over a chat with nothing beneath takes the close watcher away while open, and Back then reaches the list:`, aloneAgain === 1 && overAlone === 0 && backAlone === 1 && alonePanel.at === '/chats', JSON.stringify(alonePanel))
  await ctx.close()
}
await b.close()
