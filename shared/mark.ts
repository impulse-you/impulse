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
/**
 * The hairline ring round the mark where it sits on a disc: its radius and its width, in the box's units. The whole
 * width is inside the box, with a little to spare. Drawn with its outer edge on the box's own edge, the box cut it
 * flat at the top, the bottom and each side (the owner's screenshot, 2026-12-12).
 */
export const MARK_RING = { r: 30.8, width: 1.2 }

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

/** How long one writing of the mark takes while Impulse works, and how much of that it rests written. */
export const MARK_WRITE_MS = 1800
export const MARK_WRITE_REST = 0.3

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
  // A line is drawn wholly inside the picture: in by its own width, so its outer edge stops half a width short of the
  // picture's edge and is never cut by it.
  const half = o.ground?.line ? Math.max(1, s / 64) : 0
  const ground = !o.ground ? ''
    : o.ground.shape === 'disc' ? `<circle cx="${s / 2}" cy="${s / 2}" r="${s / 2 - half}" fill="${o.ground.fill}"${line}/>`
    : `<rect x="${half}" y="${half}" width="${s - 2 * half}" height="${s - 2 * half}"${o.ground.shape === 'rounded' ? ` rx="${Math.round(s * 0.22)}"` : ''} fill="${o.ground.fill}"${line}/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" width="${s}" height="${s}">${ground}<g transform="translate(${off} ${off}) scale(${k})"><path d="${markPath()}" fill="none" stroke="${o.ink}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${MARK_DOT.cx}" cy="${MARK_DOT.cy}" r="${Math.max(MARK_DOT.r, w * 0.82)}" fill="${o.ink}"/></g></svg>\n`
}
