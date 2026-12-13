// Writes the picture files of Impulse's mark from its one drawing (shared/mark.ts) and the palette
// (shared/tokens.ts): the avatar in light and dark, the browser tab's icon, the squares the home screen icons are
// made from, and the bare mark the Android app's one-colour icons are cut from. Run it after changing the drawing or
// a colour, then scripts/brand-icons.sh for the PNGs and mobile/scripts/brand.sh for the app's pictures:
//
//   node scripts/brand-mark.ts
//
// tests/mark.test.ts holds each file to what this makes, so a stale picture fails there.
import { writeFileSync } from 'node:fs'
import { markSvg } from '../shared/mark.ts'
import { DARK, LIGHT } from '../shared/tokens.ts'

const B = 'web/public/brand'
/** Each file, and what is in it. */
export const MARK_FILES: Record<string, () => string> = {
  // The avatar: the mark in ink on a light disc with a hairline, and in dark the other way round.
  [`${B}/impulse-mark-light.svg`]: () => markSvg({ size: 128, scale: 0.84, ink: LIGHT.ink, ground: { shape: 'disc', fill: LIGHT.surface, line: LIGHT.line } }),
  [`${B}/impulse-mark-dark.svg`]: () => markSvg({ size: 128, scale: 0.84, ink: DARK.ink, ground: { shape: 'disc', fill: DARK.surface, line: DARK.line } }),
  // A browser's tab: small, so the line is heavy, on a paper square that shows on a dark tab bar too.
  [`${B}/impulse-tab.svg`]: () => markSvg({ size: 64, scale: 0.9, ink: LIGHT.ink, weight: 5, ground: { shape: 'rounded', fill: LIGHT.paper, line: LIGHT.line } }),
  // The home screen icon as browsers show it whole: a paper square with round corners. The mark spans about two thirds
  // of the width, as other apps fill theirs, and still sits inside the circle a launcher keeps (the owner, 2026-12-13).
  [`${B}/impulse-home.svg`]: () => markSvg({ size: 512, scale: 0.9, ink: LIGHT.ink, weight: 3.8, ground: { shape: 'rounded', fill: LIGHT.paper, line: LIGHT.line } }),
  // The same for a launcher that crops it to its own shape, and for an iPhone: paper to every edge.
  [`${B}/impulse-home-maskable.svg`]: () => markSvg({ size: 512, scale: 0.9, ink: LIGHT.ink, weight: 3.8, ground: { shape: 'square', fill: LIGHT.paper } }),
  // The mark alone on nothing. In the ink, for the front layer of Android's icon (the phone supplies the paper behind
  // it). In black, what Android's one-colour icon is cut from. And a small heavy one, for the picture beside a
  // notification, which is drawn at 24 points.
  [`${B}/impulse-mark-ink.svg`]: () => markSvg({ size: 512, scale: 0.6, ink: LIGHT.ink, weight: 3.2 }),
  [`${B}/impulse-mark-bare.svg`]: () => markSvg({ size: 512, scale: 0.6, ink: '#000000', weight: 3.4 }),
  [`${B}/impulse-mark-small.svg`]: () => markSvg({ size: 96, scale: 0.92, ink: '#000000', weight: 6 }),
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = new URL('..', import.meta.url).pathname
  for (const [path, make] of Object.entries(MARK_FILES)) writeFileSync(root + path, make())
  console.log(`wrote ${Object.keys(MARK_FILES).length} files`)
}
