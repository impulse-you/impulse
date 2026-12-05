// Call rows line up with messages on a computer (the owner's screenshot, 2026-12-05: his last message sat well in
// from the right while the call rows above it ran nearly to the edge). At 1440 and at 900 wide, outgoing calls and
// outgoing messages end at one right edge, and incoming calls and incoming messages start at one left edge.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const b = await chromium.launch()
for (const width of [1440, 900]) {
  const ctx = await b.newContext({ viewport: { width, height: 900 } })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  const edges = () => p.evaluate(() => {
    const calls = [...document.querySelectorAll('[data-run] > button.chat-hover-ring')]
    const msgs = [...document.querySelectorAll('.chat-msg [data-bubble]')]
    const out = (e) => e.closest('.chat-msg').classList.contains('flex-row-reverse')
    return {
      callOut: calls.filter((c) => c.parentElement.classList.contains('justify-end')).map((c) => c.getBoundingClientRect().right),
      callIn: calls.filter((c) => c.parentElement.classList.contains('justify-start')).map((c) => c.getBoundingClientRect().left),
      msgOut: msgs.filter(out).map((e) => e.getBoundingClientRect().right),
      msgIn: msgs.filter((e) => !out(e)).map((e) => e.getBoundingClientRect().left),
      rows: document.querySelectorAll('[data-swipe]').length,
    }
  })
  // Older pages until there are calls both ways, as checks add messages that push the seeded calls up.
  let e = await edges()
  for (let n = 0; n < 6 && !(e.callOut.length && e.callIn.length); n++) {
    await p.evaluate(() => document.querySelector('[data-swipe]')?.scrollIntoView({ block: 'start' }))
    let grew = false
    for (let t = 0; t < 10 && !grew; t++) (await p.waitForTimeout(500), (grew = (await edges()).rows > e.rows))
    if (!grew) break
    await p.waitForTimeout(500); e = await edges()
  }
  const uniq = (a) => [...new Set(a.map((v) => Math.round(v)))]
  const one = (a) => a.length > 0 && Math.max(...a) - Math.min(...a) < 1
  console.log(`${width} wide: outgoing calls and messages end at one right edge (calls ${uniq(e.callOut).join(',') || '-'} of ${e.callOut.length}, messages ${uniq(e.msgOut).join(',') || '-'} of ${e.msgOut.length}):`, e.callOut.length > 0 && e.msgOut.length > 0 && one([...e.callOut, ...e.msgOut]))
  console.log(`${width} wide: incoming calls and messages start at one left edge (calls ${uniq(e.callIn).join(',') || '-'} of ${e.callIn.length}, messages ${uniq(e.msgIn).join(',') || '-'} of ${e.msgIn.length}):`, e.callIn.length > 0 && e.msgIn.length > 0 && one([...e.callIn, ...e.msgIn]))
  await ctx.close()
}
await b.close()
