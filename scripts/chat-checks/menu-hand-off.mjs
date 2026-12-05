// Info, Forward and Delete open only once the long-press menu has gone (the owner's recording on an iPhone,
// 2026-12-05: after long press and Info, a swipe back showed the menu still over the chat in its preview). An iPhone
// keeps a picture of the page for the swipe back as the next screen's history step is made, so the frames drawn just
// before that step must hold the chat alone. Each frame's dialogs are noted, and history.pushState is wrapped to see
// the frames before each step. Back from each returns to the chat with nothing left open.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, devices } = require('playwright-core')
const MENU = '[role=dialog][aria-label="Message actions"]'
const b = await webkit.launch()
const ctx = await b.newContext({ ...devices['iPhone 15'], viewport: { width: 393, height: 852 } })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' })
  Object.defineProperty(navigator, 'standalone', { get: () => true })
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  // What each frame held: the dialogs on the page as it was drawn ("chat" for none).
  const look = () => [...document.querySelectorAll('[role=dialog], [role=alertdialog]')].map((d) => (d.getAttribute('aria-label') === 'Message actions' ? 'menu' : d.getAttribute('aria-label') || 'dialog')).join('+') || 'chat'
  window.__frames = []
  window.__pushes = []
  const tick = () => { window.__frames = [...window.__frames.slice(-5), look()]; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  const push = history.pushState.bind(history)
  history.pushState = (...a) => { window.__pushes.push({ before: window.__frames.slice(-4), now: look() }); return push(...a) }
})
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
for (const [action, opens] of [['Info', 'Message info'], ['Forward', 'Forward to'], ['Delete', 'Delete message?']]) {
  // The latest message from Impulse with words, held.
  await p.evaluate(async () => {
    const el = [...document.querySelectorAll('[data-swipe]')].filter((e) => { const m = e.querySelector('.chat-msg'); return m && !m.classList.contains('flex-row-reverse') && m.querySelector('[data-bubble]')?.textContent.trim().length > 12 }).pop()
    el.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 400))
    const r = el.querySelector('[data-bubble]').getBoundingClientRect()
    const o = { pointerType: 'touch', pointerId: 1, clientX: r.left + r.width / 2, clientY: r.top + Math.min(20, r.height / 2), bubbles: true, cancelable: true, isPrimary: true }
    el.dispatchEvent(new PointerEvent('pointerdown', o)); await new Promise((r) => setTimeout(r, 650)); el.dispatchEvent(new PointerEvent('pointerup', o))
  })
  await p.locator(MENU).waitFor({ timeout: 5000 }).catch(() => {})
  await p.waitForTimeout(800)
  // Only the steps made from here on.
  const held = await p.evaluate(([sel, action]) => {
    window.__pushes = []
    const row = [...document.querySelectorAll(`${sel} button`)].find((x) => x.textContent.trim() === action)
    row?.click()
    // The frames are seen: the menu is in the last one drawn.
    return { row: !!row, seen: window.__frames[window.__frames.length - 1] }
  }, [MENU, action])
  await p.waitForTimeout(1200)
  const pushes = await p.evaluate(() => window.__pushes)
  const step = pushes.find((x) => x.now.split('+').includes(opens))
  const open = await p.locator(`[role=dialog][aria-label="${opens}"]`).count()
  console.log(`iPhone: ${action} from the menu opens "${opens}", with a history step (${pushes.length} made; the frame drawn at the tap held ${held.seen}):`, held.row && held.seen === 'menu' && open === 1 && !!step)
  // The new screen's own first frames are set aside; the two drawn before them hold the chat alone, as the hand-off
  // waits two frames after the menu has gone (before the fix: menu, menu, then the new screen).
  const before = step ? step.before.slice() : []
  while (before.length && before[before.length - 1] === opens) before.pop()
  console.log(`iPhone: the two frames before its step held the chat without the menu (${step ? step.before.join(' | ') : '-'}):`, before.length >= 2 && before.slice(-2).every((f) => f === 'chat'))
  await p.goBack(); await p.waitForTimeout(900)
  const left = await p.evaluate(() => [...document.querySelectorAll('[role=dialog], [role=alertdialog]')].map((d) => d.getAttribute('aria-label') || 'dialog'))
  const path = new URL(p.url()).pathname
  console.log(`iPhone: Back from it returns to the chat (${path}, open: ${left.join(', ') || 'nothing'}):`, path === '/chat' && left.length === 0)
}
await b.close()
