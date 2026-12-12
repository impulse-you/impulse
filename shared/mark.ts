// Impulse's mark (issue #363): "im" written by hand in one stroke, with the i's dot. It also reads as a wave. The
// owner chose it over the printed "im" on a disc, for the hand in it.
//
// It is drawn once, here. The web client and the Android app draw it from these numbers, and a script writes the
// picture files from them (scripts/brand-mark.ts), so there is one mark everywhere (tests/mark.test.ts). The slight
// unevenness is in the numbers themselves: a pen's wobble, with no filter to draw it, since a phone and the tools
// that make the pictures do not all draw filters.

/** The square the mark is drawn in. */
export const MARK_BOX = 64

/**
 * The stroke: where the pen starts, then each curve as its two handles and its end. It runs from the foot of the i,
 * up and over its stem, and through the m's two arches.
 */
export const MARK_START: [number, number] = [8.2, 40.3]
export const MARK_CURVES: Array<[number, number, number, number, number, number]> = [
  [12.1, 30.2, 16.8, 25.7, 19.1, 30.8],
  [21.2, 36.1, 16.9, 45.2, 21.2, 44.8],
  [26.1, 44.6, 26.8, 31.2, 32.1, 30.7],
  [37.2, 30.9, 33.1, 45.1, 37.2, 44.9],
  [42.1, 44.7, 41.8, 31.1, 47.2, 30.8],
  [52.1, 31.2, 48.3, 44.2, 56.1, 41.8],
]
/** The i's dot. */
export const MARK_DOT = { cx: 19.2, cy: 19.1, r: 2.3 }

/** The stroke as an SVG path. */
export const markPath = (): string => `M${MARK_START.join(' ')}` + MARK_CURVES.map((c) => ` C${c[0]} ${c[1]} ${c[2]} ${c[3]} ${c[4]} ${c[5]}`).join('')

/** A point on one curve, `t` of the way along it. */
function at(from: [number, number], c: (typeof MARK_CURVES)[number], t: number): [number, number] {
  const u = 1 - t
  return [0, 1].map((i) => u * u * u * from[i]! + 3 * u * u * t * c[i]! + 3 * u * t * t * c[2 + i]! + t * t * t * c[4 + i]!) as [number, number]
}

/** Points along the whole stroke, `steps` to a curve: for its length, and for checking where it reaches. */
export function markPoints(steps = 24): Array<[number, number]> {
  const out: Array<[number, number]> = [MARK_START]
  let from = MARK_START
  for (const c of MARK_CURVES) {
    for (let i = 1; i <= steps; i++) out.push(at(from, c, i / steps))
    from = [c[4], c[5]]
  }
  return out
}

/** How long the stroke is, in the box's units. Writing it out is drawing this much of a dashed line. */
export function markLength(): number {
  const pts = markPoints(48)
  let n = 0
  for (let i = 1; i < pts.length; i++) n += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1])
  return n
}

/** How heavy the line is for a mark drawn `size` points across: heavier when small, so it stays a line. */
export const markWeight = (size: number): number => (size >= 72 ? 2.4 : size >= 40 ? 2.8 : size >= 28 ? 3.4 : size >= 20 ? 4.4 : 5.6)

/**
 * While Impulse works, ink flows through the mark: in at the left border of its round button, along the whole "im",
 * and out at the right border, without stopping. The line it follows is the mark's own stroke with a lead in from
 * the left and a lead out to the right, as a hand comes onto the paper and leaves it. Both reach past the round edge,
 * which cuts them off, so the ink is seen to touch the border on each side.
 */
export const MARK_LEAD_START: [number, number] = [-10, 41.2]
export const MARK_LEAD_IN: (typeof MARK_CURVES)[number] = [-4, 41.9, 3.4, 42.6, MARK_START[0], MARK_START[1]]
export const MARK_LEAD_OUT: (typeof MARK_CURVES)[number] = [61.2, 40.1, 67, 40.9, 74, 41.3]

const curves = (cs: Array<(typeof MARK_CURVES)[number]>) => cs.map((c) => ` C${c[0]} ${c[1]} ${c[2]} ${c[3]} ${c[4]} ${c[5]}`).join('')
/** The line the ink flows along, as an SVG path. */
export const markFlowPath = (): string => `M${MARK_LEAD_START.join(' ')}` + curves([MARK_LEAD_IN, ...MARK_CURVES, MARK_LEAD_OUT])

/** Points along that line. */
export function markFlowPoints(steps = 24): Array<[number, number]> {
  const out: Array<[number, number]> = [MARK_LEAD_START]
  let from = MARK_LEAD_START
  for (const c of [MARK_LEAD_IN, ...MARK_CURVES, MARK_LEAD_OUT]) {
    for (let i = 1; i <= steps; i++) out.push(at(from, c, i / steps))
    from = [c[4], c[5]]
  }
  return out
}
/** How long that line is, in the box's units. */
export function markFlowLength(): number {
  const pts = markFlowPoints(48)
  let n = 0
  for (let i = 1; i < pts.length; i++) n += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1])
  return n
}

/**
 * How much of that line is ink at any moment, and how long the ink takes to travel the line once. The ink and the gap
 * behind it are the whole line together, so after one pass the pattern is where it began: ink comes in on the left as
 * it leaves on the right, and nothing is seen to start over.
 */
export const MARK_FLOW_PART = 0.7
export const MARK_FLOW_MS = 2000
export interface MarkPicture {
  /** The picture's size in pixels. */
  size: number
  /** How much of the picture the mark's square takes: 1 fills it, 0.6 leaves room round it (an icon a launcher crops). */
  scale: number
  ink: string
  /** What is behind the mark: nothing, the whole square, a square with round corners, or a disc. */
  ground?: { shape: 'square' | 'rounded' | 'disc'; fill: string; line?: string }
  weight?: number
}

/** The mark as a whole SVG picture, for the files a browser or a phone is handed. */
export function markSvg(o: MarkPicture): string {
  const s = o.size
  const k = (s * o.scale) / MARK_BOX
  const off = (s - MARK_BOX * k) / 2
  const w = o.weight ?? markWeight(s * o.scale)
  const line = o.ground?.line ? ` stroke="${o.ground.line}" stroke-width="${Math.max(1, s / 64)}"` : ''
  const half = o.ground?.line ? Math.max(1, s / 64) / 2 : 0
  const ground = !o.ground ? ''
    : o.ground.shape === 'disc' ? `<circle cx="${s / 2}" cy="${s / 2}" r="${s / 2 - half}" fill="${o.ground.fill}"${line}/>`
    : `<rect x="${half}" y="${half}" width="${s - 2 * half}" height="${s - 2 * half}"${o.ground.shape === 'rounded' ? ` rx="${Math.round(s * 0.22)}"` : ''} fill="${o.ground.fill}"${line}/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" width="${s}" height="${s}">${ground}<g transform="translate(${off} ${off}) scale(${k})"><path d="${markPath()}" fill="none" stroke="${o.ink}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${MARK_DOT.cx}" cy="${MARK_DOT.cy}" r="${Math.max(MARK_DOT.r, w * 0.82)}" fill="${o.ink}"/></g></svg>\n`
}
