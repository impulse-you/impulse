// The phones' quick reactions over a held message (the owner's screenshots, 2026-12-05): seven emoji and a "+", the
// last emoji clear of the "+" (it sat under it), and the grey circle behind the one chosen clear of it too (with the
// clap chosen the circle ran into the "+"). On Android the bar is WhatsApp's pill, 365 by 61 (the screen's width less
// 16 on a narrower phone), with no outline ring. The test browser's emoji are wider than a phone's, so these are
// measured as boxes and gaps. The clap it puts on a message is taken back.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
// A message from Impulse that no other check reacts to.
const HELD = 'Here is your album'
const BAR = '[role=dialog][aria-label="Message actions"]'
for (const [name, engine, device, setup] of [['iPhone', webkit, devices['iPhone 15'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }], ['Android', chromium, devices['Pixel 7'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)) }]]) {
  const b = await engine.launch()
  const ctx = await b.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(setup)
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  const hold = async () => {
    await p.evaluate(async (words) => {
      const el = [...document.querySelectorAll('[data-swipe]')].filter((e) => e.textContent.includes(words)).pop()
      el.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 400))
      const r = el.getBoundingClientRect()
      const o = { pointerType: 'touch', pointerId: 1, clientX: r.left + 60, clientY: r.top + 20, bubbles: true, cancelable: true, isPrimary: true }
      el.dispatchEvent(new PointerEvent('pointerdown', o)); await new Promise((r) => setTimeout(r, 650)); el.dispatchEvent(new PointerEvent('pointerup', o))
    }, HELD)
    await p.locator(`${BAR} [aria-label="More reactions"]`).waitFor(); await p.waitForTimeout(900)
  }
  // An emoji in the bar, or behind its "+" when it is not one of the seven.
  const press = async (label) => {
    if (!(await p.locator(`${BAR} [aria-label="${label}"]`).count())) { await p.locator(`${BAR} [aria-label="More reactions"]`).click(); await p.waitForTimeout(600) }
    await p.locator(`${BAR} [aria-label="${label}"]`).click(); await p.waitForTimeout(1500)
  }
  const mine = () => p.evaluate((sel) => document.querySelector(`${sel} [aria-label^="Remove "]`)?.getAttribute('aria-label').slice(7) ?? '', BAR)
  await hold()
  // The person's own reaction as it was (a clap left by a run that stopped half way counts as none).
  const before = (await mine()).replace('👏', '')
  try {
    const m = await p.evaluate((sel) => {
      const plusEl = document.querySelector(`${sel} [aria-label="More reactions"]`), barEl = plusEl.parentElement
      const plus = plusEl.getBoundingClientRect(), bar = barEl.getBoundingClientRect()
      const emoji = [...barEl.querySelectorAll('[aria-label^="React "], [aria-label^="Remove "]')]
      const glyph = (e) => { const r = document.createRange(); r.selectNodeContents(e.querySelector('span') ?? e); return r.getBoundingClientRect() }
      // A ring is drawn as a shadow with no offset and no blur, only a spread.
      const ring = (e) => getComputedStyle(e).boxShadow.split(/,(?![^(]*\))/).some((s) => { const px = (s.replace(/[a-z-]+\([^)]*\)/g, '').match(/-?[\d.]+px/g) ?? []).map(parseFloat); return px.length === 4 && px[0] === 0 && px[1] === 0 && px[2] === 0 && px[3] > 0 && !/rgba\([^)]*,\s*0\)|\/\s*0\)|transparent/.test(s) })
      // The same reading on an element that does carry a ring, to know it would be seen.
      const probe = document.createElement('div'); probe.className = 'ring-1 ring-[var(--chat-line)]'; barEl.parentElement.append(probe)
      const seen = ring(probe); probe.remove()
      const cs = getComputedStyle(barEl)
      return { n: emoji.length, w: bar.width, h: bar.height, want: Math.min(365.3, innerWidth - 16), clear: emoji.length ? plus.left - glyph(emoji[emoji.length - 1]).right : -1, plusIn: plus.right <= bar.right && plus.left > bar.left, ring: ring(barEl), seen, edged: cs.outlineStyle !== 'none' || parseFloat(cs.borderTopWidth) > 0 }
    }, BAR)
    console.log(`${name}: the bar over a held message has seven emoji and a "+" inside it (${m.n}):`, m.n === 7 && m.plusIn)
    console.log(`${name}: the last emoji ends left of the "+" (${m.clear.toFixed(1)} px clear):`, m.clear > 0)
    if (name === 'Android') {
      console.log(`Android: the bar is WhatsApp's pill, about 365 by 61 (${m.w.toFixed(1)} by ${m.h.toFixed(1)}, wanted ${m.want.toFixed(1)} across):`, Math.abs(m.w - m.want) <= 1.5 && Math.abs(m.h - 61.3) <= 1.5)
      console.log('Android: the bar has no outline ring (and a ring would be seen):', !m.ring && !m.edged && m.seen)
    }
    if ((await mine()) !== '👏') { await press('React 👏'); await hold() }
    const g = await p.evaluate((sel) => {
      const circle = document.querySelector(`${sel} [aria-label="Remove 👏"] span`), plus = document.querySelector(`${sel} [aria-label="More reactions"]`).getBoundingClientRect()
      if (!circle) return null
      const c = circle.getBoundingClientRect()
      return { gap: plus.left - c.right, drawn: !/rgba\([^)]*,\s*0\)|transparent/.test(getComputedStyle(circle).backgroundColor), round: Math.abs(c.width - c.height) < 0.5 && parseFloat(getComputedStyle(circle).borderRadius) >= c.width / 2 }
    }, BAR)
    console.log(`${name}: with the clap chosen its grey circle ends left of the "+" (${g ? g.gap.toFixed(1) : '-'} px clear):`, !!g && g.drawn && g.round && g.gap >= 4)
  } finally {
    // Put the message's reaction back as it was.
    if (!(await p.locator(BAR).count())) await hold()
    const now = await mine()
    if (before && now !== before) await press(`React ${before}`)
    else if (!before && now) await press(`Remove ${now}`)
    else { await p.keyboard.press('Escape'); await p.waitForTimeout(600) }
  }
  await hold()
  console.log(`${name}: the message's reaction is as it was before:`, (await mine()) === before)
  await p.keyboard.press('Escape'); await p.waitForTimeout(400)
  await b.close()
}
