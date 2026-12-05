// A hotel guide's map: the zoom that holds every pin, the tiles stitched into one still picture, the tiles kept
// and counted against their owner's day, and the map on the guide, placed when the page is drawn and made the
// first time it is opened. The tiles are fakes, coloured by square, and a real square's key is only ever used at
// random points nobody looks at, deleted after; Photon is stood in for.
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { answer, asked, base, hasDb, limited, PNG as ONE_PIXEL, png, q, resetStandIn, restoreFetch, spent, standIn, start, stop, unexpected, wipe, withR2 } from './helpers/chat.ts'
import { users } from '../src/db/repo.ts'
import { ceilings } from '../src/safety/limits.ts'
import { deleteObject, getObject, listKeys } from '../src/storage/r2.ts'
import { keptTile, metresBetween, TILE_SHARDS, TILES_PER_DAY, TileRefused } from '../src/place/osm.ts'
import { drawMap, frame, MAP_HEIGHT, MAP_WIDTH, placed, type TileSource } from '../src/pages/staticmap.ts'
import { mapLink, pages, render } from '../src/pages/pages.ts'
import { mapOf, readGuide } from '../src/pages/guide.ts'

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
const tagContent = (html: string, name: string) => new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(html)?.[1] ?? ''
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
  const img = jpeg.decode(m, { useTArray: true })
  assert.deepEqual([img.width, img.height], [MAP_WIDTH, MAP_HEIGHT])
  const z = frame(UDAIPUR)!.z
  // The pins are placed from the points alone, before any picture is made.
  const pins = placed(UDAIPUR)!
  for (const [k, p] of UDAIPUR.entries()) {
    const at = pins[k]!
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
  // The day's total across everyone is kept in several rows, so no one row is written by every map.
  const all = async () => Number((await q<{ n: number }>(`SELECT coalesce(sum(count), 0) AS n FROM limits WHERE key LIKE 'tiles:all:%'`))[0]!.n)
  const before = await all()
  assert.deepEqual(await limited(() => keptTile(u.id, t.z, t.x, t.y)), Buffer.from(ONE_PIXEL))
  assert.equal(asked.length, 1)
  assert.equal(await count(`tiles:${u.id}`), 1)
  assert.equal(await all(), before + 1)
  assert.equal(await count('tiles:all'), 0, 'no single row for everyone')
  assert.ok(Number.isInteger(TILES_PER_DAY / TILE_SHARDS) && TILES_PER_DAY === 20_000, 'the shares add up to OpenStreetMap\'s 20,000 exactly')
  assert.deepEqual((await getObject(`tiles/${t.z}/${t.x}/${t.y}.png`))!.data, ONE_PIXEL, 'kept for everyone')
  await limited(() => keptTile(u.id, t.z, t.x, t.y))
  assert.equal(asked.length, 1, 'kept: not asked again, not counted again')
  assert.equal(await count(`tiles:${u.id}`), 1)
  await spent(`tiles:${u.id}`, ceilings.tilesPerPersonPerDay())
  const next = square()
  await assert.rejects(limited(() => keptTile(u.id, next.z, next.x, next.y)), (e: unknown) => e instanceof TileRefused && e.why === 'limit')
  assert.equal(asked.length, 1, 'past the person’s day, nothing more is fetched')
})

/** Listings as a task would send them, with Photon placing the palace in town and the third stay 40 km off. */
const sent = {
  title: 'Udaipur stays for 12 to 15 Dec', place: 'Udaipur', check_in: '2026-12-12', check_out: '2026-12-15', guests: '2 adults', priority: 'location', intro: 'Close to the City Palace.', anchor: 'City Palace', currency: 'INR', pick: 1,
  options: [
    { name: 'Lakend', room: 'Family room', per_night: 9800, total: 29400, taxes_included: true, facts: [], why: 'By the lake.', link: 'https://www.makemytrip.com/hotels/lakend', site: 'MakeMyTrip' },
    { name: 'Jagat Niwas', room: 'Deluxe', per_night: 7000, total: 21000, taxes_included: true, facts: [], why: 'Old town.', link: 'https://www.makemytrip.com/hotels/jagat', site: 'MakeMyTrip' },
    { name: 'Amet Haveli', room: 'Suite', per_night: 12000, total: 36000, taxes_included: true, facts: [], why: 'On the water.', link: 'https://www.makemytrip.com/hotels/amet', site: 'MakeMyTrip' },
  ],
}
const photon = () => answer((url) => {
  const words = url.searchParams.get('q') ?? ''
  const at = words.startsWith('City Palace') ? [73.6835, 24.5764] : words.startsWith('Amet Haveli') ? [73.32, 24.42] : [73.7125, 24.5854]
  return Response.json({ features: [{ geometry: { coordinates: at } }] })
})

