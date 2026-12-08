// Where the installed app starts on a phone. From its icon (/): on the Chats list, with nothing pushed over it, as
// WhatsApp does (owner, 2026-12-08). From a notification (a chat's address): on that chat, with the list beneath it
// on an iPhone, drawn before the chat is pushed, so the swipe back shows it; Android opens on the chat by itself.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
// A real Android phone reports an ARM chip; the test browser reports x86 unless told (set in the page below).
const { chromium, webkit, devices } = require('playwright-core')
const token = CHAT_SESSION
const gid = CHAT_GROUP
const base = CHAT_BASE
for (const [name, eng, dev, ios] of [['iphone', webkit, devices['iPhone 15'], true], ['android', chromium, devices['Pixel 7'], false]]) {
  const b = await eng.launch()
  const ctx = await b.newContext({ ...dev })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript((ios) => {
    if (ios) { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }
    else Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
    window.__pushes = []
    const push = history.pushState.bind(history)
    history.pushState = (s, t, u) => {
      const row = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent === 'Goa trip')
      const r = row?.getBoundingClientRect()
      window.__pushes.push({ t: Math.round(performance.now()), mark: history.scrollRestoration, rows: document.querySelectorAll('li[data-id]').length, to: String(u), listRowVisible: !!r && r.width > 0 && r.top < innerHeight, at: location.pathname })
      return push(s, t, u)
    }
  }, ios)
  for (const [label, start] of [['first open, from /', '/'], ['again, from /', '/'], ['from a notification', '/chat/' + gid]]) {
    const p = await ctx.newPage()
    await p.evaluate?.(() => 0).catch(() => {})
    await p.goto(base + start, { waitUntil: 'load' }); await p.waitForTimeout(2200)
    const pushes = await p.evaluate(() => window.__pushes)
    const shown = new URL(p.url()).pathname + ' len ' + (await p.evaluate(() => history.length))
    if (start === '/') {
      const at = new URL(p.url()).pathname
      const rows = await p.locator('li[data-id]').count()
      console.log(`${name} ${label}: stays on the Chats list with its chats and nothing pushed over it: ${at === '/chats' && pushes.length === 0 && rows > 0}`)
    } else if (ios) {
      const first = pushes[0]
      const ok = pushes.length === 1 && !!first && first.listRowVisible && first.rows > 0 && first.at === '/chats'
      await p.goBack({ timeout: 3000 }).catch(() => {}); await p.waitForTimeout(800)
      console.log(`${name} ${label}: the chat is pushed once over the drawn list, and Back goes to the list: ${ok && new URL(p.url()).pathname === '/chats'}`)
    } else {
      // Android opens straight on the chat with no list drawn first, and its Back (heard by the close watcher, as
      // Escape is in a test browser) goes to the list.
      const chatAt = new URL(p.url()).pathname
      const straight = pushes.length === 0 && chatAt === start
      await p.keyboard.press('Escape'); await p.waitForTimeout(800)
      console.log(`${name} ${label}: opened straight on ${chatAt} with no list first: ${straight}; Back to the list: ${new URL(p.url()).pathname === '/chats'}`)
    }
    await p.close()
  }
  await ctx.close(); await b.close()
}
