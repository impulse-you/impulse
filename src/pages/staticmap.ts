// A hotel guide's map: a still picture from OpenStreetMap's tiles, made the first time someone opens the guide
// (fetching tiles nobody is looking at is what OpenStreetMap's rules call pre-emptive) and kept. The page runs no
// script, so there is no map to move about; the pins are HTML laid over the picture, placed in percent so they
// stay on their points at any width. No model is asked for any of it.
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

export const MAP_WIDTH = 720
export const MAP_HEIGHT = 480
/** Room at the edge for half a pin. */
const EDGE = 36
const TILE = 256
/** Closer than this, a town's streets fill the map and say little about where things are. */
const NEAREST = 16
const FARTHEST = 3

/** Gives the PNG of one tile (the guide's owner's ration and the shared cache stand behind it). */
export type TileSource = (z: number, x: number, y: number) => Promise<Uint8Array>

interface Point { lat: number; lon: number }

/** A point's place on the whole map at zoom z, in pixels from its top left corner. */
function project(p: Point, z: number): { x: number; y: number } {
  const size = TILE * 2 ** z
  const sin = Math.sin((Math.max(-85.05, Math.min(85.05, p.lat)) * Math.PI) / 180)
  return { x: ((p.lon + 180) / 360) * size, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size }
}

/**
 * The closest zoom at which every point fits the picture with room for its pin, and where the picture's top left
 * corner falls on the whole map. Nothing when even the farthest zoom cannot hold them.
 */
export function frame(points: Point[]): { z: number; left: number; top: number } | undefined {
  if (!points.length) return undefined
  for (let z = NEAREST; z >= FARTHEST; z--) {
    const at = points.map((p) => project(p, z))
    const xs = at.map((a) => a.x), ys = at.map((a) => a.y)
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    if (x1 - x0 > MAP_WIDTH - 2 * EDGE || y1 - y0 > MAP_HEIGHT - 2 * EDGE) continue
    return { z, left: Math.round((x0 + x1) / 2 - MAP_WIDTH / 2), top: Math.round((y0 + y1) / 2 - MAP_HEIGHT / 2) }
  }
  return undefined
}

/**
 * Where each point sits on the map, in percent of its width and height. The frame follows from the points alone,
 * so a page can place its pins before the picture under them has ever been made.
 */
export function placed(points: Point[]): Array<{ x: number; y: number }> | undefined {
  const f = frame(points)
  if (!f) return undefined
  return points.map((p) => {
    const q = project(p, f.z)
    return { x: Math.round(((q.x - f.left) / MAP_WIDTH) * 1000) / 10, y: Math.round(((q.y - f.top) / MAP_HEIGHT) * 1000) / 10 }
  })
}

/**
 * The map as a JPEG. At most 12 tiles are asked for (a 720 by 480 picture spans at most 4 by 3 of them); a square
 * past the top or bottom of the world is left white.
 */
export async function drawMap(points: Point[], tile: TileSource): Promise<Uint8Array | undefined> {
  const f = frame(points)
  if (!f) return undefined
  const n = 2 ** f.z
  const out = Buffer.alloc(MAP_WIDTH * MAP_HEIGHT * 4, 255)
  for (let ty = Math.floor(f.top / TILE); ty <= Math.floor((f.top + MAP_HEIGHT - 1) / TILE); ty++) {
    if (ty < 0 || ty >= n) continue
    for (let tx = Math.floor(f.left / TILE); tx <= Math.floor((f.left + MAP_WIDTH - 1) / TILE); tx++) {
      const img = PNG.sync.read(Buffer.from(await tile(f.z, ((tx % n) + n) % n, ty)))
      // Where this tile's pixels land in the picture, clipped to it.
      const dx = tx * TILE - f.left, dy = ty * TILE - f.top
      for (let y = Math.max(0, dy); y < Math.min(MAP_HEIGHT, dy + Math.min(TILE, img.height)); y++) {
        const from = ((y - dy) * img.width + Math.max(0, -dx)) * 4
        const to = (y * MAP_WIDTH + Math.max(0, dx)) * 4
        const width = Math.min(MAP_WIDTH, dx + Math.min(TILE, img.width)) - Math.max(0, dx)
        if (width > 0) img.data.copy(out, to, from, from + width * 4)
      }
    }
  }
  return jpeg.encode({ data: out, width: MAP_WIDTH, height: MAP_HEIGHT }, 82).data
}
