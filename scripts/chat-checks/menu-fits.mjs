// A message held at the foot of the screen keeps its whole menu on screen (the owner's screenshots, 2026-12-05: on
// Android a received message's menu ran off the foot of the screen, Delete cut off, as the room kept for it left out
// its Info row). Several received and several sent messages are held there in turn, on an iPhone the size of the
// owner's (393 by 852) and on Android with Share offered as Chrome on Android does (its tallest menu); the menu's last
// row (Delete on Android, "More…" on an iPhone) is wholly inside what is shown each time.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const MENU = '[role=dialog][aria-label="Message actions"]'
for (const [name, engine, device, setup, last] of [
  ['iPhone', webkit, { ...devices['iPhone 15'], viewport: { width: 393, height: 852 } }, () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }, 'More…'],
  ['Android', chromium, devices['Pixel 7'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); navigator.share = async () => {}; const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)) }, 'Delete'],
]) {
  const b = await engine.launch()
  const ctx = await b.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(setup)
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  // The latest six of each side with words or a file in a bubble, one of each kind of start (not six alike).
  const picks = await p.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-swipe]')].filter((e) => e.querySelector('.chat-msg [data-bubble]'))
    const side = (mine) => {
      const seen = new Set(), out = []
      for (const e of rows.slice().reverse()) {
        if (!!e.querySelector('.chat-msg.flex-row-reverse') !== mine) continue
        const key = e.querySelector('[data-bubble]').textContent.trim().slice(0, 12)
        if (seen.has(key)) continue
        seen.add(key); out.push(rows.indexOf(e))
        if (out.length === 6) break
      }
      return out
    }
    return { theirs: side(false), mine: side(true) }
  })
  for (const [who, list] of [['received', picks.theirs], ['sent', picks.mine]]) {
    let opened = 0, fits = 0, worst = Infinity
    for (const i of list) {
      await p.evaluate(async (i) => {
        const el = [...document.querySelectorAll('[data-swipe]')].filter((e) => e.querySelector('.chat-msg [data-bubble]'))[i]
        el.scrollIntoView({ block: 'end' }); await new Promise((r) => setTimeout(r, 400))
        const r = el.getBoundingClientRect(), h = window.visualViewport?.height ?? innerHeight
        const o = { pointerType: 'touch', pointerId: 1, clientX: r.left + r.width / 2, clientY: Math.max(r.top + 10, Math.min(r.bottom - 10, h - 120)), bubbles: true, cancelable: true, isPrimary: true }
        el.dispatchEvent(new PointerEvent('pointerdown', o)); await new Promise((r) => setTimeout(r, 650)); el.dispatchEvent(new PointerEvent('pointerup', o))
      }, i)
      await p.waitForTimeout(900)
      const m = await p.evaluate(([sel, last]) => {
        const buttons = [...document.querySelectorAll(`${sel} button`)].filter((b) => b.getBoundingClientRect().width > 0)
        const end = buttons[buttons.length - 1]
        if (!end || end.textContent.trim() !== last) return null
        const r = end.getBoundingClientRect(), vv = window.visualViewport
        const top = vv?.offsetTop ?? 0, bottom = top + (vv?.height ?? innerHeight)
        return { inside: r.top >= top && r.bottom <= bottom, room: bottom - r.bottom }
      }, [MENU, last])
      if (m) (opened++, (fits += m.inside ? 1 : 0), (worst = Math.min(worst, m.room)))
      // A tap outside closes it.
      await p.evaluate((sel) => document.querySelector(sel)?.click(), MENU); await p.waitForTimeout(500)
      if (await p.locator(MENU).count()) { await p.keyboard.press('Escape'); await p.waitForTimeout(400) }
    }
    console.log(`${name}: ${list.length} ${who} messages held at the foot of the screen open a menu ending in "${last}" (${opened}):`, list.length >= 3 && opened === list.length)
    console.log(`${name}: its "${last}" is wholly on screen each time (${fits} of ${opened}, least room below it ${Number.isFinite(worst) ? Math.round(worst) : '-'} px):`, opened > 0 && fits === opened)
  }
  await b.close()
}
