// A hotel guide's map: the zoom that holds every pin, the tiles stitched into one still picture, the tiles kept
// and counted against their owner's day, and the map on the guide with its numbered pins. The tiles are fakes,
// coloured by square, so no real square's kept tile is ever replaced; Photon is stood in for.
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { answer, asked, hasDb, limited, PNG as ONE_PIXEL, png, q, resetStandIn, restoreFetch, spent, standIn, start, stop, unexpected, wipe, withR2 } from './helpers/chat.ts'
import { users } from '../src/db/repo.ts'
import { ceilings } from '../src/safety/limits.ts'
import { deleteObject, getObject, listKeys } from '../src/storage/r2.ts'
import { keptTile, metresBetween, TileRefused } from '../src/place/osm.ts'
import { drawMap, frame, MAP_HEIGHT, MAP_WIDTH, type TileSource } from '../src/pages/staticmap.ts'
import { pages, render } from '../src/pages/pages.ts'
import { readGuide } from '../src/pages/guide.ts'

const made = new Set<string>()
before(async () => {
  standIn()
  await start()
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
afterEach(async () => {
  resetStandIn()
  await Promise.all([...made].map((k) => deleteObject(k).catch(() => {})))
  made.clear()
  assert.deepEqual(unexpected.splice(0), [], 'a request reached a map service no test had stood in for')
})
after(async () => {
  restoreFetch()
  await stop()
})

/** A tile of one colour, the colour saying which square it is. */
const colourOf = (x: number, y: number) => [(x * 53) % 256, (y * 97) % 256, ((x + y) * 31) % 256]
const tileOf = (x: number, y: number) => {
  const t = new PNG({ width: 256, height: 256 })
  const [r, g, b] = colourOf(x, y)
  for (let i = 0; i < t.data.length; i += 4) (t.data[i] = r!), (t.data[i + 1] = g!), (t.data[i + 2] = b!), (t.data[i + 3] = 255)
  return new Uint8Array(PNG.sync.write(t))
}
function fakeTiles() {
  const wanted: string[] = []
  const tiles: TileSource = async (z, x, y) => (wanted.push(`${z}/${x}/${y}`), tileOf(x, y))
  return { tiles, wanted }
}
/** A point's pixel on the whole map at zoom z (the same sum the map uses, done again here). */
const pixel = (p: { lat: number; lon: number }, z: number) => {
  const size = 256 * 2 ** z
  const s = Math.sin((p.lat * Math.PI) / 180)
  return { x: ((p.lon + 180) / 360) * size, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size }
}

const UDAIPUR = [{ lat: 24.5764, lon: 73.6835 }, { lat: 24.6012, lon: 73.6801 }, { lat: 24.5712, lon: 73.6915 }, { lat: 24.585, lon: 73.712 }]

test('the map takes the closest zoom that holds every pin with room at the edge', () => {
  assert.equal(frame([UDAIPUR[0]!])!.z, 16, 'one stay: close in, but not so close the streets say nothing')
  const f = frame(UDAIPUR)!
  const fits = (z: number) => {
    const at = UDAIPUR.map((p) => pixel(p, z))
    const w = Math.max(...at.map((a) => a.x)) - Math.min(...at.map((a) => a.x)), h = Math.max(...at.map((a) => a.y)) - Math.min(...at.map((a) => a.y))
    return w <= MAP_WIDTH - 72 && h <= MAP_HEIGHT - 72
  }
  assert.ok(fits(f.z) && !fits(f.z + 1), `zoom ${f.z} holds them and ${f.z + 1} does not`)
  assert.equal(frame([{ lat: 10, lon: -170 }, { lat: 10, lon: 170 }]), undefined, 'across the world: no map')
  assert.equal(frame([]), undefined)
})

test('the tiles are stitched into one 720 by 480 JPEG, each square where it belongs, at most 12 of them, and the pins land on their points', async () => {
  const { tiles, wanted } = fakeTiles()
  const m = (await drawMap(UDAIPUR, tiles))!
  assert.ok(wanted.length >= 4 && wanted.length <= 12, `${wanted.length} tiles`)
  assert.equal(new Set(wanted).size, wanted.length, 'each square once')
  const img = jpeg.decode(m.jpeg, { useTArray: true })
  assert.deepEqual([img.width, img.height], [MAP_WIDTH, MAP_HEIGHT])
  const z = frame(UDAIPUR)!.z
  for (const [k, p] of UDAIPUR.entries()) {
    const at = m.at[k]!
    assert.ok(at.x >= 5 && at.x <= 95 && at.y >= 7.5 && at.y <= 92.5, `pin ${k} inside the edge: ${JSON.stringify(at)}`)
    // The picture under the pin is the colour of the square the point is in.
    const px = Math.min(MAP_WIDTH - 1, Math.round((at.x / 100) * MAP_WIDTH)), py = Math.min(MAP_HEIGHT - 1, Math.round((at.y / 100) * MAP_HEIGHT))
    const q0 = pixel(p, z)
    const want = colourOf(Math.floor(q0.x / 256), Math.floor(q0.y / 256))
    const i = (py * MAP_WIDTH + px) * 4
    const got = [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!]
    assert.ok(got.every((c, n) => Math.abs(c - want[n]!) < 24), `pin ${k}: ${got} is not ${want}`)
  }
  // A tile that cannot be had leaves no map.
  await assert.rejects(drawMap(UDAIPUR, async () => { throw new TileRefused('limit') }), TileRefused)
})

test('a guide’s tiles come from the shared cache and count against its owner’s day and the 20,000 total', withR2, async () => {
  const u = await users.create('+919800000061', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'm61@mail.impulse.you' })
  const square = () => ({ z: 18, x: Math.floor(Math.random() * 2 ** 18), y: Math.floor(Math.random() * 2 ** 18) })
  const t = square()
  made.add(`tiles/${t.z}/${t.x}/${t.y}.png`)
  answer(() => png(ONE_PIXEL))
  const count = async (key: string) => (await q<{ count: number }>(`SELECT count FROM limits WHERE key = $1`, [key]))[0]?.count ?? 0
  const all = await count('tiles:all')
  assert.deepEqual(await limited(() => keptTile(u.id, t.z, t.x, t.y)), Buffer.from(ONE_PIXEL))
  assert.equal(asked.length, 1)
  assert.equal(await count(`tiles:${u.id}`), 1)
  assert.equal(await count('tiles:all'), all + 1)
  assert.deepEqual((await getObject(`tiles/${t.z}/${t.x}/${t.y}.png`))!.data, ONE_PIXEL, 'kept for everyone')
  await limited(() => keptTile(u.id, t.z, t.x, t.y))
  assert.equal(asked.length, 1, 'kept: not asked again, not counted again')
  assert.equal(await count(`tiles:${u.id}`), 1)
  await spent(`tiles:${u.id}`, ceilings.tilesPerPersonPerDay())
  const next = square()
  await assert.rejects(limited(() => keptTile(u.id, next.z, next.x, next.y)), (e: unknown) => e instanceof TileRefused && e.why === 'limit')
  assert.equal(asked.length, 1, 'past the person’s day, nothing more is fetched')
})

test('a guide’s map: pins numbered like the cards, the public place starred, credited to OpenStreetMap, and a stay found by name far off is left off', withR2, async () => {
  const u = await users.create('+919800000062', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'm62@mail.impulse.you' })
  const owner = (await users.byId(u.id))!
  // Photon: the palace is in town, the third stay's name is a place 40 km away.
  answer((url) => {
    const words = url.searchParams.get('q') ?? ''
    const at = words.startsWith('City Palace') ? [73.6835, 24.5764] : words.startsWith('Amet Haveli') ? [73.32, 24.42] : [73.7125, 24.5854]
    return Response.json({ features: [{ geometry: { coordinates: at } }] })
  })
  const sent = {
    title: 'Udaipur stays for 12 to 15 Dec', place: 'Udaipur', check_in: '2026-12-12', check_out: '2026-12-15', guests: '2 adults', priority: 'location', intro: 'Close to the City Palace.', anchor: 'City Palace', currency: 'INR', pick: 1,
    options: [
      { name: 'Lakend', room: 'Family room', per_night: 9800, total: 29400, taxes_included: true, facts: [], why: 'By the lake.', link: 'https://www.makemytrip.com/hotels/lakend', site: 'MakeMyTrip' },
      { name: 'Jagat Niwas', room: 'Deluxe', per_night: 7000, total: 21000, taxes_included: true, facts: [], why: 'Old town.', link: 'https://www.makemytrip.com/hotels/jagat', site: 'MakeMyTrip' },
      { name: 'Amet Haveli', room: 'Suite', per_night: 12000, total: 36000, taxes_included: true, facts: [], why: 'On the water.', link: 'https://www.makemytrip.com/hotels/amet', site: 'MakeMyTrip' },
    ],
  }
  const listings = [{ url: 'https://x', lat: 24.6012, lon: 73.6801 }, { url: 'https://y', lat: 24.5781, lon: 73.6848 }, undefined]
  const { tiles, wanted } = fakeTiles()
  const g = await pages.saveGuide(owner, readGuide(sent), { listings, tiles })
  made.add(`pages/${g.id}.json`)
  const map = g.guide.map!
  assert.match(map.key, new RegExp(`^pages/${g.id}/map-[0-9a-f]{12}\\.jpg$`))
  made.add(map.key)
  assert.equal((await getObject(map.key))!.contentType, 'image/jpeg')
  // Location: nearest the palace first, so Jagat Niwas (about 200 m) is 1 and Lakend (about 2.7 km) is 2.
  assert.deepEqual(g.guide.options.map((o) => [o.n, o.name]), [[1, 'Jagat Niwas'], [2, 'Lakend'], [3, 'Amet Haveli']])
  assert.deepEqual(map.pins.map((p) => p.n), [1, 2], 'a pin for each stay with a place, numbered like its card')
  assert.ok(map.anchor, 'the palace is on it')
  assert.equal(g.guide.options[2]!.lat, undefined, 'found 40 km off by name: not this stay, so not on the map')
  assert.ok(metresBetween({ lat: g.guide.anchor!.lat!, lon: g.guide.anchor!.lon! }, { lat: 24.5764, lon: 73.6835 }) < 10)
  const row = (await pages.byId(g.id))!
  const html = render(row, JSON.stringify(g.guide), {})
  assert.ok(html.indexOf('class="map big"') < html.indexOf('class="stays"'), 'location: the large map first')
  // Lakend, sent first as the pick, is now 2: its pin is the pick's.
  assert.equal(g.guide.pick, 2)
  // The pins go in from the last back, so the first card's number is drawn on top.
  assert.match(html, /<a class="pin pick" href="#o2" style="left:[\d.]+%;top:[\d.]+%">2<\/a><a class="pin" href="#o1" style="left:[\d.]+%;top:[\d.]+%">1<\/a>/)
  assert.match(html, /<span class="pin spot"[^>]*>★<\/span><a class="pin/, 'the star beneath the pins')
  assert.match(html, /<a href="https:\/\/www\.openstreetmap\.org\/copyright"[^>]*>© OpenStreetMap<\/a>/)
  assert.match(html, /id="o3">(?:(?!<\/article>)[\s\S])*Not on the map/)
  assert.doesNotMatch(html.slice(html.indexOf('id="o1"'), html.indexOf('id="o3"')), /Not on the map/)
  const tilesAsked = wanted.length
  // Cost puts the map after the cards. The same points keep the map already made: no tile is asked again.
  const cost = await pages.saveGuide(owner, readGuide({ ...sent, priority: 'cost' }), { id: g.id, listings, tiles })
  assert.ok(render(row, JSON.stringify(cost.guide), {}).indexOf('class="map"') > render(row, JSON.stringify(cost.guide), {}).indexOf('class="stays"'))
  assert.equal(cost.guide.map!.key, map.key)
  assert.equal(wanted.length, tilesAsked)
  assert.deepEqual(cost.guide.map!.pins.map((p) => p.n).sort(), cost.guide.options.filter((o) => o.lat !== undefined).map((o) => o.n).sort())
  // No tile to be had: the guide goes out without a map.
  const none = await pages.saveGuide(owner, readGuide({ ...sent, options: sent.options.slice().reverse(), pick: 3 }), { listings: [undefined, listings[1], listings[0]], tiles: async () => { throw new TileRefused('limit') } })
  made.add(`pages/${none.id}.json`)
  assert.equal(none.guide.map, undefined)
  assert.doesNotMatch(render((await pages.byId(none.id))!, JSON.stringify(none.guide), {}), /class="map|Not on the map/)
  // What Photon was asked names the place, never the person.
  for (const a of asked) assert.ok(!a.url.href.includes(u.id) && !a.url.href.includes(u.phone.slice(1)), a.url.href)
  for (const k of await listKeys(`pages/${g.id}/`)) made.add(k)
})
