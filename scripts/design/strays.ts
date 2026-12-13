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

export type Kind = 'radius' | 'text' | 'shadow' | 'space' | 'motion'
export type Counts = Record<string, Partial<Record<Kind, number>>>

const ROOT = new URL('../../', import.meta.url).pathname
const RADII = new Set<number>(Object.values(RADIUS).filter((r) => r < 9999))
const SIZES = new Set<number>([...Object.values(TYPE).map((t) => t.size), CHAT_TEXT.iphone, CHAT_TEXT.other])
const SPACES = new Set<number>(SPACE)
const TIMES = new Set<number>([MOTION.quick, MOTION.base, MOTION.slow])
/** The scales' own variables: the theme's, and the message's shape that BUBBLE writes (tests/tokens.test.ts). */
const OWN_VAR = /^--(radius|text|elevation|motion|ease|spacing)-|^--(br|qi|bx|by|bb|qr)$/

/** True when every variable in a value is one of the scales' own, and it has at least one. */
function fromScale(value: string): boolean {
  const names = [...value.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!)
  return names.length > 0 && names.every((n) => OWN_VAR.test(n))
}
const px = (v: string) => (/^-?\d+(\.\d+)?px$/.test(v) ? Math.abs(parseFloat(v)) : /^-?\d+(\.\d+)?rem$/.test(v) ? Math.abs(parseFloat(v)) * 16 : NaN)
const ms = (v: string) => (/^\d+(\.\d+)?ms$/.test(v) ? parseFloat(v) : /^\d+(\.\d+)?s$/.test(v) ? parseFloat(v) * 1000 : NaN)

/** A file's code without its comments: a class named in a sentence is not a class used. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** Counts in one web component: Tailwind's classes and inline style objects. */
export function scanWeb(text: string): Partial<Record<Kind, number>> {
  const src = code(text)
  const n: Partial<Record<Kind, number>> = {}
  const add = (k: Kind) => (n[k] = (n[k] ?? 0) + 1)
  // Corners: Tailwind's own sizes (rounded, rounded-lg, rounded-t-xl) and bracketed values off the scale.
  for (const m of src.matchAll(/(?<![\w-])rounded(?:-(?:[trbl]|tl|tr|bl|br|s|e|ss|se|es|ee))?(?:-(xs|sm|md|lg|xl|2xl|3xl|4xl|\[[^\]\s]+\]))?(?![\w-])/g)) {
    const v = m[1]
    if (v === undefined) add('radius')
    else if (v.startsWith('[')) {
      const inner = v.slice(1, -1).replace(/_/g, ' ')
      if (!fromScale(inner) && !RADII.has(px(inner))) add('radius')
    } else add('radius')
  }
  // Text sizes: Tailwind's own (text-sm, text-2xl) and bracketed lengths off the scale. A bracketed colour is not a size.
  for (const m of src.matchAll(/(?<![\w-])text-(xs|sm|base|lg|xl|[2-9]xl|\[[^\]\s]+\])(?:\/[\w[\].]+)?(?![\w-])/g)) {
    const v = m[1]!
    if (!v.startsWith('[')) add('text')
    else {
      const inner = v.slice(1, -1)
      if (/^(length:)?-?\d/.test(inner) || /^clamp|^calc/.test(inner)) {
        if (!fromScale(inner) && !SIZES.has(px(inner.replace(/^length:/, '')))) add('text')
      }
    }
  }
  // Shadows: Tailwind's own sizes and any bracketed shadow not built from the scales.
  for (const m of src.matchAll(/(?<![\w-])shadow-(2xs|xs|sm|md|lg|xl|2xl|\[[^\]\s]+\])(?![\w-])/g)) {
    const v = m[1]!
    if (!v.startsWith('[') || (/\d/.test(v) && !fromScale(v.slice(1, -1)))) add('shadow')
  }
  // Spacing: bracketed padding, margin and gaps off the steps of 4.
  for (const m of src.matchAll(/(?<![\w])-?(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy])-\[([^\]\s]+)\](?![\w-])/g)) {
    const inner = m[1]!.replace(/_/g, ' ')
    if (!fromScale(inner) && !SPACES.has(px(inner))) add('space')
  }
  // Timing: durations off the three, and bracketed curves.
  for (const m of src.matchAll(/(?<![\w-])duration-(\d+|\[[^\]\s]+\])(?![\w-])/g)) {
    const v = m[1]!
    const t = v.startsWith('[') ? ms(v.slice(1, -1)) : Number(v)
    if (!(v.startsWith('[') && fromScale(v)) && !TIMES.has(t)) add('motion')
  }
  for (const m of src.matchAll(/(?<![\w-])ease-\[([^\]\s]+)\]/g)) if (!fromScale(m[1]!)) add('motion')
  // Inline styles: numbers for corners and sizes, and times in a transition or an animation.
  for (const m of src.matchAll(/\bborderRadius:\s*(-?\d+(?:\.\d+)?)\b/g)) if (!RADII.has(Number(m[1]))) add('radius')
  for (const m of src.matchAll(/\bfontSize:\s*(-?\d+(?:\.\d+)?)\b/g)) if (!SIZES.has(Number(m[1]))) add('text')
  for (const m of src.matchAll(/\b(?:transition|animation)(?:Duration)?:\s*['`"]([^'`"]+)['`"]/g)) for (const t of m[1]!.matchAll(/(\d+(?:\.\d+)?m?s)\b/g)) if (!TIMES.has(ms(t[1]!)) && ms(t[1]!) !== 0) add('motion')
  return n
}

/** Counts in a stylesheet: corners, text sizes, shadows and times in its rules (the scales' own definitions aside). */
export function scanCss(css: string): Partial<Record<Kind, number>> {
  const n: Partial<Record<Kind, number>> = {}
  const add = (k: Kind) => (n[k] = (n[k] ?? 0) + 1)
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const m of body.matchAll(/(?<![\w-])(--[\w-]+|[a-z-]+)\s*:\s*([^;{}]+);/g)) {
    const [prop, value] = [m[1]!, m[2]!.trim()]
    if (prop.startsWith('--')) {
      // A variable is judged where its kind is plain from its name: the scales' own are the definitions themselves.
      if (OWN_VAR.test(prop)) continue
      if (/shadow/.test(prop) && /\d/.test(value) && !fromScale(value) && value !== '0 0 #0000') add('shadow')
      continue
    }
    if (/^border(-[a-z]+)*-radius$/.test(prop)) {
      if (!fromScale(value) && !value.split(/\s+/).every((v) => RADII.has(px(v)) || v === '0' || v === '9999px' || v === 'inherit')) add('radius')
    } else if (prop === 'font-size') {
      if (!fromScale(value) && !SIZES.has(px(value)) && !/^(inherit|100%|1em)$/.test(value)) add('text')
    } else if (prop === 'box-shadow') {
      if (value !== 'none' && !fromScale(value)) add('shadow')
    } else if (/^(transition|animation)(-duration)?$/.test(prop)) {
      for (const t of value.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?m?s)\b/g)) if (ms(t[1]!) !== 0 && !TIMES.has(ms(t[1]!))) add('motion')
    }
  }
  return n
}

