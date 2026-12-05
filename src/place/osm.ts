// What Impulse asks of OpenStreetMap and Photon, kept apart from any route so a task can use it as well as Chat's
// map (web/maps.ts): a hotel guide measures distances, finds a place by name and draws its map by the same rules
// the chat follows. Our server asks and keeps the answers; who asked is never sent.
import { getObject, putObject } from '../storage/r2.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { fetchWith } from '../http.ts'

/** How we name ourselves to OpenStreetMap, as its rules ask: the app, and where to reach us. */
export const OSM_AGENT = 'Impulse/1.0 (https://impulse.you; ops@impulse.you)'
/** A kept tile is checked against the map again after this long (OpenStreetMap asks for at least seven days). */
const TILE_FRESH_MS = 7 * 86_400_000

/** Metres between two points in a straight line, on a sphere the size of the Earth (close enough for a town). */
export function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const k = Math.PI / 180
  const x = (a.lon - b.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k)
  return Math.round(Math.hypot(x, (a.lat - b.lat) * k) * 6371000)
}

/**
 * OpenStreetMap's fair-use share of its free tile server: new squares a day across everyone, the one total kept on
 * purpose (the owner's decision), since it is their server's limit and not ours. It is counted in TILE_SHARDS rows,
 * each allowed its share, and each new square counts on one picked at random: so no one row is written by every map
 * anyone opens, and the shares still add up to the total exactly, so it is never passed. Near the end of a busy
 * day one row can fill a little before the others; a square refused then is served from what we keep if we have it.
 */
export const TILES_PER_DAY = 20_000
export const TILE_SHARDS = 16
const tileShareLeft = () => allow(`tiles:all:${Math.floor(Math.random() * TILE_SHARDS)}`, TILES_PER_DAY / TILE_SHARDS, windows.DAY)

/** Why a tile could not be had: the day's tiles are used up, or the map could not be reached and none is kept. */
export class TileRefused extends Error {
  readonly why: 'limit' | 'unavailable'
  constructor(why: 'limit' | 'unavailable') {
    super(why === 'limit' ? 'Too many maps today.' : 'The map is not available right now.')
    this.why = why
  }
}

/**
 * A map tile, from what we keep or else from OpenStreetMap, then kept. OpenStreetMap's tile rules are followed:
 * we name ourselves, fetch nothing ahead of need, keep each tile at least a week and then ask whether it has
 * changed. New squares are rationed per person and overall: a map that is moved about needs many, a scraper
 * needs more. The overall 20,000 is OpenStreetMap's fair-use rule for its free tile server (TILES_PER_DAY). If the map cannot be reached, a tile we already hold is used as it is.
 */
export async function keptTile(userId: string, z: number, x: number, y: number): Promise<Uint8Array> {
  const key = `tiles/${z}/${x}/${y}.png`
  const kept = await getObject(key).catch(() => undefined)
  const age = kept ? Date.now() - Number(kept.meta.fetched ?? 0) : Infinity
  if (kept && age < TILE_FRESH_MS) return kept.data
  if (!(await allow(`tiles:${userId}`, ceilings.tilesPerPersonPerDay(), windows.DAY)) || !(await tileShareLeft())) {
    if (kept) return kept.data
    throw new TileRefused('limit')
  }
  const r = await fetchWith('maps', `https://tile.openstreetmap.org/${z}/${x}/${y}.png`, { headers: { 'user-agent': OSM_AGENT, referer: 'https://app.impulse.you/', ...(kept?.meta.etag ? { 'if-none-match': kept.meta.etag } : {}) }, timeoutMs: 8000 }).catch(() => undefined)
  if (kept && r?.status === 304) {
    await putObject(key, kept.data, 'image/png', { fetched: String(Date.now()), ...(kept.meta.etag ? { etag: kept.meta.etag } : {}) }).catch(() => {})
    return kept.data
  }
  if (!r?.ok || !/^image\/png/.test(r.headers.get('content-type') ?? '')) {
    if (kept) return kept.data
    throw new TileRefused('unavailable')
  }
  const data = Buffer.from(await r.arrayBuffer())
  if (data.length > 512 * 1024) {
    if (kept) return kept.data
    throw new TileRefused('unavailable')
  }
  const etag = r.headers.get('etag')
  await putObject(key, data, 'image/png', { fetched: String(Date.now()), ...(etag ? { etag } : {}) }).catch(() => {})
  return data
}

/**
 * Asks of a free service at most once every `ms`: each request waits its turn, and one whose turn is more than 4 s
 * away is not made at all (an empty answer is better than a person kept waiting). A request refused takes no turn,
 * so the queue only ever holds requests that are made: under steady demand the service is asked once every `ms`
 * and the rest are refused, rather than every turn going to a request that is then refused. The turns are kept in
 * memory, so the spacing holds for each copy of the server, not across them: two copies may each ask once a second.
 */
export function spaced(ms: number): () => Promise<boolean> {
  let last = 0
  return async () => {
    const now = Date.now()
    const turn = Math.max(now, last + ms)
    if (turn - now > 4000) return false
    last = turn
    if (turn > now) await new Promise((r) => setTimeout(r, turn - now))
    return true
  }
}

/**
 * Photon, the open geocoder komoot runs on OpenStreetMap's data (its terms: free for a project's use, "please be
 * fair - extensive usage will be throttled"). One request at a time, a second apart, from each copy of the server.
 */
export const photonTurn = spaced(1000)
export const photonBase = () => (process.env.PHOTON_URL ?? 'https://photon.komoot.io').replace(/\/+$/, '')

/**
 * The point of a place by its name, near another when one is given: for a guide's stay with no place on its own
 * page, or the public place its distances are measured from. Counted against the person's places for the day.
 * Nothing when Photon is slow, refuses, or knows no such place.
 */
export async function findPlace(userId: string, words: string, near?: { lat: number; lon: number }): Promise<{ lat: number; lon: number } | undefined> {
  if (!(await allow(`places:${userId}`, ceilings.placesPerPersonPerDay(), windows.DAY))) return undefined
  if (!(await photonTurn())) return undefined
  const bias = near ? `&lat=${near.lat.toFixed(4)}&lon=${near.lon.toFixed(4)}` : ''
  const r = await fetchWith('maps', `${photonBase()}/api/?q=${encodeURIComponent(words.slice(0, 120))}${bias}&limit=1&lang=en`, { headers: { 'user-agent': OSM_AGENT }, timeoutMs: 5000 }).catch(() => undefined)
  if (!r?.ok) return undefined
  const d = (await r.json().catch(() => ({}))) as { features?: Array<{ geometry?: { coordinates?: [number, number] } }> }
  const [lon, lat] = d.features?.[0]?.geometry?.coordinates ?? []
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat!) <= 90 && Math.abs(lon!) <= 180 ? { lat: Number(lat!.toFixed(6)), lon: Number(lon!.toFixed(6)) } : undefined
}
