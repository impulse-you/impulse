// A held message is lifted without its app label (the owner's screenshot, 2026-12-05: holding a message labelled "On
// WhatsApp" lifted the label with it, drawn over the dimmed messages behind). A message of each label ("On WhatsApp",
// "On Messages", "Email") is held in turn, on an iPhone and on Android: its lifted copy has no label, and its top is
// the top of the place that holds it.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const MENU = '[role=dialog][aria-label="Message actions"]'
for (const [name, engine, device, setup] of [['iPhone', webkit, devices['iPhone 15'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }], ['Android', chromium, devices['Pixel 7'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)) }]]) {
  const b = await engine.launch()
  const ctx = await b.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(setup)
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  // Labelled messages scroll up out of the latest page as checks add messages: older pages are loaded (by scrolling to
  // the top) until each kind of label is there, or there are no more.
  const kinds = () => p.evaluate(() => ({ rows: document.querySelectorAll('[data-swipe]').length, labels: [...new Set([...document.querySelectorAll('[data-bubble] > [data-chan]')].map((e) => e.textContent.trim()))] }))
  for (let n = 0; n < 8; n++) {
    const k = await kinds()
    if (['WhatsApp', 'Messages', 'Email'].every((w) => k.labels.some((l) => l.includes(w)))) break
    await p.evaluate(() => document.querySelector('[data-swipe]')?.scrollIntoView({ block: 'start' }))
    // Up to 5 s for the older page; none coming means there is no more.
    let grew = false
    for (let t = 0; t < 10 && !grew; t++) (await p.waitForTimeout(500), (grew = (await kinds()).rows > k.rows))
    if (!grew) break
    await p.waitForTimeout(500)
  }
  const count = await p.evaluate(() => document.querySelectorAll('[data-bubble] > [data-chan]').length)
  const results = []
  for (let i = 0; i < count; i++) {
    const label = await p.evaluate(async (i) => {
      const row = [...document.querySelectorAll('[data-swipe]')].filter((e) => e.querySelector('[data-bubble] > [data-chan]'))[i]
      row.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 400))
      const r = row.querySelector('[data-bubble]').getBoundingClientRect()
      const o = { pointerType: 'touch', pointerId: 1, clientX: r.left + r.width / 2, clientY: r.bottom - 15, bubbles: true, cancelable: true, isPrimary: true }
      row.dispatchEvent(new PointerEvent('pointerdown', o)); await new Promise((r) => setTimeout(r, 650)); row.dispatchEvent(new PointerEvent('pointerup', o))
      return row.querySelector('[data-chan]').textContent.trim()
    }, i)
    await p.waitForTimeout(900)
    const m = await p.evaluate((sel) => {
      const copy = document.querySelector(`${sel} [data-bubble]`)
      if (!copy) return null
      const c = copy.getBoundingClientRect(), h = copy.parentElement.getBoundingClientRect()
      return { carries: !!copy.querySelector('[data-chan]'), off: c.top - h.top }
    }, MENU)
    results.push({ label, ...m })
    await p.evaluate((sel) => document.querySelector(sel)?.click(), MENU); await p.waitForTimeout(500)
    if (await p.locator(MENU).count()) { await p.keyboard.press('Escape'); await p.waitForTimeout(400) }
  }
  const held = [...new Set(results.map((r) => r.label))].join(', ')
  console.log(`${name}: labelled messages held (${results.length}: ${held || 'none'}), each lifted:`, ['WhatsApp', 'Messages', 'Email'].every((w) => results.some((r) => r.label.includes(w))) && results.every((r) => r.off !== undefined))
  console.log(`${name}: no lifted copy carries its label:`, results.length > 0 && results.every((r) => r.off !== undefined && !r.carries))
  console.log(`${name}: each lifted copy's top is its holder's top (${results.map((r) => (r.off === undefined ? '-' : r.off.toFixed(1))).join(', ')} px off):`, results.length > 0 && results.every((r) => r.off !== undefined && Math.abs(r.off) < 1))
  await b.close()
}