test('a guide’s map: pins numbered like the cards and placed when the page is drawn, the public place starred, credited to OpenStreetMap, and a stay found by name far off left off', withR2, async () => {
  const u = await users.create('+919800000062', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'm62@mail.impulse.you' })
  const owner = (await users.byId(u.id))!
  photon()
  const listings = [{ url: 'https://x', lat: 24.6012, lon: 73.6801 }, { url: 'https://y', lat: 24.5781, lon: 73.6848 }, undefined]
  const g = await pages.saveGuide(owner, readGuide(sent), { listings })
  made.add(`pages/${g.id}.json`)
  assert.deepEqual(await listKeys(`pages/${g.id}/`), [], 'making the guide fetches no tile and makes no map: nobody is looking yet')
  // Location: nearest the palace first, so Jagat Niwas (about 200 m) is 1 and Lakend (about 2.7 km) is 2.
  assert.deepEqual(g.guide.options.map((o) => [o.n, o.name]), [[1, 'Jagat Niwas'], [2, 'Lakend'], [3, 'Amet Haveli']])
  assert.equal(g.guide.options[2]!.lat, undefined, 'found 40 km off by name: not this stay, so not on the map')
  assert.ok(metresBetween({ lat: g.guide.anchor!.lat!, lon: g.guide.anchor!.lon! }, { lat: 24.5764, lon: 73.6835 }) < 10)
  const m = mapOf(g.guide)!
  assert.deepEqual(m.pins.map((p) => p.n), [1, 2], 'a pin for each stay with a place, numbered like its card')
  assert.ok(m.anchor, 'the palace is on it')
  const row = (await pages.byId(g.id))!
  const html = render(row, JSON.stringify(g.guide), {})
  assert.ok(html.indexOf('class="map big"') < html.indexOf('class="stays"'), 'location: the large map first')
  const src = /<figure class="map big"><div class="frame"><img src="([^"]+)"/.exec(html)![1]!.replace(/&amp;/g, '&')
  assert.equal(src, mapLink(g.id, g.guide))
  assert.match(src, new RegExp(`/p/${g.id}/map\\?v=[0-9a-f]{12}&s=`), 'the app’s own address, signed')
  // Lakend, sent first as the pick, is now 2: its pin is the pick's, and the first card's number is drawn on top.
  assert.equal(g.guide.pick, 2)
  assert.match(html, /<span class="pin spot"[^>]*>★<\/span><a class="pin pick" href="#o2" style="left:[\d.]+%;top:[\d.]+%">2<\/a><a class="pin" href="#o1" style="left:[\d.]+%;top:[\d.]+%">1<\/a>/)
  assert.match(html, /<a href="https:\/\/www\.openstreetmap\.org\/copyright"[^>]*>© OpenStreetMap<\/a>/)
  assert.match(html, /id="o3">(?:(?!<\/article>)[\s\S])*Not on the map/)
  assert.doesNotMatch(html.slice(html.indexOf('id="o1"'), html.indexOf('id="o3"')), /Not on the map/)
  assert.doesNotMatch(tagContent(html, 'og:image'), /\/map/, 'a chat app drawing the link’s card never makes the map')
  // Made the first time it is asked for, then kept: no tile is asked again.
  const { tiles, wanted } = fakeTiles()
  const first = (await pages.guideMap(row, g.guide, tiles))!
  const key = (await listKeys(`pages/${g.id}/`))[0]!
  made.add(key)
  assert.match(key, new RegExp(`^pages/${g.id}/map-[0-9a-f]{12}\\.jpg$`))
  assert.ok(wanted.length > 0)
  const asked1 = wanted.length
  assert.deepEqual(Buffer.from((await pages.guideMap(row, g.guide, tiles))!), Buffer.from(first))
  assert.equal(wanted.length, asked1)
  // Cost puts the map after the cards. The same points keep the map already made.
  const cost = await pages.saveGuide(owner, readGuide({ ...sent, priority: 'cost' }), { id: g.id, listings })
  const costHtml = render(row, JSON.stringify(cost.guide), {})
  assert.ok(costHtml.indexOf('class="map"') > costHtml.indexOf('class="stays"'))
  assert.deepEqual(await listKeys(`pages/${g.id}/`), [key], 'the same points: the map made already is the new guide’s map')
  // Stays that move get a new address, so no browser shows the old picture, and the old one goes.
  const moved = await pages.saveGuide(owner, readGuide(sent), { id: g.id, listings: [{ url: 'x', lat: 24.59, lon: 73.69 }, listings[1], undefined] })
  assert.notEqual(mapLink(g.id, moved.guide), mapLink(g.id, cost.guide))
  assert.deepEqual(await listKeys(`pages/${g.id}/`), [])
  // No tile to be had: no picture, and the page asks again next time.
  assert.equal(await pages.guideMap((await pages.byId(g.id))!, moved.guide, async () => { throw new TileRefused('limit') }), undefined)
  // A guide with no stay placed, by its page or by its name, has no map at all.
  answer(() => Response.json({ features: [] }))
  const none = await pages.saveGuide(owner, readGuide({ ...sent, anchor: undefined }), {})
  made.add(`pages/${none.id}.json`)
  assert.doesNotMatch(render((await pages.byId(none.id))!, JSON.stringify(none.guide), {}), /class="map|Not on the map/)
  // What Photon was asked names the place, never the person.
  for (const a of asked) assert.ok(!a.url.href.includes(u.id) && !a.url.href.includes(u.phone.slice(1)), a.url.href)
})

