// The arithmetic of looking at a picture full screen: how far it may be zoomed and moved, and where it goes
// when zoomed about a point (the fingers' midpoint, or a double tap). Kept apart from the screen so it can be
// tested: these are the rules the best web chat apps use (zoom 1 to 4, with give while the fingers are down).

export const MIN_ZOOM = 1
export const MAX_ZOOM = 4
/** While two fingers are down a picture may go past its limits a little, and returns on release. */
export const loose = (z: number) => Math.max(0.5, Math.min(MAX_ZOOM * 3, z))
export const settle = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z))

export interface View { x: number; y: number; z: number }

/** How far a picture of size `w` by `h` (as drawn at zoom 1) may be moved inside a `vw` by `vh` screen at zoom `z`. */
export function clampPan(v: View, w: number, h: number, vw: number, vh: number): View {
  const mx = Math.max(0, (w * v.z - vw) / 2)
  const my = Math.max(0, (h * v.z - vh) / 2)
  // (+ 0: a picture that cannot move is at 0, never at minus 0.)
  return { z: v.z, x: Math.max(-mx, Math.min(mx, v.x)) + 0, y: Math.max(-my, Math.min(my, v.y)) + 0 }
}

/**
 * Zooms to `z` keeping the point (`px`, `py`) of the screen still, where the screen's centre is (`cx`, `cy`):
 * what is under the fingers stays under the fingers.
 */
export function zoomAbout(v: View, z: number, px: number, py: number, cx: number, cy: number): View {
  const k = z / v.z
  return { z, x: (px - cx) * (1 - k) + v.x * k, y: (py - cy) * (1 - k) + v.y * k }
}

/** Where a picture drawn in box `to` must start so that it looks like it is still in box `from` (its thumbnail). */
export function fromThumb(from: { left: number; top: number; width: number; height: number }, to: { left: number; top: number; width: number; height: number }): { x: number; y: number; s: number } {
  // A thumbnail is cropped to fill its box, so the larger of the two ratios is the one that matches it.
  const s = Math.max(from.width / (to.width || 1), from.height / (to.height || 1))
  return { x: from.left + from.width / 2 - (to.left + to.width / 2), y: from.top + from.height / 2 - (to.top + to.height / 2), s }
}
