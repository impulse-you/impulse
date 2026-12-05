// Chat's live stream (web/src/lib/live.ts, src/web/live.ts) in real engines: two devices of the same person, both on
// the group chat. A message sent on one shows on the other within about a second, and while the stream is up the
// second page asks for nothing on a timer: no /api/chat, /api/chats or /api/chat/unread until something changes.
// Then the chats list, which is asked for again at once. iPhone (WebKit), Android (Chromium) and a
// computer (Chromium).
import { createRequire } from 'node:module'
const base = process.env.CHAT_BASE ?? 'http://localhost:3110'
const token = process.env.CHAT_SESSION ?? ''
const group = process.env.CHAT_GROUP ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')

const POLLS = /^\/api\/(chat|chats|chat\/unread)(\?|$)/
async function check(name, launch, options, device, listPath) {
  const b = await launch()
  // A window each, as two devices: a page put behind another in the same window counts as hidden.
  const page = async () => {
    const ctx = await b.newContext(options)
    await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
    await ctx.addInitScript(dress, device)
    return ctx.newPage()
  }
  const writer = await page()
  const reader = await page()
  const asked = []
  reader.on('request', (r) => {
    const u = new URL(r.url())
    if (u.pathname.startsWith('/api/')) asked.push(u.pathname + u.search)
  })
  await writer.goto(`${base}/chat/${group}`, { waitUntil: 'load' })
  await reader.goto(`${base}/chat/${group}`, { waitUntil: 'load' })
  await reader.waitForTimeout(2500)
  console.log(`${name}: the reading page opened its stream:`, asked.some((p) => p.startsWith('/api/chat/stream')))
  asked.length = 0
  await reader.waitForTimeout(8000)
  const idle = asked.filter((p) => POLLS.test(p))
  console.log(`${name}: in 8 s with nothing new it asked ${idle.length} time(s) (${idle.join(' ') || 'none'}), so none:`, idle.length === 0)

  const send = async (words) => {
    await writer.getByRole('textbox', { name: 'Message', exact: true }).fill(words)
    const t0 = Date.now()
    await writer.getByRole('button', { name: 'Send', exact: true }).click()
    return t0
  }
  const words = `Live on ${name} ${Date.now() % 100000}`
  const t0 = await send(words)
  await reader.getByText(words).first().waitFor({ timeout: 8000 })
  const ms = Date.now() - t0
  console.log(`${name}: the message showed on the other page after ${ms} ms, within about a second:`, ms <= 1200)
  const after = asked.filter((p) => POLLS.test(p))
  console.log(`${name}: it was asked for because the stream said so (${after.length} asks):`, after.length > 0 && after.length <= 6)

  // The chats list: asked for again as soon as the stream says the group changed. Its row then shows the new message,
  // or "typing…" while Impulse works on a reply to it (the worker is off on a check server, so the reply never comes).
  await reader.goto(`${base}${listPath}`, { waitUntil: 'load' })
  await reader.waitForTimeout(2500)
  asked.length = 0
  const words2 = `List on ${name} ${Date.now() % 100000}`
  const t1 = await send(words2)
  while (!asked.includes('/api/chats') && Date.now() - t1 < 8000) await reader.waitForTimeout(20)
  const ms2 = Date.now() - t1
  console.log(`${name}: the list was asked for again after ${ms2} ms, within about a second:`, ms2 <= 1200)
  await reader.waitForTimeout(500)
  const row = await reader.locator(`li[data-id="${group}"]`).innerText()
  console.log(`${name}: its row shows the new message or Impulse typing a reply:`, row.includes(words2) || row.includes('typing…'))
  await b.close()
}

// Runs in the page, so it takes what it needs as its argument (a closure's variables do not go with it).
const dress = ({ platform, installed }) => {
  Object.defineProperty(navigator, 'platform', { get: () => platform })
  // Chat is offered on a phone only in the installed app.
  if (installed) {
    Object.defineProperty(navigator, 'standalone', { get: () => true })
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
  }
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
}
await check('iPhone', () => webkit.launch(), { ...devices['iPhone 15'] }, { platform: 'iPhone', installed: true }, '/chats')
await check('Android', () => chromium.launch(), { ...devices['Pixel 7'] }, { platform: 'Linux armv8l', installed: true }, '/chats')
await check('computer', () => chromium.launch(), { viewport: { width: 1280, height: 800 } }, { platform: 'MacIntel', installed: false }, '/chat')