/** Counts in one of the app's files: numbers for corners, text, spacing and times in its styles. */
export function scanApp(text: string): Partial<Record<Kind, number>> {
  const src = code(text)
  const n: Partial<Record<Kind, number>> = {}
  const add = (k: Kind) => (n[k] = (n[k] ?? 0) + 1)
  for (const m of src.matchAll(/\b(?:border(?:Top|Bottom)?(?:Left|Right)?Radius):\s*(-?\d+(?:\.\d+)?)\b/g)) if (!RADII.has(Number(m[1])) && Number(m[1]) !== 0) add('radius')
  for (const m of src.matchAll(/\bfontSize:\s*(\d+(?:\.\d+)?)\b/g)) if (!SIZES.has(Number(m[1]))) add('text')
  for (const m of src.matchAll(/\b(?:padding|margin)(?:Horizontal|Vertical|Top|Bottom|Left|Right)?:\s*(-?\d+(?:\.\d+)?)\b|\b(?:gap|rowGap|columnGap):\s*(\d+(?:\.\d+)?)\b/g)) {
    const v = Math.abs(Number(m[1] ?? m[2]))
    if (!SPACES.has(v)) add('space')
  }
  for (const m of src.matchAll(/\bduration:\s*(\d+)\b/g)) if (!TIMES.has(Number(m[1]))) add('motion')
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
  const found = findStrays()
  if (process.argv.includes('--write')) writeFileSync(RECORD, `${JSON.stringify(found, null, 2)}\n`)
  const total = Object.values(found).reduce((s, c) => s + Object.values(c).reduce((a, b) => a + (b ?? 0), 0), 0)
  console.log(`${total} values off the scales in ${Object.keys(found).length} files${process.argv.includes('--write') ? ', written to tests/design-strays.json' : ''}`)
}
