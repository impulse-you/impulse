// Swipe to reply buzzes on an iPhone through the phone's own switch over each message (lib/switch-scroll.ts). This
// checks what a simulator can: a switch fits every message (a voice note's play button and bar lie above it), a touch between messages is not on one,
// a drag up or down from a message scrolls the conversation with the finger, and at the end of a tap the switch
// stands aside (turned off, letting touches through) so the tap reaches the message and the phone does not buzz.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, devices } = require('playwright-core')
const b = await webkit.launch()
const ctx = await b.newContext({ ...devices['iPhone 15'] })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }); try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
const r = await p.evaluate(async () => {
  const bubbles = [...document.querySelectorAll('[data-bubble]')]
  const sw = (b) => b.querySelector(':scope > input[data-swipe-switch][switch]')
  const fits = bubbles.filter(sw).every((b) => { const s = sw(b).getBoundingClientRect(), r = b.getBoundingClientRect(); return Math.abs(s.width - r.width) < 1 && Math.abs(s.height - r.height) < 1 })
  // A voice note has one too, with its play button and its bar above it.
  const top = (e) => { const r = e.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return e === h || e.contains(h) }
  const voice = bubbles.filter((b) => b.querySelector('[role=slider]'))
  let voiceFree = voice.every(sw)
  for (const b of voice.slice(-1)) { b.scrollIntoView({ block: 'center' }); await new Promise((res) => setTimeout(res, 100)); voiceFree = voiceFree && top(b.querySelector('[role=slider]')) && top(b.querySelector('button[aria-label="Play voice note"]')) }
  const textHas = bubbles.filter((b) => b.querySelector('p')).every(sw)
  const one = bubbles.filter(sw).find((b) => { const r = b.getBoundingClientRect(); return r.top > 150 && r.bottom < innerHeight - 120 })
  const el = sw(one), rr = one.getBoundingClientRect(), x0 = rr.left + rr.width / 2, y0 = rr.top + rr.height / 2
  const row = one.closest('.chat-msg').getBoundingClientRect()
  const between = document.elementFromPoint(row.left + 4, row.top - 3)
  // Returns false when something on the page cancelled the event (which would also stop the switch, and its buzz).
  const touch = (type, x, y) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: y, identifier: 4, target: el }] }); return el.dispatchEvent(e) }
  const log = document.querySelector('[role=log]')
  // Up and down from a message: the conversation follows the finger.
  const before = log.scrollTop
  touch('touchstart', x0, y0)
  for (let i = 1; i <= 8; i++) { touch('touchmove', x0, y0 + i * 10); await new Promise((res) => setTimeout(res, 16)) }
  const followed = Math.round(before - log.scrollTop)
  touch('touchend', x0, y0 + 80)
  await new Promise((res) => setTimeout(res, 50))
  // A tap: the phone's own click is called off and what lies under the finger is clicked from the lift; the switch
  // is made anew (in place, enabled, off) so it cannot take later taps.
  let clicked
  const seen = (ev) => (clicked = ev.target)
  document.addEventListener('click', seen, true)
  const now = one.getBoundingClientRect(), tx = now.left + now.width / 2, ty = now.top + now.height / 2
  touch('touchstart', tx, ty)
  const notCalledOff = touch('touchend', tx, ty)
  document.removeEventListener('click', seen, true)
  const aside = !notCalledOff && !!clicked && clicked !== el && one.contains(clicked)
  const back = !el.disabled && el.style.pointerEvents === '' && el.style.width === '' && el.hasAttribute('switch') && !el.checked
  // A tap on a link inside a message reaches the link.
  const link = [...document.querySelectorAll('[data-bubble] a[href]')].find((a) => a.closest('[data-bubble]').querySelector(':scope > input[data-swipe-switch]'))
  let linkClicked = !link
  if (link) {
    link.scrollIntoView({ block: 'center' })
    await new Promise((res) => setTimeout(res, 100))
    const lr = link.getBoundingClientRect(), lsw = link.closest('[data-bubble]').querySelector(':scope > input[data-swipe-switch]')
    const onLink = (ev) => { if (link.contains(ev.target)) { linkClicked = true; ev.preventDefault() } }
    document.addEventListener('click', onLink, true)
    const lt = (type) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: lr.left + 6, clientY: lr.top + lr.height / 2, identifier: 5, target: lsw }] }); lsw.dispatchEvent(e) }
    lt('touchstart'); lt('touchend')
    document.removeEventListener('click', onLink, true)
  }
  // A tap on a voice note's play icon (a drawn shape, on a message with no switch) presses its play button, once.
  const play = document.querySelector('button[aria-label="Play voice note"]')
  let playClicks = 0
  if (play) {
    play.scrollIntoView({ block: 'center' })
    await new Promise((res) => setTimeout(res, 100))
    const icon = play.querySelector('svg'), ir = icon.getBoundingClientRect()
    const count = (ev) => { if (play.contains(ev.target)) { playClicks++; ev.stopPropagation(); ev.preventDefault() } }
    document.addEventListener('click', count, true)
    const pt = (type) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: ir.left + ir.width / 2, clientY: ir.top + ir.height / 2, identifier: 6, target: icon }] }); icon.dispatchEvent(e) }
    pt('touchstart'); pt('touchend')
    document.removeEventListener('click', count, true)
  }
  const playOk = !play || playClicks === 1
  // A swipe right: the switch is only moved out of reach once WebKit follows it (200 ms), else it never turns on.
  touch('touchstart', x0 - 40, y0)
  let uncancelled = true
  for (let i = 1; i <= 6; i++) { uncancelled = touch('touchmove', x0 - 40 + i * 14, y0) && uncancelled; await new Promise((res) => setTimeout(res, 16)) }
  // Where the finger sits on the switch, as a share of its width: short of the middle until the swipe arms.
  const sits = (x) => { const r = el.getBoundingClientRect(); return (x - r.left) / r.width }
  const earlySits = sits(x0 - 40 + 84)
  await new Promise((res) => setTimeout(res, 250))
  touch('touchmove', x0 - 40 + 90, y0)
  const lateSits = sits(x0 - 40 + 90)
  // Drifting back after it armed: still past the middle (no second buzz), and still armed.
  touch('touchmove', x0 - 40 + 30, y0)
  const backSits = sits(x0 - 40 + 30)
  const stillOn = el.dataset.swipeOn === '1'
  touch('touchend', x0 + 50, y0)
  await new Promise((res) => setTimeout(res, 600))
  // Held until the menu opened: the switch is moved under the still finger to past its middle, so the finger's next
  // tremble turns it on (the hold's buzz); it then stays on to the lift.
  touch('touchstart', x0, y0)
  const at = parseFloat(el.style.left), w = parseFloat(el.style.width)
  one.closest('[data-swipe]').dispatchEvent(new CustomEvent('holdstart', { bubbles: true }))
  const past = (x0 - one.getBoundingClientRect().left) - parseFloat(el.style.left) > w / 2
  const fingerBefore = (x0 - one.getBoundingClientRect().left) - at < w / 2
  // Its lift is left to WebKit (not called off), which counts a tap on the switch there: the buzz for a still thumb.
  const liftLeft = touch('touchend', x0, y0)
  const heldStays = past && fingerBefore && !el.disabled && liftLeft
  await new Promise((res) => setTimeout(res, 600))
  return { fits, voiceFree, textHas, betweenIsNotSwitch: !between?.matches('input[data-swipe-switch]'), followed, aside, back, linkClicked, playOk, early: earlySits < 0.4, late: lateSits > 0.6 && backSits > 0.6 && stillOn, heldStays, uncancelled }
})
console.log('a switch fits every message, with a voice note\'s play button and bar above it:', r.fits && r.voiceFree && r.textHas)
console.log('a touch between messages is not on a switch:', r.betweenIsNotSwitch)
console.log(`a drag down 80 px from a message scrolls the conversation ${r.followed} px:`, r.followed === 80)
console.log('a tap is passed on to what is under the finger, and the switch is made anew:', r.aside && r.back)
console.log('a tap on a link in a message reaches the link:', r.linkClicked)
console.log('a tap on a voice note\'s play icon presses play once:', r.playOk)
console.log('a swipe: the finger stays short of the switch\'s middle until it arms, and past it from then on:', r.early && r.late)
console.log('a swipe on the switch never stops its moves (the switch sees them, and buzzes):', r.uncancelled)
console.log('a hold that opened the menu: the switch is past its middle under the finger, and the lift is left to the phone (the buzz):', r.heldStays)
await b.close()
