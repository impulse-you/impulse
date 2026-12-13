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

/*
 * Impulse's design system (issue #394, docs/design.md): one scale for each of how round, how big, how far apart, how
 * raised and how quick, shared by the web, the web app on a home screen and the native app. Each client writes them
 * its own way (web/src/styles.css as @theme variables, mobile/src/theme.tsx and ui/kit.tsx), and tests/tokens.test.ts
 * holds both equal to these. The values are the ones the Android app already used, which the owner found right. A new
 * screen takes a value from here, and a value that is missing is added here, never typed in place.
 */
const RADIUS_SURFACE = 22
const RADIUS_CARD = 14

/**
 * How round a corner is. `round` for anything fully round (a button, a chip, a field, an avatar), `surface` for a
 * message, a menu, a sheet, a dialog or the composer, `card` for a card or a row inside a surface, `small` for a
 * thumbnail, a tag or a file's icon. Something nested inside another keeps the outer curve less the gap between them.
 */
export const RADIUS = { round: 9999, surface: RADIUS_SURFACE, card: RADIUS_CARD, small: 8 } as const

/**
 * Text: a size, a line height, a family and a weight for each use. The title and the heading are the serif, the rest
 * the interface's sans. A message's own words keep one platform habit, 17 on an iPhone and 16 elsewhere (`chat`).
 */
export const TYPE = {
  title: { size: 30, line: 36, family: 'serif', weight: 400 },
  heading: { size: 22, line: 28, family: 'serif', weight: 400 },
  body: { size: 16, line: 23, family: 'sans', weight: 400 },
  medium: { size: 16, line: 23, family: 'sans', weight: 500 },
  small: { size: 14, line: 20, family: 'sans', weight: 400 },
  fine: { size: 12, line: 18, family: 'sans', weight: 400 },
} as const
export type TypeName = keyof typeof TYPE
/** A message's own words: an iPhone's habit is a size larger. */
export const CHAT_TEXT = { iphone: 17, other: 16 } as const

/** How far apart: steps of 4, with 2 for a hairline nudge. On the web these are Tailwind's own steps (1 is 4px). */
export const SPACE = [0, 2, 4, 8, 12, 16, 20, 24, 32, 40, 48] as const

/**
 * How raised something is. `flat`: a hairline ring and no more (cards and fields on the paper). `floating`: lifted
 * off the page (a menu, a popover, the reply strip). `overlay`: over everything (a sheet, a dialog). In dark a shadow
 * cannot be seen, so each level is a hairline in the dark line colour there, and the surface itself is lighter.
 */
export const ELEVATION = {
  flat: { light: `0 0 0 1px ${alpha(LIGHT.ink, 0.07)}, 0 1px 2px ${alpha(LIGHT.ink, 0.04)}`, dark: `0 0 0 1px ${DARK.line}` },
  floating: { light: `0 0 0 1px ${alpha(LIGHT.ink, 0.06)}, 0 4px 16px ${alpha(LIGHT.ink, 0.12)}`, dark: `0 0 0 1px ${DARK.line}, 0 4px 16px rgba(0,0,0,0.5)` },
  overlay: { light: `0 0 0 1px ${alpha(LIGHT.ink, 0.06)}, 0 12px 40px ${alpha(LIGHT.ink, 0.18)}`, dark: `0 0 0 1px ${DARK.line}, 0 12px 40px rgba(0,0,0,0.6)` },
} as const

/**
 * How quick: three durations in milliseconds and three curves. `standard` for something that moves from one place to
 * another, `enter` for what comes in (it starts fast and settles), `exit` for what leaves (it starts slow and goes).
 * Anything that moves stands still for someone who asked their phone or computer for reduced motion.
 */
export const MOTION = {
  quick: 150,
  base: 200,
  slow: 300,
  standard: 'cubic-bezier(0.2, 0, 0, 1)',
  enter: 'cubic-bezier(0.22, 1, 0.36, 1)',
  exit: 'cubic-bezier(0.4, 0, 1, 1)',
} as const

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
export const BUBBLE = { radius: RADIUS_SURFACE, inset: 4, padX: 16, padY: 11, card: RADIUS_CARD } as const
