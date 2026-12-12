// Draws the pictures chat apps show on the card for an invite link and a trusted-people link
// (web/public/brand/*-card.png, named in src/web/cards.ts): a heading, one line, a rule and the logotype, in
// the app's own type and colours, 1200 × 630. And the card of a page Impulse made (`page`): the name alone. Change the words below and run:
//
//   node scripts/brand-cards.ts            (all of them)
//   node scripts/brand-cards.ts trusted    (one)
//
// It needs Chromium at /usr/bin/chromium (or CHROMIUM=/path).
import { LIGHT } from '../shared/tokens.ts'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'

const CARDS: Record<string, { heading: string; line: string }> = {
  invite: { heading: 'You’re invited to Impulse', line: 'An assistant you text. It gets things done.' },
  trusted: { heading: 'Join as my trusted contact', line: 'So our assistants can sort things out between us.' },
}

const pub = new URL('../web/public/', import.meta.url)
const font = (f: string) => `data:font/woff2;base64,${readFileSync(new URL(`fonts/${f}`, pub)).toString('base64')}`
const logo = `data:image/svg+xml;base64,${readFileSync(new URL('brand/impulse-logotype-ink.svg', pub)).toString('base64')}`
const esc = (s: string) => s.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!)

const page = (c: { heading: string; line: string }) => `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: Newsreader; src: url(${font('newsreader.woff2')}) format('woff2'); font-weight: 200 800; }
@font-face { font-family: Geist; src: url(${font('geist.woff2')}) format('woff2'); font-weight: 100 900; }
html, body { margin: 0; width: 1200px; height: 630px; background: ${LIGHT.mist}; overflow: hidden; }
.h { position: absolute; left: 84px; top: 90px; font: 500 83px/1.15 Newsreader, serif; letter-spacing: -0.01em; color: ${LIGHT.ink}; white-space: nowrap; }
.l { position: absolute; left: 85px; top: 329px; font: 400 34px/1.4 Geist, sans-serif; color: ${LIGHT.inkSoft}; white-space: nowrap; }
.r { position: absolute; left: 84px; right: 84px; top: 468px; height: 1px; background: ${LIGHT.line}; }
.g { position: absolute; left: 84px; top: 504px; height: 56px; }
</style></head><body><div class="h">${esc(c.heading)}</div><div class="l">${esc(c.line)}</div><div class="r"></div><img class="g" src="${logo}"></body></html>`

/** The card for a page Impulse made that has no picture of its own: the name alone, in the middle. */
const plain = `<!doctype html><html><head><meta charset="utf-8"><style>html, body { margin: 0; width: 1200px; height: 630px; background: ${LIGHT.mist}; display: grid; place-items: center; overflow: hidden; } img { height: 150px; }</style></head><body><img src="${logo}"></body></html>`

const only = process.argv.slice(2)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium' })
try {
  const tab = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 })
  for (const [name, c] of Object.entries(CARDS)) {
    if (only.length && !only.includes(name)) continue
    await tab.setContent(page(c))
    await tab.evaluate(() => document.fonts.ready)
    // Nothing may run off the card.
    const over = await tab.evaluate(() => [...document.querySelectorAll('.h, .l')].some((e) => e.getBoundingClientRect().right > 1116))
    if (over) throw new Error(`${name}: the words are wider than the card; shorten them`)
    const out = process.env.CARD_OUT ? `${process.env.CARD_OUT}/${name}-card.png` : new URL(`brand/${name}-card.png`, pub).pathname
    await tab.screenshot({ path: out, clip: { x: 0, y: 0, width: 1200, height: 630 } })
    console.log(`drew ${out}`)
  }
  if (!only.length || only.includes('page')) {
    await tab.setContent(plain)
    const out = process.env.CARD_OUT ? `${process.env.CARD_OUT}/page-card.png` : new URL('brand/page-card.png', pub).pathname
    await tab.screenshot({ path: out, clip: { x: 0, y: 0, width: 1200, height: 630 } })
    console.log(`drew ${out}`)
  }
} finally {
  await browser.close()
}
