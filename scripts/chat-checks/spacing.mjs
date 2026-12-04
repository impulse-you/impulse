// Nothing in a conversation touches or overlaps the next thing (issue #242). Measures what is drawn, not the
// markup: for each message, call row and note, the box around everything it paints, then the gap to the next one.
// Runs every chat in the list on an iPhone, an Android phone and a computer, light and dark.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const base = CHAT_BASE
const MIN_GAP = 2

const iphone = () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }
const android = () => {
  Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
  const real = window.matchMedia.bind(window)
  window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
}
const runs = [
  ['iPhone', webkit, { ...devices['iPhone 15'] }, iphone],
  ['Android', chromium, { ...devices['Pixel 7'] }, android],
  ['computer', chromium, { viewport: { width: 1440, height: 900 } }, null],
]

for (const [name, engine, device, setup] of runs) {
  const b = await engine.launch()
  for (const colorScheme of ['light', 'dark']) {
    const ctx = await b.newContext({ ...device, colorScheme })
    await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: base, httpOnly: true, sameSite: 'Lax' }])
    await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
    if (setup) await ctx.addInitScript(setup)
    const p = await ctx.newPage()
    await p.goto(base + '/chats', { waitUntil: 'networkidle' }); await p.waitForTimeout(1000)
    const ids = await p.evaluate(() => [...document.querySelectorAll('li[data-id]')].map((l) => l.dataset.id))
    for (const id of ids) {
      await p.goto(base + (id === 'impulse' ? '/chat' : `/chat/${id}`), { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
      const faults = await p.evaluate((min) => {
        // The painted box of a row: the union of its own box and every visible descendant's, each cut to what the
        // parents that crop (overflow other than visible) let show, as a map's tiles are cut to its frame.
        const painted = (el) => {
          let t = Infinity, b = -Infinity
          for (const e of [el, ...el.querySelectorAll('*')]) {
            const r = e.getBoundingClientRect()
            if (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden') continue
            let top = r.top, bottom = r.bottom
            for (let a = e.parentElement; a && a !== el.parentElement; a = a.parentElement) {
              if (getComputedStyle(a).overflowY === 'visible') continue
              const c = a.getBoundingClientRect(); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom)
            }
            if (bottom <= top) continue
            t = Math.min(t, top); b = Math.max(b, bottom)
          }
          return { t, b }
        }
        const rows = [...document.querySelectorAll('[id^="m-"]')].map((e) => ({ e, ...painted(e) })).sort((a, b) => a.t - b.t)
        const out = []
        for (let i = 0; i < rows.length - 1; i++) {
          const gap = Math.round(rows[i + 1].t - rows[i].b)
          if (gap < min) out.push(`${gap}px between "${rows[i].e.textContent.slice(0, 28)}" and "${rows[i + 1].e.textContent.slice(0, 28)}"`)
        }
        // No line of text runs past its bubble, and a reply's quote spans the bubble, 4px in from each edge.
        for (const blk of document.querySelectorAll('[data-bubble] > div')) {
          const br = blk.getBoundingClientRect()
          const walk = document.createTreeWalker(blk, NodeFilter.SHOW_TEXT)
          for (let t = walk.nextNode(); t; t = walk.nextNode()) {
            const rg = document.createRange(); rg.selectNodeContents(t)
            if ([...rg.getClientRects()].some((q) => q.right > br.right + 0.5)) { out.push(`"${t.textContent.slice(0, 24)}" runs past its bubble`); break }
          }
          for (const q of blk.querySelectorAll(':scope > div > button[class*="rounded-[7px]"]')) {
            const qr = q.getBoundingClientRect()
            if (Math.abs(qr.left - br.left - 4) > 1 || Math.abs(br.right - qr.right - 4) > 1) out.push(`a quote ${Math.round(qr.width)}px wide in a ${Math.round(br.width)}px bubble`)
          }
        }
        // WhatsApp's spacing, the same for every kind (text, voice, a call, a card, a quote): 4px from the message
        // before within one sender's run, 12px where the sender changes (on an iPhone 4.5 and 13, measured on the
        // owner's screenshots), and more only under a message's reactions.
        const runs = [...document.querySelectorAll('[data-run]')]
        for (let i = 1; i < runs.length; i++) {
          const prev = runs[i - 1], here = runs[i]
          if (prev.parentElement?.parentElement !== here.parentElement?.parentElement && !prev.closest('[id^="m-"]')?.nextElementSibling?.contains(here)) continue
          if (prev.querySelector('[aria-label^="Reactions"]')) continue
          const gap = Math.round((here.getBoundingClientRect().top - prev.getBoundingClientRect().bottom) * 2) / 2
          const ios = navigator.platform === 'iPhone'
          const want = here.dataset.run === 'start' ? (ios ? 13 : 12) : ios ? 4.5 : 4
          if (Math.abs(gap - want) > 0.5) out.push(`${gap}px (not ${want}) before "${here.textContent.slice(0, 24)}"`)
        }
        return { count: rows.length, out }
      }, MIN_GAP)
      console.log(`${name} ${colorScheme} ${id === 'impulse' ? 'Impulse' : 'group'} (${faults.count} items) clear of each other, text inside, quotes full width: ${faults.out.length === 0}`)
      for (const f of faults.out) console.log('   ' + f)
    }
    await ctx.close()
  }
  await b.close()
}
