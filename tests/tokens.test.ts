// shared/tokens.ts gives the Android app Impulse's palette. The web client keeps the same colours as CSS variables
// in web/src/styles.css. Written in two places, they are held equal here: a colour changed in one and not the
// other would give the app and the web two inks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BUBBLE, DARK, ELEVATION, LIGHT, MOTION, RADIUS, TYPE, type Palette } from '../shared/tokens.ts'

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
/** The colour variables set in one block of the stylesheet. */
function colours(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6})\s*;/g)].map((m) => [m[1]!, m[2]!]))
}
const theme = colours(/@theme\s*\{([\s\S]*?)\n\}/.exec(css)![1]!)
const dark = colours(/html\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/.exec(css)![1]!)

test("the app's light and dark palettes are the web client's, colour for colour", () => {
  for (const [name, palette, sheet] of [['light', LIGHT, theme], ['dark', DARK, dark]] as Array<[string, Palette, Record<string, string>]>) {
    for (const [k, v] of Object.entries(palette)) assert.equal(v, sheet[kebab(k)], `${name} ${k}`)
    assert.deepEqual(Object.keys(sheet).sort(), Object.keys(palette).map(kebab).sort(), `${name}: every colour of the stylesheet is in the app's palette`)
  }
})

// ---- Umber (issue #363) --------------------------------------------------------------------------------------
// The owner chose neutral colours, as Instinct's are: a brown-black ink on warm paper, with no accent colour. The
// palette is written once, here and in the stylesheet above. What follows holds three things: that it is that
// palette, that its text can be read, and that nothing else keeps a copy of a colour (the old near black lived on
// in a dozen files that could not see this one).

import { readdirSync, statSync } from 'node:fs'
import { alpha } from '../shared/tokens.ts'

const root = new URL('..', import.meta.url).pathname
const read = (p: string) => readFileSync(root + p, 'utf8')

test('the palette is Umber: one ink and one paper in each theme, and no colour that only decorates', () => {
  assert.deepEqual({ ink: LIGHT.ink, paper: LIGHT.paper, mist: LIGHT.mist, line: LIGHT.line, surface: LIGHT.surface }, { ink: '#3d312d', paper: '#fbfaf7', mist: '#f1efea', line: '#e8e5df', surface: '#ffffff' })
  assert.deepEqual({ ink: DARK.ink, paper: DARK.paper, mist: DARK.mist, line: DARK.line, surface: DARK.surface }, { ink: '#ece6df', paper: '#100e0d', mist: '#2a2523', line: '#373130', surface: '#221e1c' })
  // A switch that is on is the ink, in both themes: there is no green for it any more.
  assert.equal(LIGHT.on, LIGHT.ink)
  assert.equal(DARK.on, DARK.ink)
})

/** How far apart two colours are for the eye, as WCAG counts it: 1 (the same) to 21 (black on white). */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

test('text can be read on every ground it is put on, in light and in dark', () => {
  for (const [name, p] of [['light', LIGHT], ['dark', DARK]] as const) {
    for (const ground of [p.paper, p.surface, p.mist]) {
      assert.ok(contrast(p.ink, ground) >= 7, `${name}: ink on ${ground}`)
      assert.ok(contrast(p.inkSoft, ground) >= 4.5, `${name}: soft ink on ${ground} is ${contrast(p.inkSoft, ground).toFixed(2)}`)
      assert.ok(contrast(p.inkFaint, ground) >= 4.5, `${name}: faint ink on ${ground} is ${contrast(p.inkFaint, ground).toFixed(2)}`)
      assert.ok(contrast(p.good, ground) >= 4.5, `${name}: good on ${ground}`)
      assert.ok(contrast(p.bad, ground) >= 4.5, `${name}: bad on ${ground}`)
      // The edge of a field or of an off switch is seen, not read.
      assert.ok(contrast(p.field, ground) >= 3, `${name}: a field's edge on ${ground} is ${contrast(p.field, ground).toFixed(2)}`)
    }
    assert.ok(contrast('#ffffff', p.danger) >= 4.5, `${name}: white on a red button`)
    // A switch's thumb is the paper: on the ink when on, on the field's edge when off.
    assert.ok(contrast(p.paper, p.on) >= 3 && contrast(p.paper, p.field) >= 3, `${name}: a switch's thumb`)
    // Your own bubble in the app is the ink with the paper's colour on it.
    assert.ok(contrast(p.paper, p.ink) >= 7, `${name}: your own bubble`)
  }
})

