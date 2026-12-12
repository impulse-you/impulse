// A tablet held upright is laid out as a phone is: one screen at a time (the owner, 2026-12-12: the list beside the
// conversation left the conversation a strip there). On its side, and on a computer, the list sits beside the
// conversation as before. The width where that changes is one number (web/src/lib/width.ts).
//
//   CHAT_BASE=http://localhost:3117 CHAT_SESSION=<token> node scripts/chat-checks/tablet-portrait.mjs [folder for pictures]
//
// Every line ends in true when it passes. It runs in Chromium at a tablet's sizes, told it is the installed app.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const base = process.env.CHAT_BASE ?? 'http://localhost:3110'
const token = process.env.CHAT_SESSION ?? ''
const out = process.argv[2]
let failed = false
const say = (line, ok, detail) => {
  console.log(`${line}:`, ok)
  if (!ok) (failed = true), detail !== undefined && console.log('   ', JSON.stringify(detail))
}

const SIZES = [
  ['a small tablet upright (744 wide)', { width: 744, height: 1133 }, 'one'],
  ['a tablet upright (834 wide)', { width: 834, height: 1194 }, 'one'],
  ['just under the change (899 wide)', { width: 899, height: 1100 }, 'one'],
  ['at the change (900 wide)', { width: 900, height: 1100 }, 'two'],
  ['a tablet on its side (1024 wide)', { width: 1024, height: 768 }, 'two'],
  ['a phone (390 wide)', { width: 390, height: 844 }, 'one'],
]
const browser = await chromium.launch()
for (const [name, viewport, want] of SIZES) {
  const ctx = await browser.newContext({ viewport, hasTouch: true, deviceScaleFactor: 2 })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => {
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  })
  const p = await ctx.newPage()
  const list = p.getByRole('heading', { name: 'Chats' })
  const field = p.getByPlaceholder(/Message|Type a message/).first()
  const seen = async (l) => (await l.count()) > 0 && (await l.first().isVisible().catch(() => false))
  await p.goto(base + '/chats', { waitUntil: 'networkidle' })
  await p.waitForTimeout(1000)
  if (want === 'one') {
    say(`${name}: the list is a screen of its own, with no conversation beside it`, new URL(p.url()).pathname === '/chats' && (await seen(list)) && !(await seen(field)), new URL(p.url()).pathname)
    if (out) await p.screenshot({ path: `${out}/tablet-${viewport.width}-list.png` })
    await p.getByRole('link', { name: /Impulse/ }).first().click()
    await p.waitForURL(/\/chat(\/|$)/, { timeout: 8000 }).catch(() => {})
    await p.waitForTimeout(900)
    const box = await field.boundingBox().catch(() => null)
    say(`${name}: a chat opens over the whole screen`, (await seen(field)) && !(await seen(list)) && !!box && box.x < 120, box)
    if (out) await p.screenshot({ path: `${out}/tablet-${viewport.width}-chat.png` })
    await p.goBack()
    await p.waitForURL(/\/chats$/, { timeout: 8000 }).catch(() => {})
    say(`${name}: Back returns to the list`, new URL(p.url()).pathname === '/chats', new URL(p.url()).pathname)
  } else {
    const box = await field.boundingBox().catch(() => null)
    say(`${name}: the list sits beside the conversation`, (await seen(list)) && (await seen(field)) && !!box && box.x > viewport.width * 0.25, { at: new URL(p.url()).pathname, box })
    if (out) await p.screenshot({ path: `${out}/tablet-${viewport.width}-both.png` })
  }
  await ctx.close()
}
await browser.close()
process.exit(failed ? 1 : 0)
