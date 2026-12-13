// The look of the web client, as numbers: for every element on a set of screens, its computed corner, text size,
// line height, shadow and transition, in light and dark, on a computer and a phone. Used to prove a change to the
// design system's plumbing changes nothing on screen (diff two dumps), rather than judging pictures by eye.
//
//   CHAT_SESSION=<token> CHAT_BASE=http://localhost:3110 node scripts/design/styles-dump.mjs > before.json
//   node scripts/design/styles-dump.mjs --diff before.json after.json
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const require = createRequire(import.meta.url)

if (process.argv[2] === '--diff') {
  const [a, b] = [JSON.parse(readFileSync(process.argv[3], 'utf8')), JSON.parse(readFileSync(process.argv[4], 'utf8'))]
  let changed = 0
  for (const view of Object.keys(a)) {
    const x = a[view]
    const y = b[view] ?? {}
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (JSON.stringify(x[key]) !== JSON.stringify(y[key])) {
        changed++
        if (changed <= 40) console.log(`${view} ${key}\n  before ${JSON.stringify(x[key])}\n  after  ${JSON.stringify(y[key])}`)
      }
    }
  }
  console.log(`${changed} element styles differ`)
  process.exit(changed ? 1 : 0)
}

const { chromium, devices } = require('playwright-core')
const base = process.env.CHAT_BASE ?? 'http://localhost:3110'
const PAGES = ['/chat', '/chats', '/settings', '/settings/general', '/settings/privacy', '/vault', '/connections', '/invites']
const b = await chromium.launch()
const out = {}
for (const [device, ctxOpts] of [['computer', { viewport: { width: 1280, height: 900 } }], ['phone', { ...devices['Pixel 7'] }]]) {
  for (const scheme of ['light', 'dark']) {
    const ctx = await b.newContext({ ...ctxOpts, colorScheme: scheme })
    await ctx.addInitScript((phone) => {
      if (!phone) return
      Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
      const real = window.matchMedia.bind(window)
      window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
      try { localStorage.setItem('impulse:push-asked', '1') } catch {}
    }, device === 'phone')
    await ctx.addCookies([{ name: 'imp_s', value: process.env.CHAT_SESSION, url: base, httpOnly: true, sameSite: 'Lax' }])
    const p = await ctx.newPage()
    for (const path of PAGES) {
      await p.goto(base + path, { waitUntil: 'load' })
      await p.waitForTimeout(1800)
      out[`${device}/${scheme}${path}`] = await p.evaluate(() => {
        const r = {}
        const seen = new Map()
        for (const e of document.body.querySelectorAll('*')) {
          if (!(e instanceof HTMLElement || e instanceof SVGElement)) continue
          const rect = e.getBoundingClientRect()
          if (!rect.width && !rect.height) continue
          // A path of tags and classes names the element, counted when the same path repeats.
          const parts = []
          for (let n = e; n && n !== document.body && parts.length < 5; n = n.parentElement) parts.unshift(n.tagName.toLowerCase())
          const cls = (e.getAttribute('class') ?? '').split(/\s+/).filter((c) => !/^(chat-in-|chat-landed|chat-landing)/.test(c)).sort().join('.')
          const id = `${parts.join('>')}.${cls}`
          const k = seen.get(id) ?? 0
          seen.set(id, k + 1)
          const s = getComputedStyle(e)
          r[`${id}#${k}`] = [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomLeftRadius, s.borderBottomRightRadius, s.fontSize, s.lineHeight, s.boxShadow, s.transitionDuration, s.transitionTimingFunction, s.animationDuration, s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft, s.marginTop, s.marginBottom, s.gap].join('|')
        }
        return r
      })
    }
    await ctx.close()
  }
}
await b.close()
process.stdout.write(JSON.stringify(out))