test('alpha gives a palette colour with some of what is behind it showing through', () => {
  assert.equal(alpha('#3d312d', 0.07), 'rgba(61,49,45,0.07)')
  assert.equal(alpha('#fbfaf7', 0), 'rgba(251,250,247,0)')
  assert.equal(alpha('#ffffff', 1), 'rgba(255,255,255,1)')
})

/** Every source file under a folder, by its path from the repository's root. */
function files(dir: string, keep: RegExp): string[] {
  const out: string[] = []
  for (const name of readdirSync(root + dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'android' || name === 'ios' || name.startsWith('.')) continue
    const p = `${dir}/${name}`
    if (statSync(root + p).isDirectory()) out.push(...files(p, keep))
    else if (keep.test(name)) out.push(p)
  }
  return out
}

test('nothing keeps a copy of the old colours', () => {
  // The near black and off-white Impulse had before, in every way they were written: as hex, and as three numbers
  // with commas, spaces or the underscores a Tailwind class uses (a card's ring kept the old ink that way).
  const old = /#16171a|#111214|#fbfbfa|#55575d|#696b71|#8e9095|#f2f2f0|#e6e6e4|#ededee|#a6a8ad|#8b8d93|#6f7177|#1d1e21|#2c2d31|#18191c|#111111|#e4e4e2|#2c2e33|#9a9ca1|#dcdcd9|\b22[,_ ]+\s*23[,_ ]+\s*26\b|\b17[,_ ]+\s*18[,_ ]+\s*20\b|\b251[,_ ]+\s*251[,_ ]+\s*250\b/i
  const where = [
    ...files('src', /\.ts$/), ...files('web/src', /\.(ts|tsx|css)$/), ...files('mobile/src', /\.(ts|tsx)$/), ...files('shared', /\.ts$/),
    ...files('web/public/brand', /\.svg$/), ...files('scripts', /\.(ts|mjs|html)$/), ...files('mobile/scripts', /\.(sh|mjs)$/),
    'web/index.html', 'web/public/manifest.webmanifest', 'mobile/app.json',
  ]
  const kept = where.filter((p) => old.test(read(p)))
  assert.deepEqual(kept, [])
})

