// Finds every corner, text size, shadow, spacing and duration written outside the design system's scales
// (shared/tokens.ts, docs/design.md): in the web's classes and inline styles, in web/src/styles.css, and in the app's
// styles. tests/design.test.ts holds the counts per file to tests/design-strays.json, so a count may fall and never
// rise: new code cannot bring back an old value. After moving values onto the scales, write the new counts:
//
//   node scripts/design/strays.ts --write
//
// A value built from the scales passes: a scale's own class (`rounded-card`, `text-small`, `elevation-floating`,
// `motion-quick`), a number on the scale, or a variable that is one of the scales' own (`var(--radius-card)`,
// `calc(var(--br) - var(--qi))`). Any other variable in such a place counts, so a stray cannot hide behind a name.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { CHAT_TEXT, MOTION, RADIUS, SPACE, TYPE } from '../../shared/tokens.ts'

export type Kind = 'radius' | 'text' | 'shadow' | 'space' | 'motion' | 'drawn'
export type Counts = Record<string, Partial<Record<Kind, number>>>
/** What each count saw, kept while listing (`--list <file>`). */
export const seen: Array<{ kind: Kind; what: string }> = []

const ROOT = new URL('../../', import.meta.url).pathname
const RADII = new Set<number>(Object.values(RADIUS).filter((r) => r < 9999))
const SIZES = new Set<number>([...Object.values(TYPE).map((t) => t.size), CHAT_TEXT.iphone, CHAT_TEXT.other])
const SPACES = new Set<number>(SPACE)
const TIMES = new Set<number>([MOTION.quick, MOTION.base, MOTION.slow])
/** The scales' own variables: the theme's, the message's shape that BUBBLE writes (tests/tokens.test.ts), and Tailwind's own slots that a level fills. */
const OWN_VAR = /^--(radius|text|elevation|motion|ease|spacing|tw)-|^--(br|qi|bx|by|bb|qr)$/

/** True when every variable in a value is one of the scales' own, and it has at least one. */
function fromScale(value: string): boolean {
  const names = [...value.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!)
  return names.length > 0 && names.every((n) => OWN_VAR.test(n))
}
const px = (v: string) => (/^-?\d+(\.\d+)?px$/.test(v) ? Math.abs(parseFloat(v)) : /^-?\d+(\.\d+)?rem$/.test(v) ? Math.abs(parseFloat(v)) * 16 : NaN)
/**
 * A drawn detail is not a size of the interface and is never moved onto a scale: a corner under 6 pixels (a waveform's
 * bar, a tick, a progress bar), text under 11 or over 34 (a badge's digit, an emoji sent alone), a gap under 2, a
 * length in `em` (it follows the text it sits in), or an animation of half a second or more (a choreographed one, such as
 * the voice note's bin). They are counted as `drawn`, so a new one still shows, and the rest are strays to move.
 */
