// The map, places and calendar parts of Chat (issue #172), apart from the conversation itself (web/chat.ts):
// map tiles, places by name and the name of a picked point, each asked of OpenStreetMap's services or Photon by
// our server and kept, so a phone never tells a provider where it is looking; and a date in a message as a
// calendar file.
import { createHash } from 'node:crypto'
import { route, json } from '../server.ts'
import { AuthError } from './auth.ts'
import { getObject, putObject } from '../storage/r2.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { me, open } from './chat.ts'

/** How we name ourselves to OpenStreetMap, as its rules ask: the app, and where to reach us. */
const OSM_AGENT = 'Impulse/1.0 (https://impulse.you; ops@impulse.you)'
/** A kept tile is checked against the map again after this long (OpenStreetMap asks for at least seven days). */
const TILE_FRESH_MS = 7 * 86_400_000

/**
 * A date or time tapped in a message, as a calendar event (lib/when.ts in the app): a standard calendar file, which
 * an iPhone opens in its own "add event" screen and an Android phone or a computer hands to its calendar. It carries
 * only what the app sends: a short title and the time. An address the phone opens is what brings up that screen, so
 * the title is in it; the message itself is not sent, to keep it out of request logs and history. Signed in only.
 */
route('GET', '/api/chat/event.ics', async (_req, res, ctx) => {
  me(ctx)
  const sp = ctx.url.searchParams
  const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => '\\' + c).replace(/\r\n|\r|\n/g, '\\n')
  // A line longer than 75 bytes is folded onto the next with a leading space (RFC 5545 3.1), never inside a character.
  const fold = (line: string) => {
    const out: string[] = []
    let cur = '', size = 0
    for (const ch of line) {
      const n = Buffer.byteLength(ch)
      if (size + n > (out.length ? 74 : 75)) (out.push(cur), (cur = ''), (size = 0))
      cur += ch
      size += n
    }
    out.push(cur)
    return out.join('\r\n ')
  }
  const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  // Cut at 120 characters as a person sees them, so an emoji or a flag is never split (a cut by UTF-16 units can
  // leave half of one, which the file then carries as a replacement mark).
  const title = Array.from(new Intl.Segmenter().segment((sp.get('t') ?? '').trim()), (g) => g.segment).slice(0, 120).join('') || 'Event'
  const day = sp.get('d')
  const start = new Date(sp.get('s') ?? '')
  // A whole-day event's day must be a real one (20261399 is not): it is built and must read back the same.
  const realDay = !!day && /^\d{8}$/.test(day) && new Date(Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8))).toISOString().slice(0, 10).replace(/-/g, '') === day
  if (day && !realDay) throw new AuthError('Bad request.')
  if (!realDay && Number.isNaN(start.getTime())) throw new AuthError('Bad request.')
  const endAt = new Date(sp.get('e') ?? '')
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Impulse//Chat//EN', 'BEGIN:VEVENT', `UID:${Date.now()}-${Math.random().toString(36).slice(2)}@impulse.you`, `DTSTAMP:${stamp(new Date())}`]
  if (realDay && day) {
    const next = new Date(Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8) + 1)).toISOString().slice(0, 10).replace(/-/g, '')
    lines.push(`DTSTART;VALUE=DATE:${day}`, `DTEND;VALUE=DATE:${next}`)
  } else {
    const end = !Number.isNaN(endAt.getTime()) && endAt > start ? endAt : new Date(start.getTime() + 3600e3)
    lines.push(`DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`)
  }
  lines.push(`SUMMARY:${esc(title)}`)
  lines.push('END:VEVENT', 'END:VCALENDAR')
  res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="event.ics"', 'cache-control': 'no-store' }).end(lines.map(fold).join('\r\n') + '\r\n')
})

/**
 * A map tile, for location bubbles and the full-screen map. The server fetches it from OpenStreetMap when
 * someone first looks at that square and keeps it, so a phone never contacts the map provider itself (which
 * would tell it where the person is looking). OpenStreetMap's tile rules are followed: we name ourselves,
 * fetch nothing ahead of need, keep each tile at least a week and then ask whether it has changed, and show
 * their credit on every map. If the map cannot be reached, a tile we already hold is served as it is.
 */