test('the files that cannot read the palette hold its colours, and are held to them here', () => {
  const html = read('web/index.html')
  assert.match(html, new RegExp(`<meta name="theme-color" content="${LIGHT.paper}"`))
  assert.ok(html.includes(`'${DARK.paper}'`), 'the script that sets the dark status bar before the first paint')
  const manifest = JSON.parse(read('web/public/manifest.webmanifest')) as { background_color: string; theme_color: string }
  assert.deepEqual([manifest.background_color, manifest.theme_color], [LIGHT.paper, LIGHT.paper])
  const app = read('mobile/app.json')
  const named = [...app.matchAll(/#[0-9a-f]{6}/gi)].map((m) => m[0].toLowerCase())
  assert.deepEqual([...new Set(named)].sort(), [DARK.paper, LIGHT.ink, LIGHT.paper].sort(), "the app's settings name the paper in both themes and the ink, and nothing else")
  assert.ok(read('mobile/scripts/brand.sh').includes(`PAPER='${LIGHT.paper}'`))
  // The wordmark is drawn in the ink on light and in the dark theme's ink on dark.
  assert.ok(read('web/public/brand/impulse-logotype-ink.svg').includes(LIGHT.ink))
  assert.ok(read('web/public/brand/impulse-logotype-paper.svg').includes(DARK.ink))
})

test("the server's own pages are drawn from the palette", async () => {
  const { notFoundHtml } = await import('../src/server.ts')
  const page = notFoundHtml('Not here', 'This page is gone.')
  for (const c of [LIGHT.paper, LIGHT.ink, LIGHT.inkSoft]) assert.ok(page.includes(c), c)
})

test("a message's corners and its cards' inset are the app's on every web platform, so inner and outer curves match", () => {
  // Each rule that sets either, by its selector: [selector, name, pixels].
  const set = [...css.matchAll(/([^{}]*)\{([^}]*)\}/g)].flatMap((r) => [...r[2]!.matchAll(/--(br|qi|bx|by|bb|qr):\s*([\d.]+)px/g)].map((v) => [r[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim(), v[1], Number(v[2])]))
  assert.deepEqual(set.filter(([, k]) => k === 'br'), [['.chat', 'br', BUBBLE.radius]], 'one radius, with no platform of its own')
  assert.deepEqual(set.filter(([, k]) => k === 'qi'), [['.chat', 'qi', BUBBLE.inset]], 'one inset, with no platform of its own')
  // The words' room from the edges is the app's, so they keep clear of the corners (the owner, 2026-12-13).
  assert.deepEqual(set.filter(([, k]) => k === 'bx' || k === 'by' || k === 'bb'), [['.chat', 'bx', BUBBLE.padX], ['.chat', 'by', BUBBLE.padY], ['.chat', 'bb', BUBBLE.padY]])
  // A card's corner where it does not meet the message's own is the app's small one, on the web and in the app.
  assert.deepEqual(set.filter(([, k]) => k === 'qr'), [['.chat', 'qr', BUBBLE.card]])
  const bubble = readFileSync(new URL('../web/src/components/chat/bubble.tsx', import.meta.url), 'utf8')
  // Every corner inside a message comes from the two, never a number of its own beside them.
  assert.doesNotMatch(bubble, /rounded-\[(7|7\.5|9|10\.56|19)px\]/)
  assert.doesNotMatch(bubble, /var\(--br\)_?-_?\d/, "a card's corner is the radius less a named inset")
  const app = readFileSync(new URL('../mobile/src/chat/Bubble.tsx', import.meta.url), 'utf8')
  assert.match(app, /borderRadius: BUBBLE\.radius/, "the app's message takes the same radius")
  assert.match(app, /paddingHorizontal: BUBBLE\.padX, paddingVertical: BUBBLE\.padY/, "and the same room for its words")
  assert.doesNotMatch(bubble, /\[--b[xyb]:/, 'no platform sets its own room for the words')
  assert.match(app, /borderRadius: BUBBLE\.card/)
  // And a card takes the message's big corner less its inset only at its top or foot (cardCorners in bubble.tsx).
  assert.doesNotMatch(bubble, /'[^']*\brounded-\[calc\(var\(--br\)_-_var\(--qi\)\)\][^']*'/, 'no card has the big corner all round: cardCorners decides each side')
})

// How bright a colour is, as WCAG counts it, for the dark theme's checks below (contrast is above).
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

test("in the dark theme one's own message is a deep colour with light words, never a glaring light bubble", () => {
  // The owner, 2026-12-13: the light bubble hurt the eye in the dark.
  assert.ok(lum(DARK.mine) < 0.08, `dark, not glaring: ${DARK.mine}`)
  assert.ok(contrast(DARK.mineInk, DARK.mine) >= 7, 'its words read easily')
  assert.ok(contrast(DARK.mine, DARK.mist) >= 1.15, "and it stands apart from Impulse's replies")
  // The blue of a read tick sits on one's own message, so it reads there in both themes (3 to 1 for a mark).
  const sheet = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
  const ticks = [...sheet.matchAll(/--chat-tick-read:\s*(#[0-9a-f]{6})/g)].map((m) => m[1]!)
  assert.ok(ticks.length > 0)
  for (const t of ticks) for (const bg of [LIGHT.mine, DARK.mine]) assert.ok(contrast(t, bg) >= 3, `tick ${t} on ${bg}`)
  // It is Impulse's own Umber ink in both themes, not a colour taken from another product (the owner, 2026-12-13).
  assert.equal(DARK.mine, LIGHT.ink)
  // In light, one's own message stays the ink with the paper on it.
  assert.deepEqual([LIGHT.mine, LIGHT.mineInk], [LIGHT.ink, LIGHT.paper])
})

test("in the dark theme Impulse's replies and the message field stand apart from a near-black page", () => {
  // The owner, 2026-12-13: replies, the field and hairlines barely showed on the old dark page. Lifting the replies
  // instead would take their faintest words under 4.5 to 1, so the page goes deeper.
  assert.ok(contrast(DARK.mist, DARK.paper) >= 1.25, 'a reply against the page')
  assert.ok(contrast(DARK.surface, DARK.paper) >= 1.15, 'the field against the page')
  assert.ok(contrast(DARK.line, DARK.paper) >= 1.45, 'a hairline against the page')
  assert.ok(contrast(DARK.inkFaint, DARK.mist) >= 4.5, 'and the faintest words on a reply still read')
})

test("what sits inside one's own message takes its colours from that message, never from the page's ink and paper", () => {
  // The owner's iPhone, 2026-12-13: in dark a call or a quote in one's own message was a light panel with light words,
  // mixed from the page's ink and paper, which no longer match one's own message there.
  const sheet = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
  const out = [...sheet.matchAll(/(--chat-[a-z-]*-out):\s*([^;]+);/g)]
  assert.ok(out.length > 5)
  for (const [, name, value] of out) assert.doesNotMatch(value!, /var\(--color-(ink|paper)\)/, `${name}: ${value}`)
})

test("in the dark theme Impulse's replies are a neutral grey, so one's own warm messages stand apart from them", () => {
  // The owner, 2026-12-13: in dark both sides were the same warm brown and looked alike. Replies lose the warmth,
  // one's own message keeps the Umber ink. In light the two are far apart already, so the replies stay the mist.
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const [r, g, b] = rgb(DARK.theirs)
  assert.ok(Math.max(r!, g!, b!) - Math.min(r!, g!, b!) <= 3, `neutral: ${DARK.theirs}`)
  assert.equal(LIGHT.theirs, LIGHT.mist)
  assert.ok(contrast(DARK.theirs, DARK.paper) >= 1.2, 'a reply still shows on the page')
  assert.ok(contrast(DARK.inkFaint, DARK.theirs) >= 4.5, 'and its faintest words read')
  const sheet = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
  assert.match(sheet, /--chat-in: var\(--color-theirs\);/, 'the web draws replies from it')
  const app = readFileSync(new URL('../mobile/src/chat/Bubble.tsx', import.meta.url), 'utf8')
  assert.match(app, /: c\.theirs\b/, 'and so does the app')
})

test('the design scales are written once: the web stylesheet and the app hold the same numbers as shared/tokens.ts', () => {
  const sheet = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
  const v = (name: string) => sheet.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]?.trim()
  for (const [k, r] of Object.entries(RADIUS)) assert.equal(v(`--radius-${k}`), `${r}px`, `radius ${k}`)
  for (const [k, t] of Object.entries(TYPE)) {
    assert.equal(v(`--text-${k}`), `${t.size}px`, `type ${k}`)
    assert.equal(v(`--text-${k}--line-height`), `${t.line}px`, `type ${k} line`)
  }
  assert.equal(v('--text-medium--font-weight'), String(TYPE.medium.weight))
  for (const k of ['quick', 'base', 'slow'] as const) assert.equal(v(`--motion-${k}`), `${MOTION[k]}ms`, `motion ${k}`)
  for (const k of ['standard', 'enter', 'exit'] as const) assert.equal(v(`--ease-${k}`), MOTION[k], `ease ${k}`)
  const dark = sheet.slice(sheet.indexOf("html[data-theme='dark'] {"))
  for (const [k, e] of Object.entries(ELEVATION)) {
    assert.equal(v(`--elevation-${k}`), e.light, `elevation ${k} light`)
    assert.equal(dark.match(new RegExp(`--elevation-${k}:\\s*([^;]+);`))?.[1], e.dark, `elevation ${k} dark`)
  }
  // The message's shape is made of the same corners.
  assert.deepEqual([BUBBLE.radius, BUBBLE.card], [RADIUS.surface, RADIUS.card])
  // None of these takes a name Tailwind already uses, so adding them changed no existing class.
  for (const used of ['--radius-sm', '--radius-md', '--radius-lg', '--radius-xl', '--text-sm', '--text-base', '--text-xs', '--text-lg']) assert.equal(v(used), undefined, used)
})

test("the app's text sizes are the shared type scale, not a copy", () => {
  const kit = readFileSync(new URL('../mobile/src/ui/kit.tsx', import.meta.url), 'utf8')
  assert.match(kit, /import \{ TYPE, type TypeName \} from '@shared\/tokens'/)
  assert.doesNotMatch(kit, /title: \{ fontFamily/, 'no second copy of the sizes')
})
