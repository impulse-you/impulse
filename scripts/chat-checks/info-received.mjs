// Message info for a received message too (the owner, 2026-12-05), in one row: "Received on …" (the app it came on)
// with the day and time on the line under it, not a "Received" row and a "Received on" row, and no "Sent from" or
// "Delivered". One's own message keeps Read, Delivered and "Sent from". Opened from the long-press menu's Info on an
// iPhone and on Android, and on a computer by a click on the message's time, which shows the hand.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const MENU = '[role=dialog][aria-label="Message actions"]'
const INFO = '[aria-label="Message info"]'
for (const [name, engine, device, setup] of [
  ['iPhone', webkit, devices['iPhone 15'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }],
  ['Android', chromium, devices['Pixel 7'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)) }],
  ['computer', chromium, { viewport: { width: 1440, height: 900 } }, null],
]) {
  const b = await engine.launch()
  const ctx = await b.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  if (setup) await ctx.addInitScript(setup)
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  for (const mine of [false, true]) {
    // The latest message with words from Impulse, or from the person.
    const index = await p.evaluate((mine) => {
      const rows = [...document.querySelectorAll('[data-swipe]')]
      const row = rows.filter((e) => { const m = e.querySelector('.chat-msg'); return m && m.classList.contains('flex-row-reverse') === mine && m.querySelector('[data-bubble]')?.textContent.trim().length > 12 && m.querySelector('[data-meta]') }).pop()
      return row ? rows.indexOf(row) : -1
    }, mine)
    const who = mine ? 'own' : 'received'
    if (index < 0) { console.log(`${name}: a ${who} message with words to open:`, false); continue }
    let pointer = ''
    if (name === 'computer') {
      const time = p.locator('[data-swipe]').nth(index).locator('[data-meta]').filter({ visible: true }).last()
      await time.scrollIntoViewIfNeeded(); pointer = await time.evaluate((e) => getComputedStyle(e).cursor)
      await time.click(); await p.waitForTimeout(800)
    } else {
      await p.evaluate(async (i) => {
        const el = document.querySelectorAll('[data-swipe]')[i]
        el.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 400))
        const r = el.querySelector('[data-bubble]').getBoundingClientRect()
        const o = { pointerType: 'touch', pointerId: 1, clientX: r.left + r.width / 2, clientY: r.top + Math.min(20, r.height / 2), bubbles: true, cancelable: true, isPrimary: true }
        el.dispatchEvent(new PointerEvent('pointerdown', o)); await new Promise((r) => setTimeout(r, 650)); el.dispatchEvent(new PointerEvent('pointerup', o))
      }, index)
      await p.locator(`${MENU} button`).filter({ hasText: /^\s*Info\s*$/ }).waitFor({ timeout: 5000 }).catch(() => {})
      await p.waitForTimeout(600)
      await p.locator(`${MENU} button`).filter({ hasText: /^\s*Info\s*$/ }).click(); await p.waitForTimeout(1000)
    }
    // The rows under the message (the message itself is drawn on the wallpaper above them, with its own time).
    const r = await p.evaluate((sel) => {
      const panel = document.querySelector(sel)
      const rows = panel?.querySelector('.chat-wallpaper')?.nextElementSibling
      if (!rows) return null
      // The elements that hold words of their own (a label may sit beside its icon).
      const leaves = (el) => [...el.querySelectorAll('*')].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
      const each = [...rows.children].map((row) => {
        const bits = leaves(row)
        const label = bits[0], when = bits.find((e) => e !== label && /\d{1,2}:\d{2}/.test(e.textContent))
        return { text: row.textContent.replace(/\s+/g, ' ').trim(), under: !!label && !!when && when.getBoundingClientRect().top >= label.getBoundingClientRect().bottom - 1 }
      })
      return { each, all: rows.textContent }
    }, INFO)
    if (!mine) {
      console.log(`${name}: a received message's info opens (${r ? r.each.map((x) => x.text).join(' / ') : '-'}):`, !!r)
      console.log(`${name}: it has one row, "Received on …", with the day and time under it:`, !!r && r.each.length === 1 && /^Received on \S/.test(r.each[0].text) && r.each[0].under)
      console.log(`${name}: and no "Sent from" or "Delivered" or "Read":`, !!r && !/Sent from|Delivered|Read\b/.test(r.all))
      if (name === 'computer') console.log(`computer: the received message's time shows the hand (${pointer}):`, pointer === 'pointer')
    } else {
      const labels = r ? r.each.map((x) => x.text) : []
      console.log(`${name}: one's own message's info has Read, Delivered and "Sent from" (${labels.join(' / ')}):`, labels.length === 3 && /^Read/.test(labels[0]) && /^Delivered/.test(labels[1]) && /^Sent from/.test(labels[2]))
    }
    // Back to the chat.
    if (name === 'computer') await p.keyboard.press('Escape')
    else await p.locator(INFO).getByRole('button', { name: 'Back' }).click()
    await p.waitForTimeout(800)
    if (await p.locator(INFO).count()) { await p.goBack(); await p.waitForTimeout(800) }
  }
  await b.close()
}