route('GET', '/api/chat/tile/:z/:x/:y', async (_req, res, ctx) => {
  const u = open(ctx)
  const [z, x, y] = [ctx.params.z, ctx.params.x, ctx.params.y].map((n) => (/^\d{1,7}$/.test(n ?? '') ? Number(n) : -1)) as [number, number, number]
  if (z < 3 || z > 18 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw new AuthError('Bad request.')
  const key = `tiles/${z}/${x}/${y}.png`
  const headers = { 'content-type': 'image/png', 'cache-control': 'private, max-age=604800' }
  const kept = await getObject(key).catch(() => undefined)
  const age = kept ? Date.now() - Number(kept.meta.fetched ?? 0) : Infinity
  if (kept && age < TILE_FRESH_MS) return void res.writeHead(200, headers).end(Buffer.from(kept.data))
  const serveKept = () => void res.writeHead(200, headers).end(Buffer.from(kept!.data))
  // New squares are rationed per person and overall: a map that is moved about needs many, a scraper needs more.
  // The overall 20,000 is OpenStreetMap's fair-use rule for its free tile server, the one total across everyone kept on purpose.
  if (!(await allow(`tiles:${u.id}`, ceilings.tilesPerPersonPerDay(), windows.DAY)) || !(await allow('tiles:all', 20_000, windows.DAY))) {
    if (kept) return serveKept()
    throw new AuthError('Too many maps today.', 429)
  }
  const r = await fetch(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`, { headers: { 'user-agent': OSM_AGENT, referer: 'https://app.impulse.you/', ...(kept?.meta.etag ? { 'if-none-match': kept.meta.etag } : {}) }, signal: AbortSignal.timeout(8000) }).catch(() => undefined)
  if (kept && r?.status === 304) {
    await putObject(key, kept.data, 'image/png', { fetched: String(Date.now()), ...(kept.meta.etag ? { etag: kept.meta.etag } : {}) }).catch(() => {})
    return serveKept()
  }
  if (!r?.ok || !/^image\/png/.test(r.headers.get('content-type') ?? '')) {
    if (kept) return serveKept()
    throw new AuthError('The map is not available right now.', 502)
  }
  const data = Buffer.from(await r.arrayBuffer())
  if (data.length > 512 * 1024) {
    if (kept) return serveKept()
    throw new AuthError('The map is not available right now.', 502)
  }
  const etag = r.headers.get('etag')
  await putObject(key, data, 'image/png', { fetched: String(Date.now()), ...(etag ? { etag } : {}) }).catch(() => {})
  res.writeHead(200, headers).end(data)
})

/**
 * Asks of a free service at most once every `ms`: each request waits its turn, and one whose turn is more than 4 s
 * away is not made at all (an empty answer is better than a person kept waiting). A request refused takes no turn,
 * so the queue only ever holds requests that are made: under steady demand the service is asked once every `ms`
 * and the rest are refused, rather than every turn going to a request that is then refused. The turns are kept in
 * memory, so the spacing holds for each copy of the server, not across them: two copies may each ask once a second.
 */
function spaced(ms: number): () => Promise<boolean> {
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
 * Places by name for the "Send location" screen, as WhatsApp lists them: what is around a point, or what
 * matches a search near it. From Photon, the open geocoder komoot runs on OpenStreetMap's data (its terms:
 * free for a project's use, "please be fair - extensive usage will be throttled"). OpenStreetMap's own services
 * do not allow this: their place listing forbids an app backend, their address service forbids search as you
 * type. As with tiles, our server asks and keeps the answer; the phone never contacts the provider, and who
 * asked is never sent. When Photon is slow, refuses or is gone, the list is simply empty.
 */
const photonTurn = spaced(1000)
const photonBase = () => (process.env.PHOTON_URL ?? 'https://photon.komoot.io').replace(/\/+$/, '')
export interface NamedPlace { lat: number; lon: number; label: string; address: string; kind: string; metres?: number }
interface PhotonFeature { geometry?: { coordinates?: [number, number] }; properties?: Record<string, string | number | undefined> }
function namedPlace(f: PhotonFeature, near?: { lat: number; lon: number }): NamedPlace | undefined {
  const [lon, lat] = f.geometry?.coordinates ?? []
  const pr = f.properties ?? {}
  const label = String(pr.name ?? '').trim().slice(0, 80)
  if (!label || !Number.isFinite(lat) || !Number.isFinite(lon)) return undefined
  // A road on its own is not a place to send.
  if (pr.osm_key === 'highway') return undefined
  const street = [pr.housenumber, pr.street].filter(Boolean).join(' ')
  const area = [pr.locality ?? pr.district, pr.city ?? pr.county, pr.state].filter(Boolean).map(String)
  const address = [street, ...area].filter((v, n, all) => v && v !== label && all.indexOf(v) === n).join(', ').slice(0, 200)
  const out: NamedPlace = { lat: Number(lat!.toFixed(6)), lon: Number(lon!.toFixed(6)), label, address, kind: String(pr.osm_value ?? pr.osm_key ?? '') }
  if (near) out.metres = metresBetween(out, near)
  return out
}
function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const k = Math.PI / 180
  const x = (a.lon - b.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k)
  return Math.round(Math.hypot(x, (a.lat - b.lat) * k) * 6371000)
}

route('GET', '/api/chat/places', async (_req, res, ctx) => {
  const u = open(ctx)
  const sp = ctx.url.searchParams
  const lat = Number(sp.get('lat')), lon = Number(sp.get('lon'))
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || sp.get('lat') === null || sp.get('lon') === null) throw new AuthError('Bad request.')
  const words = (sp.get('q') ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (sp.has('q') && words.length < 3) return json(res, 200, { places: [] })
  const near = { lat, lon }
  // Nearby: by position rounded to about 110 m, kept a week. A search: by its words near about 1 km, kept a day.
  const key = words
    ? `places/q/${createHash('sha256').update(`${words.toLowerCase()}|${lat.toFixed(2)}|${lon.toFixed(2)}`).digest('hex').slice(0, 32)}.json`
    : `places/near/${lat.toFixed(3)}_${lon.toFixed(3)}.json`
  const fresh = words ? 86_400_000 : 7 * 86_400_000
  const kept = await getObject(key).catch(() => undefined)
  if (kept && Date.now() - Number(kept.meta.fetched ?? 0) < fresh) {
    const list = JSON.parse(Buffer.from(kept.data).toString('utf8')) as NamedPlace[]
    // Measured from where this person is, and around a point put nearest first again: the list was kept in the
    // order of whoever asked first, up to about 110 m away. A search keeps Photon's order.
    const measured = list.map((p) => ({ ...p, metres: metresBetween(p, near) }))
    return json(res, 200, { places: words ? measured : measured.sort((a, b) => a.metres - b.metres) })
  }
  const none = () => json(res, 200, { places: [] })
  if (!(await allow(`places:${u.id}`, ceilings.placesPerPersonPerDay(), windows.DAY))) return none()
  // One request at a time, a second apart, from each copy of the server (see spaced): being fair to a free service.
  if (!(await photonTurn())) return none()
  const url = words
    ? `${photonBase()}/api/?q=${encodeURIComponent(words)}&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&limit=8&lang=en`
    : `${photonBase()}/reverse?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&radius=0.3&limit=20&lang=en`
  const r = await fetch(url, { headers: { 'user-agent': OSM_AGENT }, signal: AbortSignal.timeout(5000) }).catch(() => undefined)
  if (!r?.ok) return none()
  // An answer that cannot be read is no answer: nothing is kept, so the spot is asked again next time rather than
  // listing nothing for a week. A readable answer with no places is kept like any other.
  const d = (await r.json().catch(() => undefined)) as { features?: unknown } | null | undefined
  if (!d || typeof d !== 'object' || !Array.isArray(d.features)) return none()
  const seen = new Set<string>()
  const list = (d.features as PhotonFeature[])
    .map((f) => namedPlace(f, near))
    .filter((p): p is NamedPlace => !!p && !seen.has(p.label.toLowerCase()) && !!seen.add(p.label.toLowerCase()))
    .sort((a, b) => (words ? 0 : (a.metres ?? 0) - (b.metres ?? 0)))
    .slice(0, words ? 8 : 12)
  await putObject(key, JSON.stringify(list.map(({ metres: _m, ...p }) => p)), 'application/json', { fetched: String(Date.now()) }).catch(() => {})
  json(res, 200, { places: list })
})
/** Nominatim's rule is one request a second, and a tenth more is left between them. */
const nominatimTurn = spaced(1100)
/** A kept name is asked again after a week, as places around a point are: a shop closes, a street is renamed. */
const NAME_FRESH_MS = 7 * 86_400_000
/**
 * The name and address of a point on the map, for a place the person picked to send. Asked of OpenStreetMap's
 * Nominatim by our server (never by the phone), kept by position to about ten metres so the same spot is asked at
 * most once a week, and held to its rule of one request a second. Only a person's own pick asks; nothing is looked
 * up in bulk.
 */
route('GET', '/api/chat/place', async (_req, res, ctx) => {
  const u = open(ctx)
  const lat = Number(ctx.url.searchParams.get('lat')), lon = Number(ctx.url.searchParams.get('lon'))
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new AuthError('Bad request.')
  const key = `places/${lat.toFixed(4)}_${lon.toFixed(4)}.json`
  const kept = await getObject(key).catch(() => undefined)
  const keptName = kept ? (JSON.parse(Buffer.from(kept.data).toString('utf8')) as { label: string; address: string }) : undefined
  // A name kept within the week is served as it is. An older one, or one kept with no note of when, is asked again,
  // and is still served whenever a new answer cannot be had, as a kept map tile is.
  if (kept && Date.now() - Number(kept.meta.fetched ?? 0) < NAME_FRESH_MS) return json(res, 200, keptName)
  const none = () => json(res, 200, keptName ?? { label: '', address: '' })
  if (!(await allow(`place:${u.id}`, ceilings.placeNamesPerPersonPerDay(), windows.DAY))) return none()
  if (!(await nominatimTurn())) return none()
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`, { headers: { 'user-agent': OSM_AGENT, 'accept-language': 'en' }, signal: AbortSignal.timeout(6000) }).catch(() => undefined)
  if (!r?.ok) return none()
  // An answer that cannot be read is no answer: nothing is kept, so the point is named when it is next picked. A
  // readable answer with no name (a point in the sea) is kept like any other.
  const d = (await r.json().catch(() => undefined)) as { name?: string; display_name?: string; address?: Record<string, string> } | null | undefined
  if (!d || typeof d !== 'object' || Array.isArray(d)) return none()
  const a = d.address ?? {}
  const street = [a.house_number, a.road ?? a.pedestrian ?? a.neighbourhood].filter(Boolean).join(' ')
  const town = a.city ?? a.town ?? a.village ?? a.suburb ?? a.county ?? ''
  const address = [street, a.suburb && a.suburb !== town ? a.suburb : '', town, a.state].filter(Boolean).filter((v, n, all) => all.indexOf(v) === n).join(', ').slice(0, 200) || (d.display_name ?? '').slice(0, 200)
  const label = (d.name || street || town || '').slice(0, 80)
  // The name is not said twice: an address that begins with it carries on from after it.
  const rest = address.startsWith(`${label}, `) ? address.slice(label.length + 2) : address === label ? '' : address
  const out = { label, address: rest }
  await putObject(key, JSON.stringify(out), 'application/json', { fetched: String(Date.now()) }).catch(() => {})
  json(res, 200, out)
})
