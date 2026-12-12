// Threads in the person's own chat (issue #374), on an Android phone and a computer. Reply in a message's menu puts
// "Reply in thread" over the field, sending opens the thread at /chat/topic/<id> with only its messages, Back goes to
// the chat, where the line under the thread's run says "2 messages" and opens it again, and the strip's cross closes it.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright-core')
const base = CHAT_BASE
const b = await chromium.launch()
const ARM = () => Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
for (const [name, device] of [['android', devices['Pixel 7']], ['computer', { viewport: { width: 1280, height: 820 } }]]) {
  const ctx = await b.newContext({ ...device })
  if (name === 'android') await ctx.addInitScript(ARM)
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => {
    // The installed app (from the home screen), where a phone has its chat.
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  })
  const p = await ctx.newPage()
  await p.goto(base + '/chats', { waitUntil: 'load' }); await p.waitForTimeout(1500)
  // Opened from the list by a tap, as a person does, so the chat has a step beneath it.
  await p.getByText('Impulse', { exact: true }).first().click(); await p.waitForTimeout(1500)
  const stamp = Date.now() % 100000
  const words = `Threads check ${name} ${stamp}`
  // A message of its own to reply to, in no thread yet, once the server has stored it.
  const root = `Threads root ${name} ${stamp}`
  await p.getByRole('textbox').last().click()
  await p.keyboard.type(root)
  await p.getByRole('button', { name: 'Send' }).click()
  await p.waitForFunction((t) => [...document.querySelectorAll('[data-swipe]')].some((m) => m.textContent.includes(t) && !m.closest('[id^="m-p:"]')), root, { timeout: 8000 }).catch(() => {})
  await p.waitForTimeout(800)
  // Its menu, as a hold (or a right-click) opens it.
  const opened = await p.evaluate((t) => {
    const m = [...document.querySelectorAll('[data-swipe]')].filter((x) => x.textContent.includes(t)).at(-1)
    m?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }))
    return !!m
  }, root)
  await p.waitForTimeout(500)
  await p.getByRole('menuitem', { name: 'Reply' }).or(p.getByRole('button', { name: 'Reply', exact: true })).first().click({ timeout: 3000 }).catch(() => {})
  await p.waitForTimeout(500)
  const strip = await p.getByText('Reply in thread', { exact: true }).count()
  await p.keyboard.type(words)
  await p.getByRole('button', { name: 'Send' }).click()
  await p.waitForURL(/\/chat\/topic\//, { timeout: 8000 }).catch(() => {})
  await p.waitForTimeout(1500)
  const inThread = new URL(p.url()).pathname
  const shown = await p.evaluate(() => document.querySelectorAll('[data-swipe]').length)
  const mine = await p.getByText(words).count()
  await p.screenshot({ path: `${OUT}/threads-${name}-thread.png` })
  // Back goes to the chat the thread was opened over.
  await p.goBack(); await p.waitForTimeout(1500)
  const back = new URL(p.url()).pathname
  // The line under the run of the thread's two messages, the newest in the chat.
  const line = p.getByRole('link', { name: /2 messages/ }).last()
  const lines = await line.count()
  await p.screenshot({ path: `${OUT}/threads-${name}-chat.png` })
  await line.click().catch(() => {}); await p.waitForTimeout(1500)
  const again = new URL(p.url()).pathname
  // The strip's cross closes the thread.
  await p.getByRole('button', { name: 'Close thread' }).last().click().catch(() => {}); await p.waitForTimeout(1500)
  // It stays closed: nothing sent before pulls the person back into it.
  await p.waitForTimeout(2500)
  const closed = new URL(p.url()).pathname
  console.log(`${name}: menu opened ${opened}, strip says Reply in thread ${strip === 1}, sent opens the thread ${inThread.startsWith('/chat/topic/')}, thread shows only its two messages ${shown === 2 && mine === 1}, Back reaches the chat ${back === '/chat'}, its line opens the same thread ${lines >= 1 && again === inThread}, the cross closes it, and it stays closed ${closed === '/chat'}`)
  await ctx.close()
}
await b.close()
