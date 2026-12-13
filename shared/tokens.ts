// Impulse's palette, written once. The web client keeps the same values as CSS variables in web/src/styles.css,
// and everything else reads them from here: the Android app, the server's own pages, the status bar's colour. A test
// (tests/tokens.test.ts) holds the stylesheet equal to this, holds the few files that cannot import (index.html, the
// manifest, the app's settings) to it too, and fails if a colour is copied anywhere else.
//
// The colours are Umber (issue #363): a brown-black ink on warm paper, neutral throughout, with no accent colour.
// Green and red are kept only where they say something (saved, failed, delete), and muted to sit with the rest.
// Each text colour meets 4.5 to 1 on the paper, on a surface and on a bubble, in both themes.

export interface Palette {
  ink: string
  inkSoft: string
  /** Small print and placeholders. */
  inkFaint: string
  /** The edge of a field or an off switch. */
  field: string
  paper: string
  mist: string
  line: string
  good: string
  bad: string
  /** Cards, fields and menus on the paper. */
  surface: string
  /** A filled red button: white text on it, in both themes. */
  danger: string
  /** A switch that is on. */
  on: string
  /**
   * The person's own message, and its words. In light the ink with the paper on it. In dark the same Umber ink with
   * the dark theme's light ink on it, never the light ink as a bubble, which glared in the dark (the owner, 2026-12-13).
   */
  mine: string
  mineInk: string
  /** Impulse's replies in the chat: the mist in light, and in dark a neutral grey, so one's own warm messages stand
   * apart from them (the owner, 2026-12-13). */
  theirs: string
}

export const LIGHT: Palette = {
  ink: '#3d312d',
  inkSoft: '#655a54',
  inkFaint: '#766b64',
  field: '#877d76',
  paper: '#fbfaf7',
  mist: '#f1efea',
  line: '#e8e5df',
  good: '#2f6f4f',
  bad: '#a8402f',
  surface: '#ffffff',
  danger: '#a8402f',
  on: '#3d312d',
  mine: '#3d312d',
  mineInk: '#fbfaf7',
  theirs: '#f1efea',
}

export const DARK: Palette = {
  ink: '#ece6df',
  inkSoft: '#b3a8a0',
  inkFaint: '#9a8f87',
  field: '#7f756d',
  paper: '#100e0d',
  mist: '#2a2523',
  line: '#373130',
  good: '#7fc49a',
  bad: '#e88775',
  surface: '#221e1c',
  danger: '#b8483a',
  on: '#ece6df',
  mine: '#3d312d',
  mineInk: '#ece6df',
  theirs: '#262524',
}

/** A palette colour with some of what is behind it showing through, for a shadow, a hairline or a fade. */
export function alpha(hex: string, a: number): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return `rgba(${r},${g},${b},${a})`
}

/**
 * A message's shape, the same in the app and on the web (the owner, 2026-12-12): the radius of its corners, how far a
 * card inside it (a call, a quote, a link's card, a picture or map) sits in from its edge, and how far its words sit
 * in from its sides and from its top and foot, so they keep clear of the round corners (the owner, 2026-12-13: on
 * the web they nearly touched them). A card's corners are the radius less its inset, so the two curves run side by
 * side. Where such a card does not meet the message's corner (its foot, with words below it) its corners are `card`,
 * small and the same everywhere, so no big curve sits in the middle of a message (the owner, 2026-12-13).
 * web/src/styles.css writes these again as --br, --qi, --bx, --by, --bb and --qr, and tests/tokens.test.ts holds them
 * equal.
 */
export const BUBBLE = { radius: 22, inset: 4, padX: 16, padY: 11, card: 14 } as const
