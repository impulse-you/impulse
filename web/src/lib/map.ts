// The small map in a location bubble, as WhatsApp shows one. It is drawn from standard map tiles (256px
// squares addressed by zoom, column and row), which our own server fetches and keeps (/api/chat/tile), so the
// phone never asks the map provider anything. This file is the arithmetic: which tiles cover a box centred on
// a place, and where each sits in the box.

export const TILE = 256

/** A place as a point on the whole-world picture at a zoom level, in pixels. */
export function worldPoint(lat: number, lon: number, z: number): { x: number; y: number } {
  const n = TILE * 2 ** z
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat))
  const rad = (clamped * Math.PI) / 180
  return { x: ((lon + 180) / 360) * n, y: ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n }
}

export interface PlacedTile { z: number; x: number; y: number; left: number; top: number }

/** The tiles that cover a `width` by `height` box with the place at its centre, and where to put each. */
export function tilesFor(lat: number, lon: number, width: number, height: number, z = 15): PlacedTile[] {
  const p = worldPoint(lat, lon, z)
  const left = p.x - width / 2
  const top = p.y - height / 2
  const max = 2 ** z
  const out: PlacedTile[] = []
  for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + height - 1) / TILE); ty++) {
    if (ty < 0 || ty >= max) continue
    for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + width - 1) / TILE); tx++) {
      // The world wraps sideways.
      out.push({ z, x: ((tx % max) + max) % max, y: ty, left: Math.round(tx * TILE - left), top: Math.round(ty * TILE - top) })
    }
  }
  return out
}

/** Our own address for a tile. */
export const tileUrl = (t: Pick<PlacedTile, 'z' | 'x' | 'y'>) => `/api/chat/tile/${t.z}/${t.x}/${t.y}`
