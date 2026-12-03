// The same checks in WebKit, the engine every iPhone browser uses, as an iPhone 15 with Impulse on its Home
// Screen: the page draws with no errors, a swipe replies, a vertical drag scrolls, press and hold opens the
// menu, a reaction lands, a message sends and slides in. Touches are dispatched as the page receives them.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const CHAT_GROUP = process.env.CHAT_GROUP ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
const { webkit, devices } = require('playwright-core')
const token = CHAT_SESSION
const out = OUT
const base = CHAT_BASE
const b = await webkit.launch()
const ctx = await b.newContext({ ...devices['iPhone 15'] })
await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => {
  const real = window.matchMedia.bind(window)
  window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
  Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' })
  Object.defineProperty(navigator, 'standalone', { get: () => true })
  try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  // A stand-in for the phone's report of the visible area, so a keyboard can be "opened" from the test.
  const vv = new EventTarget()
  let kb = 0
  Object.assign(vv, { offsetTop: 0, offsetLeft: 0, scale: 1 })
  Object.defineProperty(vv, 'height', { get: () => window.innerHeight - kb })
  Object.defineProperty(vv, 'width', { get: () => window.innerWidth })
  Object.defineProperty(window, 'visualViewport', { get: () => vv })
  window.__keyboard = (h, pan = 0) => { kb = h; vv.offsetTop = pan; vv.dispatchEvent(new Event('resize')); vv.dispatchEvent(new Event('scroll')) }
})
const p = await ctx.newPage()
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()) })
await p.goto(base + '/chat', { waitUntil: 'networkidle' })
await p.waitForTimeout(1200)
console.log('engine:', await p.evaluate(() => navigator.userAgent.match(/AppleWebKit\/[\d.]+/)?.[0]), '| look:', await p.locator('[data-look]').first().getAttribute('data-look'))
await p.screenshot({ path: `${out}/wk-chat.png` })
// The header's round buttons keep clear of the page's top edge, which on an installed iPhone app can be the very
// top of the page (the status bar is drawn above it): flush, their top border was cut off.
console.log('the header buttons keep clear of the top edge:', await p.evaluate(() => document.querySelector('button[aria-label="Back to chats"]').getBoundingClientRect().top >= 8))
// Touches, as the page receives them.
const drag = (sel, path, hold = 0) => p.evaluate(async ({ sel, path, hold }) => {
  const row = [...document.querySelectorAll('[data-swipe]')].find((e) => e.textContent.includes(sel))
  // Where a finger lands on the message: on an iPhone that is the switch over its bubble (lib/switch-scroll.ts).
  const el = row.querySelector('input[data-swipe-switch]') ?? row
  const r = el.getBoundingClientRect()
  const x0 = r.left + 60, y0 = r.top + r.height / 2
  const ev = (type, x, y) => {
    const e = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: y, identifier: 1, target: el }] })
    return el.dispatchEvent(e)
  }
  ev('touchstart', x0, y0)
  let mid = ''
  // At a finger's pace: the phone follows the switch from 200 ms on, and only then does a swipe buzz and arm.
  for (const [dx, dy] of path) { ev('touchmove', x0 + dx, y0 + dy); await new Promise((r) => setTimeout(r, 25)); mid = row.style.transform }
  if (hold) await new Promise((r) => setTimeout(r, hold))
  ev('touchend', x0 + path.at(-1)[0], y0 + path.at(-1)[1])
  return mid
}, { sel, path, hold })
const mid = await drag('Your flight 6E512', Array.from({ length: 15 }, (_, i) => [6 + i * 6, 1]))
await p.waitForTimeout(450)
console.log('swipe: mid-way the row is at', mid, '| reply bar', await p.getByRole('button', { name: 'Cancel reply' }).count() === 1, '| cursor in the field', await p.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'))
await p.screenshot({ path: `${out}/wk-reply.png` })
await p.getByRole('button', { name: 'Cancel reply' }).click()
await drag('Your flight 6E512', Array.from({ length: 12 }, (_, i) => [i * 2, 8 + i * 9]))
await p.waitForTimeout(300)
console.log('a vertical drag opens no reply:', await p.getByRole('button', { name: 'Cancel reply' }).count() === 0)
// A quick flick of 90 px, lifted before the phone follows the switch, replies (its buzz is the phone's own tap on
// the switch at the lift); a quick flick of 20 px is too short and does nothing.
for (const [step, want] of [[15, 1], [3.4, 0]]) {
  if (await p.getByRole('button', { name: 'Cancel reply' }).count()) await p.getByRole('button', { name: 'Cancel reply' }).click()
  await p.waitForTimeout(300)
  await p.evaluate(async (step) => {
    const row = [...document.querySelectorAll('[data-swipe]')].find((e) => e.textContent.includes('Thanks! Can you tell'))
    const el = row.querySelector('input[data-swipe-switch]') ?? row
    const r = el.getBoundingClientRect(), x0 = r.left + 30, y0 = r.top + r.height / 2
    const ev = (type, x) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: y0, identifier: 8, target: el }] }); el.dispatchEvent(e) }
    ev('touchstart', x0)
    for (let i = 1; i <= 6; i++) { ev('touchmove', x0 + i * step); await new Promise((res) => setTimeout(res, 8)) }
    ev('touchend', x0 + 6 * step)
  }, step)
  await p.waitForTimeout(450)
  const open = await p.getByRole('button', { name: 'Cancel reply' }).count()
  console.log(`a quick flick of ${Math.round(step * 6)} px ${want ? 'replies' : 'does nothing'}:`, open === want)
  if (open) await p.getByRole('button', { name: 'Cancel reply' }).click()
  await p.waitForTimeout(300)
}
// Past the arming point (the buzz), then drifting back before the lift: it buzzed, so it replies.
{
  await p.evaluate(async () => {
    const row = [...document.querySelectorAll('[data-swipe]')].find((e) => e.textContent.includes('Thanks! Can you tell'))
    const el = row.querySelector('input[data-swipe-switch]') ?? row
    const r = el.getBoundingClientRect(), x0 = r.left + 30, y0 = r.top + r.height / 2
    const ev = (type, x) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: y0, identifier: 9, target: el }] }); el.dispatchEvent(e) }
    ev('touchstart', x0)
    for (let i = 1; i <= 12; i++) { ev('touchmove', x0 + i * 7); await new Promise((res) => setTimeout(res, 25)) }
    for (let i = 1; i <= 4; i++) { ev('touchmove', x0 + 84 - i * 16); await new Promise((res) => setTimeout(res, 16)) }
    ev('touchend', x0 + 20)
  })
  await p.waitForTimeout(450)
  const open = await p.getByRole('button', { name: 'Cancel reply' }).count()
  console.log('past the arming point, then drifting back before the lift: it replies:', open === 1)
  if (open) await p.getByRole('button', { name: 'Cancel reply' }).click()
  await p.waitForTimeout(300)
}
// A quick, short swipe that stops (as at the screen's edge) before the phone follows the switch: it arms at the
// next small move after that, and replies.
{
  await p.evaluate(async () => {
    const row = [...document.querySelectorAll('[data-swipe]')].find((e) => e.textContent.includes('Thanks! Can you tell'))
    const el = row.querySelector('input[data-swipe-switch]') ?? row
    const r = el.getBoundingClientRect(), x0 = r.left + 30, y0 = r.top + r.height / 2
    const ev = (type, x) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: y0, identifier: 10, target: el }] }); el.dispatchEvent(e) }
    ev('touchstart', x0)
    for (let i = 1; i <= 4; i++) { ev('touchmove', x0 + i * 10); await new Promise((res) => setTimeout(res, 10)) }
    await new Promise((res) => setTimeout(res, 220))
    ev('touchmove', x0 + 37)
    ev('touchend', x0 + 37)
  })
  await p.waitForTimeout(450)
  const open = await p.getByRole('button', { name: 'Cancel reply' }).count()
  console.log('a quick 40 px swipe that rests, then moves a little: it replies:', open === 1)
  if (open) await p.getByRole('button', { name: 'Cancel reply' }).click()
  await p.waitForTimeout(300)
}
// Held until the menu opens, then slid right (to read under the magnifier): one gesture per touch, so no reply.
{
  const opened = await p.evaluate(async () => {
    const el = [...document.querySelectorAll('[data-swipe]')].find((e) => e.textContent.includes('Thanks! Can you tell'))
    const r = el.getBoundingClientRect(), x0 = r.left + 60, y0 = r.top + r.height / 2
    const touch = (type, x, y) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: y, identifier: 2, target: el }] }); el.dispatchEvent(e) }
    const ptr = (type, x, y) => el.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 9, clientX: x, clientY: y, bubbles: true, cancelable: true, isPrimary: true }))
    ptr('pointerdown', x0, y0); touch('touchstart', x0, y0)
    await new Promise((res) => setTimeout(res, 650))
    const menu = !!document.querySelector('[role=dialog][aria-label="Message actions"]')
    // The message is hidden under the menu's lifted copy; its switch must stay visible to the phone for the buzz.
    window.__switchVisible = getComputedStyle(el.querySelector('input[data-swipe-switch]')).visibility === 'visible' && getComputedStyle(el.querySelector('[data-bubble]')).visibility === 'hidden'
    for (let i = 1; i <= 15; i++) { ptr('pointermove', x0 + i * 7, y0); touch('touchmove', x0 + i * 7, y0); await new Promise((res) => setTimeout(res, 16)) }
    ptr('pointerup', x0 + 105, y0); touch('touchend', x0 + 105, y0)
    return menu
  })
  await p.waitForTimeout(450)
  const replied = await p.getByRole('button', { name: 'Cancel reply' }).count()
  console.log('held until the menu opened, then slid right: menu', opened, '| no reply as well:', opened && replied === 0)
  console.log('under the open menu the held message is hidden but its switch is not:', await p.evaluate(() => window.__switchVisible))
  await p.keyboard.press('Escape').catch(() => {})
  await p.mouse.click(5, 300).catch(() => {})
  await p.waitForTimeout(400)
  if (await p.getByRole('button', { name: 'Cancel reply' }).count()) await p.getByRole('button', { name: 'Cancel reply' }).click()
}
// Press and hold, through the pointer events a finger makes.
await p.evaluate(async () => {
  const el = [...document.querySelectorAll('[data-swipe]')].find((e) => e.textContent.includes('Your flight 6E512'))
  const r = el.getBoundingClientRect()
  const o = { pointerType: 'touch', pointerId: 7, clientX: r.left + 60, clientY: r.top + 20, bubbles: true, cancelable: true, isPrimary: true }
  el.dispatchEvent(new PointerEvent('pointerdown', o))
  await new Promise((r) => setTimeout(r, 650))
  el.dispatchEvent(new PointerEvent('pointerup', o))
})
await p.waitForTimeout(500)
console.log('press and hold: menu open', await p.getByRole('dialog', { name: 'Message actions' }).count() === 1)
// A finger still down must not start iOS's own text selection on an item ("More…"), with its own buzz.
{
  const free = await p.evaluate(() => [...document.querySelectorAll('[aria-label="Message actions"] *')].filter((e) => e.textContent.trim() && (getComputedStyle(e).webkitUserSelect || getComputedStyle(e).userSelect) !== 'none').map((e) => `${e.tagName} ${getComputedStyle(e).webkitUserSelect} "${e.textContent.trim().slice(0, 16)}"`))
  console.log('nothing in the menu can be selected:', free.length === 0, free.slice(0, 4).join(' | '))
}
await p.screenshot({ path: `${out}/wk-menu.png` })
console.log('menu parts:', JSON.stringify(await p.evaluate(() => [...document.querySelector('[aria-label="Message actions"]').children].map((c) => { const r = c.getBoundingClientRect(); const cs = getComputedStyle(c); return { cls: c.className.slice(-60), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), op: cs.opacity, tr: cs.transform.slice(0, 30) } }))))
await p.waitForTimeout(900)
await p.screenshot({ path: `${out}/wk-menu2.png` })
console.log('dialog box:', JSON.stringify(await p.evaluate(() => { const d = document.querySelector('[aria-label="Message actions"]'); const r = d.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, pos: getComputedStyle(d).position, parent: d.parentElement.className.slice(0, 60), ptr: getComputedStyle(d.parentElement).transform, pfilter: getComputedStyle(d.parentElement).filter } })))
// A 😮 left by an earlier run is taken off by the same tap, so the check is that the tap changed it.
const quick = p.getByRole('button', { name: /React 😮|Remove 😮/ })
const had = /^Remove/.test((await quick.getAttribute('aria-label')) ?? '')
await quick.click()
await p.waitForTimeout(1200)
const has = (await p.locator('[aria-label^="Reactions"]').filter({ hasText: '😮' }).count()) >= 1
console.log(`reaction ${had ? 'taken off' : 'on'} the message:`, has !== had)
await p.getByRole('textbox', { name: 'Message' }).fill('Ok from WebKit')
await p.getByRole('button', { name: 'Send' }).click()
await p.waitForTimeout(150)
console.log('a sent message slides in:', await p.locator('.chat-in-mine').count() >= 1)
await p.waitForTimeout(2500)
console.log('and is stored (ticks):', await p.locator('[id^="m-"]:has-text("Ok from WebKit") [aria-label="Delivered"], [id^="m-"]:has-text("Ok from WebKit") [aria-label="Read"]').count() >= 1)
await p.screenshot({ path: `${out}/wk-sent.png` })
// The keyboard, as the phone reports it: the visible area loses 300px, and the phone pans the page by 40px.
const state = () => p.evaluate(() => { const f = [...document.querySelectorAll('[data-look]')].at(-1); const s = document.querySelector('[role=log]'); const r = f.getBoundingClientRect(); const c = document.querySelector('textarea').getBoundingClientRect(); return { frameTop: Math.round(r.top), frameHeight: Math.round(r.height), fromBottom: Math.round(s.scrollHeight - s.scrollTop - s.clientHeight), composerBottom: Math.round(c.bottom), inner: innerHeight } })
await p.locator('[role=log]').evaluate((e) => (e.scrollTop = e.scrollHeight))
await p.waitForTimeout(200)
const closed = await state()
await p.evaluate(() => window.__keyboard(300, 40))
await p.waitForTimeout(600)
const open = await state()
console.log('keyboard closed:', JSON.stringify(closed))
console.log('keyboard open:  ', JSON.stringify(open))
console.log('the frame is exactly the visible area:', open.frameTop === 40 && open.frameHeight === closed.inner - 300, '| the newest message is still at the bottom:', open.fromBottom <= 1, '| the field sits', closed.inner - 300 + 40 - open.composerBottom, 'px above the keyboard')
await p.screenshot({ path: `${out}/wk-keyboard.png` })
// Scrolled up a little, the same messages stay in view from the bottom when the keyboard goes.
await p.locator('[role=log]').evaluate((e) => (e.scrollTop -= 120))
await p.waitForTimeout(150)
const before = await state()
await p.evaluate(() => window.__keyboard(0, 0))
await p.waitForTimeout(600)
const after = await state()
console.log('debug after:', await p.evaluate(() => { const f = [...document.querySelectorAll('[data-look]')].at(-1); return JSON.stringify({ style: f.style.height, tr: f.style.transition, comp: getComputedStyle(f).height, vv: visualViewport.height, inner: innerHeight, active: document.activeElement?.tagName }) }))
await p.waitForTimeout(1500)
console.log('debug later:', await p.evaluate(() => { const f = [...document.querySelectorAll('[data-look]')].at(-1); return JSON.stringify({ style: f.style.height, comp: getComputedStyle(f).height }) }))
console.log('scrolled up 120, then the keyboard closes: distance from the bottom', before.fromBottom, '->', after.fromBottom, '| frame back to full:', after.frameTop === 0 && after.frameHeight === after.inner, JSON.stringify(after))
const w = await p.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
console.log('nothing scrolls sideways:', !(w[0] > w[1]))
// The see-through text an iPhone's held finger selects (lib/haptics.ts holdBuzzArm) never outlives the touch.
console.log('no hold text left behind:', await p.evaluate(() => ![...document.body.children].some((e) => e.hasAttribute('data-hold-buzz'))))
await p.goto(base + '/chats', { waitUntil: 'networkidle' })
await p.screenshot({ path: `${out}/wk-list.png` })
await b.close()
console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'no page errors')
