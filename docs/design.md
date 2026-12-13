# Impulse's design system

One set of scales for the web, the web app on a home screen and the native app (issue #394). The scales decide how
round, how big, how far apart, how raised and how quick. Each platform still decides where things go: the web chat
keeps WhatsApp's placements and gestures, the app keeps Instinct's layout, and `web/src/lib/habits.ts` holds what
differs between an iPhone, Android and a computer.

## Where it lives

| What | Where |
|---|---|
| The values | `shared/tokens.ts`: `LIGHT` and `DARK` (colour), `RADIUS`, `TYPE`, `CHAT_TEXT`, `SPACE`, `ELEVATION`, `MOTION`, `BUBBLE` |
| The web | `web/src/styles.css`: `@theme` variables, `--elevation-*` and `--motion-*`, and the `elevation-*` and `motion-*` classes |
| The app | `mobile/src/ui/kit.tsx` (text from `TYPE`), `mobile/src/theme.tsx` (`ring()` for a flat card), and `@shared/tokens` directly |
| The catalog | `/design` on the web (the owner only) and Settings, Design in a development build of the app |
| The checks | `tests/tokens.test.ts` holds the web and the app equal to `shared/tokens.ts`. `tests/design.test.ts` counts what is off the scales |

## The scales

**Corners** (`RADIUS`, classes `rounded-round`, `rounded-surface`, `rounded-card`, `rounded-small`)

| Name | Value | For |
|---|---|---|
| round | fully round | buttons, chips, fields, avatars, the reply strip |
| surface | 22 | a message, a menu, a sheet, a dialog, the composer |
| card | 14 | a card or a row inside a surface: a link's card, a quote, a list row, a menu item |
| small | 8 | a thumbnail, a tag, a file's icon |

Something nested inside another keeps the outer curve less the gap between them, as a card inside a message does
(`BUBBLE.inset`, `cardCorners` in `web/src/components/chat/bubble.tsx`).

**Type** (`TYPE`, classes `text-title` to `text-fine`, the app's `<T v="…">`)

| Name | Size on line | Family |
|---|---|---|
| title | 30 on 36 | serif |
| heading | 22 on 28 | serif |
| body | 16 on 23 | sans |
| medium | 16 on 23 | sans, weight 500 |
| small | 14 on 20 | sans |
| fine | 12 on 18 | sans |

A message's own words are 17 on an iPhone and 16 elsewhere (`CHAT_TEXT`), as each phone's own chat apps are. A size class also sets its
line height. Text that should keep the line height of the row it sits in takes `/[inherit]` (`text-fine/[inherit]`).

**Spacing** (`SPACE`): 4, 8, 12, 16, 20, 24, 32, 40 and 48, with 2 for a hairline nudge. On the web these are
Tailwind's own steps (`p-4` is 16).

**Elevation** (`ELEVATION`, classes `elevation-flat`, `elevation-floating`, `elevation-overlay`)

| Name | For |
|---|---|
| flat | cards and fields on the paper: a hairline ring and no more |
| floating | a menu, a popover, the reply strip |
| overlay | a sheet, a dialog |

In dark a shadow cannot be seen, so each level is a hairline in the dark line colour, and the surface is lighter.

**Motion** (`MOTION`, classes `motion-quick`, `motion-base`, `motion-slow` with `ease-standard`, `ease-enter`,
`ease-exit`): 150, 200 and 300 milliseconds. `standard` moves something from one place to another, `enter` brings
something in (fast, then settling), `exit` takes something away (slow, then gone). Anything that moves stands still
for someone who asked for reduced motion.

## Using it

- A new screen takes every corner, size, spacing, shadow and duration from the scales: their classes on the web,
  `@shared/tokens` and the kit in the app.
- When a value is missing, add a step to the scale in `shared/tokens.ts`, write it in `web/src/styles.css`, and
  show it in both catalogs. Never type a number in place.
- A drawn detail is not a size of the interface and stays as drawn: a corner under 6 (a waveform's bar, a tick), text
  under 11 or over 34 (a badge's digit, an emoji sent alone), a gap under 2, a length in `em`, or an animation over
  half a second (the voice note's bin). The count keeps these apart as `drawn`, so a new one still shows. A length
  against the screen's own edges (`env(safe-area-inset-*)`, the status bar, the tab bar) is a position, not spacing.
- `tests/design.test.ts` fails when a file has more values off the scales than `tests/design-strays.json` records.
  When you move values onto the scales, record the lower counts with `node scripts/design/strays.ts --write`.
- A change meant to move nothing on screen is proved by machine, not by eye: `scripts/design/styles-dump.mjs`
  records every element's corners, sizes, shadows and timings on the main screens, before and after, and
  `--diff` compares the two.