function drawn(k: Kind, n: number, raw = ''): boolean {
  if (/\d(\.\d+)?em\b/.test(raw)) return true
  if (Number.isNaN(n)) return false
  return k === 'radius' ? n < 6 : k === 'text' ? n < 11 || n > 34 : k === 'space' ? n < 2 : k === 'motion' ? n >= 500 : false
}
/** Where a length places something against the screen's own edges (the notch, the home bar, the tab bar), not a gap. */
const inset = (v: string) => /env\(|var\(--(status|tab)-|\d(d|s|l)?v[hw]\b|\d%/.test(v)
const ms = (v: string) => (/^\d+(\.\d+)?ms$/.test(v) ? parseFloat(v) : /^\d+(\.\d+)?s$/.test(v) ? parseFloat(v) * 1000 : NaN)

/** A file's code without its comments: a class named in a sentence is not a class used. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** Counts in one web component: Tailwind's classes and inline style objects. */
export function scanWeb(text: string): Partial<Record<Kind, number>> {
  const src = code(text)
  const n: Partial<Record<Kind, number>> = {}
  const add = (k: Kind, what: string, size = NaN, raw = '') => {
    const kind: Kind = drawn(k, size, raw) ? 'drawn' : k
    n[kind] = (n[kind] ?? 0) + 1
    seen.push({ kind, what })
  }
  // Corners: Tailwind's own sizes (rounded, rounded-lg, rounded-t-xl) and bracketed values off the scale.
  for (const m of src.matchAll(/(?<![\w-])rounded(?:-(?:[trbl]|tl|tr|bl|br|s|e|ss|se|es|ee))?(?:-(xs|sm|md|lg|xl|2xl|3xl|4xl|\[[^\]\s]+\]))?(?![\w-])/g)) {
    const v = m[1]
    const named: Record<string, number> = { xs: 2, sm: 4, md: 6, lg: 8, xl: 12, '2xl': 16, '3xl': 24, '4xl': 32 }
    // Tailwind's own names are switched off (web/src/styles.css): a bare or named corner makes nothing, so it counts.
    if (v === undefined) add('radius', m[0])
    else if (v.startsWith('[')) {
      const inner = v.slice(1, -1).replace(/_/g, ' ')
      if (!fromScale(inner) && !RADII.has(px(inner))) add('radius', m[0], px(inner), inner)
    } else add('radius', m[0])
  }
  // Text sizes: Tailwind's own (text-sm, text-2xl) and bracketed lengths off the scale. A bracketed colour is not a size.
  for (const m of src.matchAll(/(?<![\w-])text-(xs|sm|base|lg|xl|[2-9]xl|\[[^\]\s]+\])(?:\/[\w[\].]+)?(?![\w-])/g)) {
    const v = m[1]!
    const named: Record<string, number> = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, '2xl': 24, '3xl': 30, '4xl': 36, '5xl': 48, '6xl': 60, '7xl': 72, '8xl': 96, '9xl': 128 }
    if (!v.startsWith('[')) add('text', m[0], named[v]!)
    else {
      const inner = v.slice(1, -1)
      if (/^(length:)?-?\d/.test(inner) || /^clamp|^calc/.test(inner)) {
        const size = inner.replace(/^length:/, '')
        if (!fromScale(inner) && !SIZES.has(px(size))) add('text', m[0], px(size), size)
      }
    }
  }
  // Shadows: Tailwind's own sizes and any bracketed shadow not built from the scales.
  for (const m of src.matchAll(/(?<![\w-])shadow(?:-(2xs|xs|sm|md|lg|xl|2xl|\[[^\]\s]+\]))?(?![\w:-])/g)) {
    const v = m[1] ?? ''
    if (!v.startsWith('[') || !fromScale(v.slice(1, -1))) add('shadow', m[0])
  }
  // Spacing: bracketed padding, margin and gaps off the steps of 4.
  for (const m of src.matchAll(/(?<![\w])-?(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy])-\[([^\]\s]+)\](?![\w-])/g)) {
    const inner = m[1]!.replace(/_/g, ' ')
    // Over 48 a length makes room for something beside it (a side panel, an avatar's column): layout, not a gap.
    if (!inset(inner) && !fromScale(inner) && !SPACES.has(px(inner)) && !(px(inner) > 48)) add('space', m[0], px(inner), inner)
  }
  // Timing: durations off the three, and bracketed curves.
  for (const m of src.matchAll(/(?<![\w-])duration-(\d+|\[[^\]\s]+\])(?![\w-])/g)) {
    const v = m[1]!
    const t = v.startsWith('[') ? ms(v.slice(1, -1)) : Number(v)
    if (!(v.startsWith('[') && fromScale(v)) && !TIMES.has(t)) add('motion', m[0], t)
  }
  // Tailwind's bracketed animation (`animate-[rise-in_160ms_ease-out]`): its time is a duration like any other.
  for (const m of src.matchAll(/(?<![\w-])animate-\[([^\]\s]+)\]/g)) for (const t of m[1]!.matchAll(/(?:^|_)(\d+(?:\.\d+)?m?s)(?=_|$)/g)) if (!TIMES.has(ms(t[1]!))) add('motion', m[0], ms(t[1]!))
  for (const m of src.matchAll(/(?<![\w-])ease-\[([^\]\s]+)\]/g)) if (!fromScale(m[1]!)) add('motion', String(m?.[0] ?? ''))
  // An animation started in code (`el.animate(frames, { duration: 220 })`): its time is a duration too.
  for (const m of src.matchAll(/\bduration:\s*(\d+)\b/g)) if (Number(m[1]) !== 0 && !TIMES.has(Number(m[1]))) add('motion', m[0], Number(m[1]))
  // Inline styles: numbers for corners and sizes, and times in a transition or an animation.
  for (const m of src.matchAll(/\bborderRadius:\s*['"`]?(-?\d+(?:\.\d+)?)(?:px)?\b/g)) if (!RADII.has(Number(m[1])) && Number(m[1]) < RADIUS.round) add('radius', m[0], Number(m[1]))
  for (const m of src.matchAll(/\bfontSize:\s*(-?\d+(?:\.\d+)?)\b/g)) if (!SIZES.has(Number(m[1]))) add('text', m[0], Number(m[1]))
  for (const m of src.matchAll(/\b(?:transition|animation)(?:Duration)?:\s*['`"]([^'`"]+)['`"]/g)) for (const t of m[1]!.matchAll(/(\d+(?:\.\d+)?m?s)\b/g)) if (!TIMES.has(ms(t[1]!)) && ms(t[1]!) !== 0) add('motion', m[0], ms(t[1]!))
  return n
}

/** Counts in a stylesheet: corners, text sizes, shadows and times in its rules (the scales' own definitions aside). */
export function scanCss(css: string): Partial<Record<Kind, number>> {
  const n: Partial<Record<Kind, number>> = {}
  const add = (k: Kind, what: string, size = NaN, raw = '') => {
    const kind: Kind = drawn(k, size, raw) ? 'drawn' : k
    n[kind] = (n[kind] ?? 0) + 1
    seen.push({ kind, what })
  }
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '')
  // A ring (no offset, no blur: a hairline round a card, a focus ring) is a line, not a level of elevation.
  const ring = (v: string) => v.split(/,(?![^(]*\))/).every((part) => /^\s*(inset\s+)?0\s+0\s+0\s+[\d.]+(px|em)\s/.test(part))
  for (const m of body.matchAll(/(?<![\w-])(--[\w-]+|[a-z-]+)\s*:\s*([^;{}]+);/g)) {
    const [prop, value] = [m[1]!, m[2]!.replace(/\s*!important$/, '').trim()]
    if (prop.startsWith('--')) {
      // A variable is judged where its kind is plain from its name: the scales' own are the definitions themselves.
      if (OWN_VAR.test(prop)) continue
      if (/shadow/.test(prop) && /\d/.test(value) && !fromScale(value) && value !== '0 0 #0000') add('shadow', String(m?.[0] ?? ''))
      continue
    }
    if (/^border(-[a-z]+)*-radius$/.test(prop)) {
      if (!fromScale(value) && !value.split(/\s+/).every((v) => RADII.has(px(v)) || v === '0' || v === '9999px' || v === 'inherit')) add('radius', m[0], Math.max(...value.split(/\s+/).map(px)), value)
    } else if (prop === 'font-size') {
      if (!fromScale(value) && !SIZES.has(px(value)) && !/^(inherit|100%|1em)$/.test(value)) add('text', m[0], px(value), value)
    } else if (prop === 'box-shadow') {
      if (value !== 'none' && !fromScale(value) && !ring(value)) add('shadow', m[0])
    } else if (/^(transition|animation)(-duration)?$/.test(prop)) {
      for (const t of value.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?m?s)\b/g)) if (ms(t[1]!) >= 1 && !TIMES.has(ms(t[1]!))) add('motion', m[0], ms(t[1]!))
    }
  }
  return n
}

/** Counts in one of the app's files: numbers for corners, text, spacing and times in its styles. */
export function scanApp(text: string): Partial<Record<Kind, number>> {
  const src = code(text)
  const n: Partial<Record<Kind, number>> = {}
  const add = (k: Kind, what: string, size = NaN, raw = '') => {
    const kind: Kind = drawn(k, size, raw) ? 'drawn' : k
    n[kind] = (n[kind] ?? 0) + 1
    seen.push({ kind, what })
  }
  for (const m of src.matchAll(/\b(?:border(?:Top|Bottom)?(?:Left|Right)?Radius):\s*(-?\d+(?:\.\d+)?)\b/g)) if (!RADII.has(Number(m[1])) && Number(m[1]) !== 0 && Number(m[1]) < RADIUS.round) add('radius', m[0], Number(m[1]))
  for (const m of src.matchAll(/\bfontSize:\s*(\d+(?:\.\d+)?)\b/g)) if (!SIZES.has(Number(m[1]))) add('text', m[0], Number(m[1]))
  for (const m of src.matchAll(/\b(?:padding|margin)(?:Horizontal|Vertical|Top|Bottom|Left|Right)?:\s*(-?\d+(?:\.\d+)?)\b|\b(?:gap|rowGap|columnGap):\s*(\d+(?:\.\d+)?)\b/g)) {
    const v = Math.abs(Number(m[1] ?? m[2]))
    // Over 48 a length makes room for something beside it (an avatar's column): layout, not a gap.
    if (!SPACES.has(v) && v <= 48) add('space', m[0], v)
  }
  for (const m of src.matchAll(/\bduration:\s*(\d+)\b/g)) if (Number(m[1]) !== 0 && !TIMES.has(Number(m[1]))) add('motion', m[0], Number(m[1]))
  return n
}

function files(dir: string, ext: RegExp): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...files(p, ext))
    else if (ext.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/** Every file's counts, keyed by its path from the repo's root. Files with none are left out. */
export function findStrays(root = ROOT): Counts {
  const all: Counts = {}
  const keep = (p: string, c: Partial<Record<Kind, number>>) => {
    if (Object.keys(c).length) all[relative(root, p)] = Object.fromEntries(Object.entries(c).sort()) as Partial<Record<Kind, number>>
  }
  for (const p of files(join(root, 'web/src'), /\.tsx?$/)) keep(p, scanWeb(readFileSync(p, 'utf8')))
  keep(join(root, 'web/src/styles.css'), scanCss(readFileSync(join(root, 'web/src/styles.css'), 'utf8')))
  for (const p of files(join(root, 'mobile/src'), /\.tsx?$/)) keep(p, scanApp(readFileSync(p, 'utf8')))
  return Object.fromEntries(Object.entries(all).sort(([a], [b]) => a.localeCompare(b)))
}

export const RECORD = join(ROOT, 'tests/design-strays.json')

if (import.meta.url === `file://${process.argv[1]}`) {
  const list = process.argv.indexOf('--list')
  if (list > 0) {
    // What is off the scales in the files named, one line each: `node scripts/design/strays.ts --list web/src/a.tsx`.
    for (const f of process.argv.slice(list + 1)) {
      seen.length = 0
      const text = readFileSync(join(ROOT, f), 'utf8')
      if (f.endsWith('.css')) scanCss(text)
      else if (f.startsWith('mobile/')) scanApp(text)
      else scanWeb(text)
      for (const x of seen) console.log(`${f}\t${x.kind}\t${x.what}`)
    }
    process.exit(0)
  }
  const found = findStrays()
  if (process.argv.includes('--write')) writeFileSync(RECORD, `${JSON.stringify(found, null, 2)}\n`)
  const total = Object.values(found).reduce((s, c) => s + Object.values(c).reduce((a, b) => a + (b ?? 0), 0), 0)
  console.log(`${total} values off the scales in ${Object.keys(found).length} files${process.argv.includes('--write') ? ', written to tests/design-strays.json' : ''}`)
}