test('the map is made on the page’s first open, through its owner’s day of tiles, and kept for the next', withR2, async () => {
  const u = await users.create('+919800000063', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'm63@mail.impulse.you' })
  // Points out at sea, far south, where no real map has a reason to have kept a tile: the squares fetched here
  // are deleted after.
  const at = { lat: -55 - Math.random() * 5, lon: -170 + Math.random() * 60 }
  const listings = [{ url: 'x', lat: at.lat, lon: at.lon }, { url: 'y', lat: at.lat + 0.004, lon: at.lon + 0.006 }, { url: 'z', lat: at.lat - 0.003, lon: at.lon + 0.002 }]
  const g = await pages.saveGuide((await users.byId(u.id))!, readGuide({ ...sent, anchor: undefined, priority: 'balanced' }), { listings })
  made.add(`pages/${g.id}.json`)
  const link = new URL(mapLink(g.id, g.guide))
  const open = (s: string) => fetch(`${base}${link.pathname}?v=${link.searchParams.get('v')}&s=${s}`)
  assert.equal((await open('wrong')).status, 403, 'only a page that may be opened carries the signed address')
  assert.equal(asked.length, 0)
  answer((url) => {
    const [, x, y] = /\/(\d+)\/(\d+)\.png$/.exec(url.pathname)!.slice(0).map(Number) as number[]
    made.add(`tiles${url.pathname}`)
    return png(tileOf(x!, y!))
  })
  const count = async (key: string) => (await q<{ count: number }>(`SELECT count FROM limits WHERE key = $1`, [key]))[0]?.count ?? 0
  const r = await limited(() => open(link.searchParams.get('s')!))
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'image/jpeg')
  const img = jpeg.decode(new Uint8Array(await r.arrayBuffer()), { useTArray: true })
  assert.deepEqual([img.width, img.height], [MAP_WIDTH, MAP_HEIGHT])
  const fetched = asked.length
  assert.ok(fetched >= 1 && fetched <= 12, `${fetched} tiles`)
  assert.equal(await count(`tiles:${u.id}`), fetched, 'counted against the guide owner’s day')
  for (const k of await listKeys(`pages/${g.id}/`)) made.add(k)
  assert.equal((await open(link.searchParams.get('s')!)).status, 200)
  assert.equal(asked.length, fetched, 'kept: the second open asks for nothing')
})
