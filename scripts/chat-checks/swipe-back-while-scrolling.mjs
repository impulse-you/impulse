// An iPhone's swipe back from a chat while the chat is still scrolling from a flick (the owner's recording,
// 2026-12-12). The phone slid the chat away and showed the list, and then the page slid the chat away a second time
// over it. The finger that stops a moving scroll is never shown to the page, so the page saw no touch at the edge
// and took the step back for one that needed its own slide.
//
// So on an iPhone the page slides only for a step it asked for itself (lib/back.ts watchSteps): a row tapped slides
// the chat in, the arrow at the top slides it out, and a step back with no touch seen at all, as that swipe is, moves
// nothing more. Here the step back is taken with no touch, which is what the page sees of that swipe. The phone's own
// slide cannot be made here, so what is read is whether the page starts a slide of its own.
//
//   CHAT_BASE=http://localhost:3117 CHAT_SESSION=<token> node scripts/chat-checks/swipe-back-while-scrolling.mjs
//
// Every line ends in true when it passes. It runs in WebKit when that is installed, and otherwise in Chromium told
// that it is an iPhone, which is said.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const base = process.env.CHAT_BASE ?? 'http://localhost:3110'
const token = process.env.CHAT_SESSION ?? ''
let failed = false
const say = (line, ok, detail) => {
  console.log(`${line}:`, ok)
  if (!ok) (failed = true), detail !== undefined && console.log('   ', JSON.stringify(detail))
}

let browser
let engine = 'WebKit'
try {
  browser = await webkit.launch()
} catch {
  engine = 'Chromium as an iPhone (WebKit is not installed on this machine)'
  browser = await chromium.launch()
}
console.log(`engine: ${engine}`)
const ctx = await browser.newContext({ ...devices['iPhone 15'] })
await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' })
  // Chromium says it is a desktop Chrome by having this, which an iPhone's browser does not (lib/install.ts).
  try { delete Navigator.prototype.userAgentData } catch {}
  const real = window.matchMedia.bind(window)
  window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  // Every slide the page starts, by its kind.
  window.__slides = []
  const start = document.startViewTransition?.bind(document)
  if (start) document.startViewTransition = (o) => (window.__slides.push(typeof o === 'object' && o ? (o.types ?? []).join(',') : ''), start(o))
})
const p = await ctx.newPage()
const slides = () => p.evaluate(() => window.__slides.splice(0))
const path = () => new URL(p.url()).pathname
const openChat = async () => {
  await p.getByRole('link', { name: /Impulse/ }).first().click()
  await p.waitForURL(/\/chat(\/|$)/, { timeout: 8000 })
  await p.waitForTimeout(900)
}

await p.goto(base + '/chats', { waitUntil: 'networkidle' })
await p.waitForTimeout(1200)
const can = await p.evaluate(() => typeof document.startViewTransition === 'function')
await slides()
await openChat()
const into = await slides()
say('a row tapped opens the chat with the slide in (where the browser can slide)', path().startsWith('/chat') && (!can || into.includes('chat-in')), { can, into })

// The swipe during a scroll, as the page sees it: the chat set scrolling, then a step back with no touch at all.
await p.evaluate(() => { const el = [...document.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 200 && getComputedStyle(e).overflowY !== 'visible'); el?.scrollBy({ top: -600, behavior: 'smooth' }) })
await p.waitForTimeout(80)
await p.evaluate(() => history.back())
await p.waitForURL(/\/chats$/, { timeout: 8000 }).catch(() => {})
await p.waitForTimeout(900)
const swiped = await slides()
say('a step back the page did not ask for lands on the list', path() === '/chats', path())
say('and the page starts no slide of its own for it', swiped.length === 0, swiped)

// The arrow at the top of the chat is the page's own step: it slides out.
await openChat()
await slides()
await p.getByRole('button', { name: /Back/ }).first().click()
await p.waitForURL(/\/chats$/, { timeout: 8000 }).catch(() => {})
await p.waitForTimeout(900)
const arrow = await slides()
say('the arrow at the top still slides the chat out', path() === '/chats' && (!can || arrow.includes('chat-out')), { can, arrow })

// And the swipe forward to the chat, a step the page did not ask for either.
await p.evaluate(() => history.forward())
await p.waitForURL(/\/chat(\/|$)/, { timeout: 8000 }).catch(() => {})
await p.waitForTimeout(900)
const forward = await slides()
say('a step forward the page did not ask for starts no slide either', path().startsWith('/chat') && forward.length === 0, forward)

await browser.close()
process.exit(failed ? 1 : 0)
