// Chat's server routes that reach outside Impulse or make a file (src/web/chat.ts): a calendar event for a date in
// a message, map tiles, places around a point, and the name of a picked point. The map services are stood in for
// (tests/helpers/chat.ts); storage is the real one, under keys made up for each run and deleted after each test.
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { answer, api, asked, base, hasDb, limited, opts, person, png, PNG, q, resetStandIn, restoreFetch, spent, standIn, start, stop, unexpected, wipe, withR2 } from './helpers/chat.ts'
import { deleteObject, getObject, putObject } from '../src/storage/r2.ts'
import { ceilings } from '../src/safety/limits.ts'
import { TILE_SHARDS, TILES_PER_DAY } from '../src/place/osm.ts'

const DAY = 86_400_000
/** Storage keys a test made or caused, deleted after it so a later run never finds them kept. */
const made = new Set<string>()
const keep = (key: string) => (made.add(key), key)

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
  const stray = unexpected.splice(0)
  assert.deepEqual(stray, [], 'a request reached a map service no test had stood in for')
})
after(async () => {
  restoreFetch()
  await stop()
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** A point nobody else's run will have asked about: random, to three places. */
const somewhere = () => ({ lat: Number((-60 + Math.random() * 120).toFixed(3)), lon: Number((-170 + Math.random() * 340).toFixed(3)) })
/** A square of the map at the closest zoom that no real map has a reason to have kept. */
const square = () => ({ z: 18, x: Math.floor(Math.random() * 2 ** 18), y: Math.floor(Math.random() * 2 ** 18) })
const tileKey = (t: { z: number; x: number; y: number }) => keep(`tiles/${t.z}/${t.x}/${t.y}.png`)
async function tile(t: { z: number; x: number; y: number }, cookie?: string) {
  const r = await fetch(`${base}/api/chat/tile/${t.z}/${t.x}/${t.y}`, { headers: cookie ? { cookie } : {} })
  return { status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), bytes: new Uint8Array(await r.arrayBuffer()) }
}
const fetchedAt = async (key: string) => Number((await getObject(key))?.meta.fetched ?? 0)
/** Nothing that names the person is in what was sent to a map service. */
function anonymous(who: { u: { id: string; phone: string }; token: string }) {
  for (const a of asked) {
    const sent = a.url.href + JSON.stringify([...a.headers])
    for (const secret of [who.u.id, who.u.phone, encodeURIComponent(who.u.phone), who.token]) assert.ok(!sent.includes(secret), `${a.url.href} carries ${secret}`)
    assert.equal(a.headers.get('cookie'), null)
  }
}
const OUR_NAME = 'Impulse/1.0 (https://impulse.you; ops@impulse.you)'

// ---- A date in a message, as a calendar event ---------------------------------------------------------------

async function ics(query: string, cookie?: string) {
  const r = await fetch(`${base}/api/chat/event.ics?${query}`, { headers: cookie ? { cookie } : {} })
  const bytes = Buffer.from(await r.arrayBuffer())
  return { status: r.status, headers: r.headers, bytes, text: bytes.toString('utf8') }
}
/** The calendar's lines with folding undone (RFC 5545 3.1: a line break followed by one space is no break). */
const lines = (text: string) => text.replace(/\r\n /g, '').split('\r\n')
const field = (text: string, name: string) => lines(text).find((l) => l.startsWith(name))

test('a calendar event is for signed-in people only', opts, async () => {
  const r = await ics('t=Dinner&s=2026-12-24T18:30:00Z')
  assert.equal(r.status, 401)
  assert.ok(!r.text.includes('Dinner'))
})

test('a whole-day event runs from its day to the next, across a month, a year and a leap day', opts, async () => {
  const { cookie } = await person()
  const r = await ics('t=Party&d=20261231', cookie)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'text/calendar; charset=utf-8')
  assert.equal(r.headers.get('content-disposition'), 'inline; filename="event.ics"')
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.ok(r.text.endsWith('\r\n') && !/[^\r]\n/.test(r.text), 'every line ends in CRLF')
  const all = lines(r.text)
  assert.deepEqual(all.slice(0, 4), ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Impulse//Chat//EN', 'BEGIN:VEVENT'])
  assert.deepEqual(all.slice(-3), ['END:VEVENT', 'END:VCALENDAR', ''])
  assert.match(field(r.text, 'UID:')!, /^UID:\d+-[a-z0-9]+@impulse\.you$/)
  assert.match(field(r.text, 'DTSTAMP:')!, /^DTSTAMP:\d{8}T\d{6}Z$/)
  assert.equal(field(r.text, 'DTSTART'), 'DTSTART;VALUE=DATE:20261231')
  assert.equal(field(r.text, 'DTEND'), 'DTEND;VALUE=DATE:20270101')
  assert.equal(field(r.text, 'SUMMARY:'), 'SUMMARY:Party')
  const leap = await ics('t=Leap&d=20280229', cookie)
  assert.equal(field(leap.text, 'DTEND'), 'DTEND;VALUE=DATE:20280301')
  const month = await ics('t=Rent&d=20260430', cookie)
  assert.equal(field(month.text, 'DTEND'), 'DTEND;VALUE=DATE:20260501')
  // A day given with a time is a whole-day event: the day wins.
  const both = await ics('t=Trip&d=20260715&s=2026-07-15T09:00:00Z', cookie)
  assert.equal(field(both.text, 'DTSTART'), 'DTSTART;VALUE=DATE:20260715')
})

test('a timed event starts when it says, ends when it says or an hour later, and is written in UTC', opts, async () => {
  const { cookie } = await person()
  const two = await ics(`t=Dinner&s=${encodeURIComponent('2026-12-24T18:30:00.000Z')}&e=${encodeURIComponent('2026-12-24T20:00:00Z')}`, cookie)
  assert.equal(field(two.text, 'DTSTART'), 'DTSTART:20261224T183000Z')
  assert.equal(field(two.text, 'DTEND'), 'DTEND:20261224T200000Z')
  const hour = await ics(`t=Call&s=${encodeURIComponent('2026-12-24T23:30:00+05:30')}`, cookie)
  assert.equal(field(hour.text, 'DTSTART'), 'DTSTART:20261224T180000Z', 'an offset is turned into UTC')
  assert.equal(field(hour.text, 'DTEND'), 'DTEND:20261224T190000Z', 'no end: an hour long')
  for (const e of ['2026-12-24T17:00:00Z', '2026-12-24T18:00:00Z', 'soon']) {
    const r = await ics(`t=Call&s=${encodeURIComponent('2026-12-24T18:00:00Z')}&e=${encodeURIComponent(e)}`, cookie)
    assert.equal(field(r.text, 'DTEND'), 'DTEND:20261224T190000Z', `an end of ${e} is not before the start: an hour long`)
  }
})

test('a day that is not a real one, or a time that cannot be read, is refused', opts, async () => {
  const { cookie } = await person()
  for (const bad of ['d=20261399', 'd=20270229', 'd=20261131', 'd=2026-12-25', 'd=1234567', 'd=202612250', 'd=2026122x', 's=tomorrow', 's=', '', 't=Lunch', 'd=20260230&s=2026-02-28T12:00:00Z']) {
    const r = await ics(bad, cookie)
    assert.equal(r.status, 400, bad)
    assert.deepEqual(JSON.parse(r.text), { error: 'Bad request.' }, bad)
  }
})

test("an event's title has its commas, semicolons, backslashes and line breaks escaped, and a default", opts, async () => {
  const { cookie } = await person()
  const title = 'Dinner, drinks; then home\\later\nsecond\r\nthird\rfourth'
  const r = await ics(`t=${encodeURIComponent(title)}&d=20261224`, cookie)
  assert.equal(field(r.text, 'SUMMARY:'), 'SUMMARY:Dinner\\, drinks\\; then home\\\\later\\nsecond\\nthird\\nfourth')
  assert.ok(!lines(r.text).some((l) => l.startsWith('second') || l.startsWith('third') || l.startsWith('fourth')), 'a line break in the title never starts a line of the file')
  for (const empty of ['', 't=', `t=${encodeURIComponent('   ')}`]) assert.equal(field((await ics(`${empty}&d=20261224`, cookie)).text, 'SUMMARY:'), 'SUMMARY:Event', `title ${empty || 'missing'}`)
  const long = 'x'.repeat(200)
  assert.equal(field((await ics(`t=${long}&d=20261224`, cookie)).text, 'SUMMARY:'), `SUMMARY:${'x'.repeat(120)}`, 'cut to 120')
})

/** Each physical line of the file: at most 75 bytes, a continuation begins with a space, and no character is split. */
function wellFolded(bytes: Buffer) {
  const raw = bytes.toString('latin1').split('\r\n').map((l) => Buffer.from(l, 'latin1'))
  for (const [n, l] of raw.entries()) {
    assert.ok(l.length <= 75, `line ${n} is ${l.length} bytes`)
    assert.doesNotThrow(() => new TextDecoder('utf-8', { fatal: true }).decode(l), `line ${n} splits a character`)
  }
  return raw
}

test('a long title is folded at 75 bytes, a continuation starting with a space, and never inside a character', opts, async () => {
  const { cookie } = await person()
  // Two-, three- and four-byte characters, 75 of them (under the 120 cut), 234 bytes on its line.
  const title = 'Café ' + '日本語の会議'.repeat(10) + '🎉'.repeat(10)
  const r = await ics(`t=${encodeURIComponent(title)}&d=20261224`, cookie)
  const raw = wellFolded(r.bytes)
  const at = raw.findIndex((l) => l.toString('utf8').startsWith('SUMMARY:'))
  const folded = [raw[at]!]
  for (let i = at + 1; raw[i]?.[0] === 0x20; i++) folded.push(raw[i]!)
  assert.ok(folded.length >= 4, `folded onto ${folded.length} lines`)
  assert.ok(folded.slice(0, -1).every((l) => l.length > 75 - 4), 'each full line is filled to within a character of 75 bytes')
  assert.ok(!r.text.includes('�'))
  assert.equal(field(r.text, 'SUMMARY:'), `SUMMARY:${title}`, 'unfolded, it is the title as sent')
  // Plain letters fill the first line to exactly 75 bytes; the next carries a space and the rest.
  const plain = await ics(`t=${'y'.repeat(120)}&d=20261224`, cookie)
  const p = wellFolded(plain.bytes)
  const s = p.findIndex((l) => l.toString('utf8').startsWith('SUMMARY:'))
  assert.equal(p[s]!.length, 75)
  assert.equal(p[s + 1]!.toString('utf8'), ` ${'y'.repeat(128 - 75)}`)
})

test('a title cut at its 120-character limit never leaves half a character', opts, async () => {
  const { cookie } = await person()
  const r = await ics(`t=${encodeURIComponent('a'.repeat(119) + '🎉 party')}&d=20261224`, cookie)
  wellFolded(r.bytes)
  assert.ok(!r.text.includes('�'), 'no replacement mark where the emoji was cut')
})

// ---- Map tiles --------------------------------------------------------------------------------------------

test('a map tile is for signed-in people, and only for a square that exists at a zoom the chat draws', opts, async () => {
  assert.equal((await tile({ z: 15, x: 1, y: 1 })).status, 401)
  const { cookie } = await person()
  for (const t of [{ z: 2, x: 0, y: 0 }, { z: 19, x: 0, y: 0 }, { z: 3, x: 8, y: 0 }, { z: 3, x: 0, y: 8 }, { z: 15, x: 12345678, y: 1 }]) assert.equal((await tile(t, cookie)).status, 400, JSON.stringify(t))
  for (const path of ['3/a/0', '3/0/-1', '3/0/1.5']) assert.ok([400, 404].includes((await fetch(`${base}/api/chat/tile/${path}`, { headers: { cookie } })).status), path)
  assert.equal(asked.length, 0, 'nothing was asked of the map')
})

test("a new square is fetched from OpenStreetMap once, naming us, kept, and served from what is kept while it is fresh", withR2, async () => {
  const who = await person()
  const t = square()
  const key = tileKey(t)
  answer(() => png(PNG, { etag: '"v1"' }))
  const first = await tile(t, who.cookie)
  assert.equal(first.status, 200)
  assert.equal(first.type, 'image/png')
  assert.equal(first.cache, 'private, max-age=604800')
  assert.deepEqual(first.bytes, PNG)
  assert.equal(asked.length, 1)
  assert.equal(asked[0]!.url.href, `https://tile.openstreetmap.org/${t.z}/${t.x}/${t.y}.png`)
  assert.equal(asked[0]!.headers.get('user-agent'), OUR_NAME)
  assert.equal(asked[0]!.headers.get('referer'), 'https://app.impulse.you/')
  assert.equal(asked[0]!.headers.get('if-none-match'), null, 'nothing kept: nothing to compare with')
  anonymous(who)
  const kept = await getObject(key)
  assert.deepEqual(kept!.data, PNG)
  assert.equal(kept!.meta.etag, '"v1"')
  assert.ok(Date.now() - Number(kept!.meta.fetched) < 60_000)
  const again = await tile(t, who.cookie)
  assert.deepEqual(again.bytes, PNG)
  assert.equal(asked.length, 1, 'fresh: served from what is kept')
})

test('a kept square older than a week is checked with its etag: a 304 keeps it and starts its week again', withR2, async () => {
  const { cookie } = await person()
  const t = square()
  const key = tileKey(t)
  const old = new Uint8Array([...PNG, 1, 2, 3])
  await putObject(key, old, 'image/png', { fetched: String(Date.now() - 8 * DAY), etag: '"old"' })
  answer(() => new Response(null, { status: 304 }))
  const r = await tile(t, cookie)
  assert.equal(r.status, 200)
  assert.deepEqual(r.bytes, old)
  assert.equal(asked.length, 1)
  assert.equal(asked[0]!.headers.get('if-none-match'), '"old"')
  const kept = await getObject(key)
  assert.ok(Date.now() - Number(kept!.meta.fetched) < 60_000, 'its week starts again')
  assert.equal(kept!.meta.etag, '"old"')
  assert.deepEqual(kept!.data, old)
  await tile(t, cookie)
  assert.equal(asked.length, 1, 'fresh again: not asked')
})

test('a kept square older than a week is replaced when the map has a new one', withR2, async () => {
  const { cookie } = await person()
  const t = square()
  const key = tileKey(t)
  await putObject(key, new Uint8Array([...PNG, 9]), 'image/png', { fetched: String(Date.now() - 8 * DAY) })
  const fresh = new Uint8Array([...PNG, 7, 7])
  answer(() => png(fresh, { etag: '"v2"' }))
  const r = await tile(t, cookie)
  assert.deepEqual(r.bytes, fresh)
  assert.equal(asked[0]!.headers.get('if-none-match'), null, 'kept without an etag: nothing to compare with')
  const kept = await getObject(key)
  assert.deepEqual(kept!.data, fresh)
  assert.equal(kept!.meta.etag, '"v2"')
})

test('a kept square with no note of when it was fetched counts as old; a 304 then starts its week', withR2, async () => {
  const { cookie } = await person()
  const t = square()
  const key = tileKey(t)
  const old = new Uint8Array([...PNG, 8])
  await putObject(key, old, 'image/png')
  answer(() => new Response(null, { status: 304 }))
  const r = await tile(t, cookie)
  assert.deepEqual(r.bytes, old)
  assert.equal(asked.length, 1, 'asked: its age is not known')
  assert.equal(asked[0]!.headers.get('if-none-match'), null)
  const kept = await getObject(key)
  assert.ok(Date.now() - Number(kept!.meta.fetched) < 60_000)
  assert.equal(kept!.meta.etag, undefined, 'no etag is made up')
})

test('when the map fails or answers with something else, a kept square is served as it is', withR2, async () => {
  const { cookie } = await person()
  const t = square()
  const key = tileKey(t)
  const old = new Uint8Array([...PNG, 4])
  const then = Date.now() - 8 * DAY
  await putObject(key, old, 'image/png', { fetched: String(then), etag: '"old"' })
  const answers: Array<[string, () => Response]> = [
    ['unreachable', () => { throw new TypeError('fetch failed') }],
    ['a server error', () => new Response('down', { status: 503 })],
    ['a page instead of a picture', () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } })],
    ['no type at all', () => new Response(PNG as BodyInit, { status: 200, headers: { 'content-type': '' } })],
  ]
  for (const [what, a] of answers) {
    answer(a)
    const r = await tile(t, cookie)
    assert.equal(r.status, 200, what)
    assert.deepEqual(r.bytes, old, what)
  }
  assert.equal(asked.length, answers.length, 'still old: asked each time')
  assert.equal(await fetchedAt(key), then, 'what is kept is left as it was')
})

test('when the map fails or answers with something else and nothing is kept, the tile is not available', withR2, async () => {
  const { cookie } = await person()
  const answers: Array<[string, () => Response]> = [
    ['unreachable', () => { throw new TypeError('fetch failed') }],
    ['a server error', () => new Response('down', { status: 500 })],
    ['a 304 to a question never asked', () => new Response(null, { status: 304 })],
    ['a page instead of a picture', () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })],
  ]
  for (const [what, a] of answers) {
    const t = square()
    const key = tileKey(t)
    answer(a)
    const r = await tile(t, cookie)
    assert.equal(r.status, 502, what)
    assert.deepEqual(JSON.parse(Buffer.from(r.bytes).toString()), { error: 'The map is not available right now.' }, what)
    assert.equal(await getObject(key), undefined, `${what}: nothing kept`)
  }
})

test('a tile larger than 512 KB is refused and not kept; one of exactly 512 KB is taken', withR2, async () => {
  const { cookie } = await person()
  const big = square()
  answer(() => png(new Uint8Array(512 * 1024 + 1)))
  assert.equal((await tile(big, cookie)).status, 502)
  assert.equal(await getObject(tileKey(big)), undefined)
  const edge = square()
  answer(() => png(new Uint8Array(512 * 1024)))
  const r = await tile(edge, cookie)
  assert.equal(r.status, 200)
  assert.equal(r.bytes.length, 512 * 1024)
  assert.equal((await getObject(tileKey(edge)))?.data.length, 512 * 1024)
})

test('a tile too large to take leaves a kept copy served as it is', withR2, async () => {
  const { cookie } = await person()
  const t = square()
  const old = new Uint8Array([...PNG, 7])
  await putObject(tileKey(t), old, 'image/png', { fetched: String(Date.now() - 8 * DAY) })
  answer(() => png(new Uint8Array(512 * 1024 + 1)))
  const r = await tile(t, cookie)
  assert.equal(r.status, 200)
  assert.deepEqual(r.bytes, old)
  assert.deepEqual(new Uint8Array((await getObject(tileKey(t)))!.data), old, 'the kept copy is not replaced')
})

test("past a person's or everyone's daily allowance, a kept square is still served and a new one is refused", withR2, async () => {
  const { u, cookie } = await person()
  const kept = square()
  const old = new Uint8Array([...PNG, 5])
  await putObject(tileKey(kept), old, 'image/png', { fetched: String(Date.now() - 8 * DAY) })
  const fresh = square()
  await putObject(tileKey(fresh), PNG, 'image/png', { fetched: String(Date.now()) })
  answer(() => png())
  await spent(`tiles:${u.id}`, 2000)
  const served = await limited(() => tile(kept, cookie))
  assert.equal(served.status, 200)
  assert.deepEqual(served.bytes, old, 'an old square is served as it is rather than asked for')
  const count = async () => (await q<{ count: number }>(`SELECT count FROM limits WHERE key = $1`, [`tiles:${u.id}`]))[0]!.count
  const counted = await count()
  assert.equal((await limited(() => tile(fresh, cookie))).status, 200)
  assert.equal(await count(), counted, 'a fresh square is served without being counted')
  const refused = await limited(() => tile(square(), cookie))
  assert.equal(refused.status, 429)
  assert.deepEqual(JSON.parse(Buffer.from(refused.bytes).toString()), { error: 'Too many maps today.' })
  // The person has room, but everyone together has had the day's share.
  await spent(`tiles:${u.id}`, 0)
  // The day's total is kept in TILE_SHARDS rows, so no one row is written by every map; all of them are used up here.
  for (let i = 0; i < TILE_SHARDS; i++) await spent(`tiles:all:${i}`, TILES_PER_DAY / TILE_SHARDS)
  assert.equal((await limited(() => tile(square(), cookie))).status, 429)
  assert.deepEqual((await limited(() => tile(kept, cookie))).bytes, old)
  assert.equal(asked.length, 0, 'nothing was asked of the map')
  // Under both ceilings: asked.
  for (let i = 0; i < TILE_SHARDS; i++) await spent(`tiles:all:${i}`, 0)
  const ok = square()
  tileKey(ok)
  assert.equal((await limited(() => tile(ok, cookie))).status, 200)
  assert.equal(asked.length, 1)
})

// ---- Places around a point, and a search near it (Photon) -----------------------------------------------------

interface Feature { geometry?: { coordinates?: number[] }; properties?: Record<string, string> }
const f = (name: string | undefined, lat: number, lon: number, p: Record<string, string> = {}): Feature => ({ geometry: { coordinates: [lon, lat] }, properties: { ...(name !== undefined ? { name } : {}), ...p } })
const features = (list: Feature[]) => new Response(JSON.stringify({ features: list }), { status: 200, headers: { 'content-type': 'application/json' } })
const nearKey = (p: { lat: number; lon: number }) => keep(`places/near/${p.lat.toFixed(3)}_${p.lon.toFixed(3)}.json`)
const searchKey = (words: string, p: { lat: number; lon: number }) => keep(`places/q/${createHash('sha256').update(`${words.toLowerCase()}|${p.lat.toFixed(2)}|${p.lon.toFixed(2)}`).digest('hex').slice(0, 32)}.json`)
const places = (p: { lat: number; lon: number }, cookie: string, extra = '') => api(`/api/chat/places?lat=${p.lat}&lon=${p.lon}${extra}`, cookie)
const listed = (places: Array<{ label: string }>) => places.map((x) => x.label)

test('places around a point are asked of Photon by our server, kept a week, and measured from where the person is', withR2, async () => {
  const who = await person()
  const at = somewhere()
  const key = nearKey(at)
  answer((url) => {
    const la = Number(url.searchParams.get('lat')), lo = Number(url.searchParams.get('lon'))
    return features([
      f('Lake Park', la + 0.0003, lo, { osm_key: 'leisure', osm_value: 'park', district: 'Ulsoor', county: 'Bengaluru Urban', state: 'Karnataka' }),
      f('Corner Shop', la + 0.0001, lo, { osm_key: 'shop', housenumber: '5', street: 'Main St', locality: 'Indiranagar', city: 'Bengaluru' }),
      f('Bengaluru', la + 0.0002, lo, { city: 'Bengaluru', state: 'Karnataka' }),
      f('Ring Road', la, lo, { osm_key: 'highway', osm_value: 'primary' }),
      { geometry: {}, properties: { name: 'Nowhere' } },
      f('   ', la, lo, { osm_key: 'amenity' }),
      f('corner shop', la + 0.0004, lo),
      { geometry: { coordinates: [lo, la] } },
    ])
  })
  const r = await places(at, who.cookie)
  assert.equal(r.status, 200)
  assert.deepEqual(listed(r.data.places), ['Corner Shop', 'Bengaluru', 'Lake Park'], 'named places only, no road on its own, no repeat, nearest first')
  const [shop, city, park] = r.data.places
  assert.deepEqual([shop.address, shop.kind], ['5 Main St, Indiranagar, Bengaluru', 'shop'], 'kind from the key when there is no value')
  assert.deepEqual([city.address, city.kind], ['Karnataka', ''], 'its own name is not repeated in its address')
  assert.deepEqual([park.address, park.kind], ['Ulsoor, Bengaluru Urban, Karnataka', 'park'], 'district and county stand in for locality and city')
  assert.ok(Math.abs(shop.metres - 11) <= 1, `about 11 m north: ${shop.metres}`)
  assert.equal(asked.length, 1)
  const u = asked[0]!.url
  assert.equal(u.origin + u.pathname, 'https://photon.komoot.io/reverse')
  assert.deepEqual(Object.fromEntries(u.searchParams), { lat: at.lat.toFixed(4), lon: at.lon.toFixed(4), radius: '0.3', limit: '20', lang: 'en' })
  assert.equal(asked[0]!.headers.get('user-agent'), OUR_NAME)
  anonymous(who)
  const stored = JSON.parse(Buffer.from((await getObject(key))!.data).toString())
  assert.deepEqual(listed(stored), ['Corner Shop', 'Bengaluru', 'Lake Park'])
  assert.ok(stored.every((p: object) => !('metres' in p)), 'kept without distances: they are worked out for whoever asks')
  // A step away, within the same kept square: not asked again, and measured from the new point.
  const step = { lat: Number((at.lat + 0.0002).toFixed(4)), lon: at.lon }
  assert.equal(step.lat.toFixed(3), at.lat.toFixed(3))
  const again = await places(step, who.cookie)
  assert.equal(asked.length, 1, 'kept: asked once')
  const from = Object.fromEntries(again.data.places.map((p: { label: string; metres: number }) => [p.label, p.metres]))
  assert.deepEqual(from, { 'Corner Shop': 11, Bengaluru: 0, 'Lake Park': 11 }, 'measured from where the person is now')
  assert.deepEqual(listed(again.data.places), ['Bengaluru', 'Corner Shop', 'Lake Park'], 'and nearest first from there')
})

test('a search near a point keeps what Photon found in its order, eight at most, and is kept a day', withR2, async () => {
  const { cookie } = await person()
  const at = somewhere()
  const words = `metro station ${Math.random().toString(36).slice(2, 8)}`
  const key = searchKey(words, at)
  answer(() => features(Array.from({ length: 10 }, (_, i) => f(`Metro ${i}`, at.lat + (10 - i) * 0.001, at.lon, { osm_key: 'railway', osm_value: 'station' }))))
  const r = await places(at, cookie, `&q=${encodeURIComponent(`  ${words.replace(' ', '   ')} `)}`)
  assert.deepEqual(listed(r.data.places), Array.from({ length: 8 }, (_, i) => `Metro ${i}`), "Photon's order, not nearest first, and eight")
  assert.ok(r.data.places.every((p: { metres: number }) => p.metres > 0))
  const u = asked[0]!.url
  assert.equal(u.origin + u.pathname, 'https://photon.komoot.io/api/')
  assert.deepEqual(Object.fromEntries(u.searchParams), { q: words, lat: at.lat.toFixed(4), lon: at.lon.toFixed(4), limit: '8', lang: 'en' }, 'spaces are tidied before asking')
  assert.ok(await getObject(key), 'kept under the words, whatever their case, near about a kilometre')
  // Within the same hundredth of a degree (about a kilometre), in capitals: the same search.
  await places({ lat: Number(at.lat.toFixed(2)) + 0.001, lon: at.lon }, cookie, `&q=${encodeURIComponent(words.toUpperCase())}`)
  assert.equal(asked.length, 1, 'the same words nearby: kept')
  // A search kept two days ago is asked again; places around a point kept two days ago are not.
  await putObject(key, JSON.stringify([{ lat: at.lat, lon: at.lon, label: 'Old Metro', address: '', kind: 'station' }]), 'application/json', { fetched: String(Date.now() - 2 * DAY) })
  const near = somewhere()
  await putObject(nearKey(near), JSON.stringify([{ lat: near.lat, lon: near.lon, label: 'Kept Cafe', address: '', kind: 'cafe' }]), 'application/json', { fetched: String(Date.now() - 2 * DAY) })
  assert.equal(listed((await places(at, cookie, `&q=${encodeURIComponent(words)}`)).data.places)[0], 'Metro 0', 'a day old: asked again')
  assert.equal(asked.length, 2)
  const kept = await places(near, cookie)
  assert.deepEqual(listed(kept.data.places), ['Kept Cafe'], 'two days old around a point: still kept')
  assert.equal(kept.data.places[0].metres, 0)
  assert.equal(asked.length, 2)
  // Under three letters is not a search yet, and is never asked.
  for (const short of ['', 'ab', '  a   ']) assert.deepEqual((await places(at, cookie, `&q=${encodeURIComponent(short)}`)).data.places, [], `q=${short}`)
  assert.equal(asked.length, 2)
})

test('places around a point kept more than a week ago are asked again and replaced', withR2, async () => {
  const { cookie } = await person()
  const at = somewhere()
  const key = nearKey(at)
  await putObject(key, JSON.stringify([{ lat: at.lat, lon: at.lon, label: 'Closed Cafe', address: '', kind: 'cafe' }]), 'application/json', { fetched: String(Date.now() - 8 * DAY) })
  answer(() => features([f('New Cafe', at.lat, at.lon, { osm_key: 'amenity', osm_value: 'cafe' })]))
  assert.deepEqual(listed((await places(at, cookie)).data.places), ['New Cafe'])
  assert.deepEqual(listed(JSON.parse(Buffer.from((await getObject(key))!.data).toString())), ['New Cafe'])
  // Kept with no note of when: counted as old.
  const unknown = somewhere()
  await putObject(nearKey(unknown), JSON.stringify([{ lat: unknown.lat, lon: unknown.lon, label: 'Undated Cafe', address: '', kind: 'cafe' }]), 'application/json')
  assert.deepEqual(listed((await places(unknown, cookie)).data.places), ['New Cafe'])
  assert.equal(asked.length, 2)
})

test('when Photon fails, the list is empty and nothing is kept; past the day\'s allowance kept places are still served', withR2, async () => {
  const { u, cookie } = await person()
  const answers: Array<[string, () => Response]> = [
    ['unreachable', () => { throw new TypeError('fetch failed') }],
    ['refused', () => new Response('slow down', { status: 429 })],
  ]
  for (const [what, a] of answers) {
    const at = somewhere()
    answer(a)
    const r = await places(at, cookie)
    assert.equal(r.status, 200, what)
    assert.deepEqual(r.data.places, [], what)
    assert.equal(await getObject(nearKey(at)), undefined, `${what}: nothing kept`)
  }
  // The day's allowance used up: nothing new is asked, but what is kept is still there for them.
  const kept = somewhere()
  await putObject(nearKey(kept), JSON.stringify([{ lat: kept.lat, lon: kept.lon, label: 'Kept Bakery', address: '', kind: 'bakery' }]), 'application/json', { fetched: String(Date.now()) })
  await spent(`places:${u.id}`, ceilings.placesPerPersonPerDay())
  const before = asked.length
  assert.deepEqual(listed((await limited(() => places(kept, cookie))).data.places), ['Kept Bakery'])
  assert.deepEqual((await limited(() => places(somewhere(), cookie))).data.places, [])
  assert.equal(asked.length, before, 'nothing more was asked')
})

test('a Photon answer that cannot be read is not kept as an empty list', withR2, async () => {
  const { cookie } = await person()
  const at = somewhere()
  const key = nearKey(at)
  answer(() => new Response('<html>busy</html>', { status: 200, headers: { 'content-type': 'text/html' } }))
  assert.deepEqual((await places(at, cookie)).data.places, [])
  assert.equal(await getObject(key), undefined, 'a broken answer is not an answer to keep')
})

test('more than four seconds of queued Photon requests: the rest are told none at once, without asking', withR2, async () => {
  const { cookie } = await person()
  await sleep(1100) // whatever an earlier test asked has had its second
  const times: number[] = []
  answer((url) => (times.push(Date.now()), features([f('Queued Place', Number(url.searchParams.get('lat')), Number(url.searchParams.get('lon')))])))
  // Eight at once: four seconds' worth are asked, a second apart, and the rest are refused at once.
  const points = Array.from({ length: 8 }, somewhere)
  for (const p of points) nearKey(p)
  const all = await Promise.all(points.map((p) => places(p, cookie)))
  const refused = all.filter((r) => r.data.places.length === 0).length
  assert.ok(refused >= 1, 'the ones past four seconds are refused')
  assert.equal(asked.length + refused, 8, 'a refused one never asks')
  assert.ok(all.every((r) => r.status === 200))
  times.sort((a, b) => a - b)
  for (let i = 1; i < times.length; i++) assert.ok(times[i]! - times[i - 1]! >= 950, `asked ${times[i]! - times[i - 1]!} ms after the one before`)
})

test('a refused request does not hold a place in the queue: a second after the last real ask, the next is served', withR2, async () => {
  const { cookie } = await person()
  await sleep(3000) // the previous test's queue has drained
  answer((url) => features([f('Queued Place', Number(url.searchParams.get('lat')), Number(url.searchParams.get('lon')))]))
  // Fifteen at once: five are asked over four seconds, ten are refused.
  const burst = Array.from({ length: 15 }, somewhere)
  for (const p of burst) nearKey(p)
  await Promise.all(burst.map((p) => places(p, cookie)))
  assert.ok(asked.length <= 6)
  await sleep(1100)
  const next = somewhere()
  nearKey(next)
  const r = await places(next, cookie)
  assert.deepEqual(listed(r.data.places), ['Queued Place'], 'Photon has been quiet for a second: this one is asked')
})

// ---- The name of a picked point (Nominatim) -----------------------------------------------------------------

const placeKey = (p: { lat: number; lon: number }) => keep(`places/${p.lat.toFixed(4)}_${p.lon.toFixed(4)}.json`)
const named = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const pick = (p: { lat: number; lon: number }, cookie?: string) => api(`/api/chat/place?lat=${p.lat}&lon=${p.lon}`, cookie)

test('a picked point is named by Nominatim, asked by our server once, and kept', withR2, async () => {
  const who = await person()
  assert.equal((await pick(somewhere())).status, 401)
  for (const bad of ['lat=91&lon=0', 'lat=0&lon=-181', 'lat=x&lon=1', 'lat=1&lon=Infinity']) assert.equal((await api(`/api/chat/place?${bad}`, who.cookie)).status, 400, bad)
  const at = somewhere()
  const key = placeKey(at)
  answer(() => named({ name: 'Smile Studio', display_name: 'ignored', address: { house_number: '100', road: 'Feet Road', suburb: 'Indiranagar', city: 'Bengaluru', state: 'Karnataka' } }))
  const r = await pick(at, who.cookie)
  assert.deepEqual(r.data, { label: 'Smile Studio', address: '100 Feet Road, Indiranagar, Bengaluru, Karnataka' })
  const u = asked[0]!.url
  assert.equal(u.origin + u.pathname, 'https://nominatim.openstreetmap.org/reverse')
  assert.deepEqual(Object.fromEntries(u.searchParams), { format: 'jsonv2', zoom: '18', addressdetails: '1', lat: at.lat.toFixed(5), lon: at.lon.toFixed(5) })
  assert.equal(asked[0]!.headers.get('user-agent'), OUR_NAME)
  assert.equal(asked[0]!.headers.get('accept-language'), 'en')
  anonymous(who)
  assert.deepEqual(JSON.parse(Buffer.from((await getObject(key))!.data).toString()), { label: 'Smile Studio', address: '100 Feet Road, Indiranagar, Bengaluru, Karnataka' })
  assert.deepEqual((await pick(at, who.cookie)).data, r.data)
  assert.equal(asked.length, 1, 'kept: asked once')
})

test("a point's name falls back to its street or town, and its address never repeats the name", withR2, async () => {
  const { cookie } = await person()
  const cases: Array<[string, unknown, { label: string; address: string }]> = [
    ['no name: the street, and the address carries on after it', { address: { road: 'MG Road', town: 'Mysuru', state: 'Karnataka' } }, { label: 'MG Road', address: 'Mysuru, Karnataka' }],
    ['a walkway, and a suburb that is the town is said once', { address: { house_number: '4', pedestrian: 'Church Street', suburb: 'Shanthala Nagar', state: 'Karnataka' } }, { label: '4 Church Street', address: 'Shanthala Nagar, Karnataka' }],
    ['a village and the same name twice', { name: 'Hampi', address: { neighbourhood: 'Bazaar', village: 'Hampi', state: 'Hampi' } }, { label: 'Hampi', address: 'Bazaar, Hampi' }],
    ['a county alone, named the same: no address', { address: { county: 'Kodagu' } }, { label: 'Kodagu', address: '' }],
    ['nothing in parts: the whole display name', { display_name: 'Somewhere, Earth' }, { label: '', address: 'Somewhere, Earth' }],
    ['an empty answer', {}, { label: '', address: '' }],
  ]
  for (const [what, body, want] of cases) {
    const at = somewhere()
    placeKey(at)
    answer(() => named(body))
    assert.deepEqual((await pick(at, cookie)).data, want, what)
  }
})

test('when Nominatim fails nothing is kept, and past the allowance nothing is asked', withR2, async () => {
  const { u, cookie } = await person()
  for (const a of [() => new Response('no', { status: 503 }), () => { throw new TypeError('fetch failed') }]) {
    const at = somewhere()
    answer(a)
    assert.deepEqual((await pick(at, cookie)).data, { label: '', address: '' })
    assert.equal(await getObject(placeKey(at)), undefined)
  }
  // A kept name is served whatever the allowance; a new one is not asked.
  const kept = somewhere()
  await putObject(placeKey(kept), JSON.stringify({ label: 'Kept Corner', address: 'Old Town' }), 'application/json')
  await spent(`place:${u.id}`, 200)
  const before = asked.length
  assert.deepEqual((await limited(() => pick(kept, cookie))).data, { label: 'Kept Corner', address: 'Old Town' })
  assert.deepEqual((await limited(() => pick(somewhere(), cookie))).data, { label: '', address: '' })
  assert.equal(asked.length, before)
})

test("a point's kept name is asked again after a week, and served as it is when no new one can be had", withR2, async () => {
  const { cookie } = await person()
  // A week and a day old: asked again, and the new name is kept with the time it was asked.
  const stale = somewhere()
  await putObject(placeKey(stale), JSON.stringify({ label: 'Closed Shop', address: 'Old Town' }), 'application/json', { fetched: String(Date.now() - 8 * DAY) })
  answer(() => named({ name: 'New Shop', address: { town: 'Old Town' } }))
  assert.deepEqual((await pick(stale, cookie)).data, { label: 'New Shop', address: 'Old Town' })
  const kept = (await getObject(placeKey(stale)))!
  assert.deepEqual(JSON.parse(Buffer.from(kept.data).toString()), { label: 'New Shop', address: 'Old Town' })
  assert.ok(Date.now() - Number(kept.meta.fetched) < 60_000, 'kept with when it was asked')
  // Six days old: served as it is, without asking.
  const fresh = somewhere()
  await putObject(placeKey(fresh), JSON.stringify({ label: 'Corner Cafe', address: 'Old Town' }), 'application/json', { fetched: String(Date.now() - 6 * DAY) })
  assert.deepEqual((await pick(fresh, cookie)).data, { label: 'Corner Cafe', address: 'Old Town' })
  assert.equal(asked.length, 1)
  // Old, and Nominatim cannot answer: the kept name is better than none, and is not replaced.
  const old = somewhere()
  await putObject(placeKey(old), JSON.stringify({ label: 'Old Mill', address: 'Riverside' }), 'application/json', { fetched: String(Date.now() - 8 * DAY) })
  answer(() => new Response('no', { status: 503 }))
  assert.deepEqual((await pick(old, cookie)).data, { label: 'Old Mill', address: 'Riverside' })
  assert.equal(asked.length, 2)
  assert.deepEqual(JSON.parse(Buffer.from((await getObject(placeKey(old)))!.data).toString()), { label: 'Old Mill', address: 'Riverside' })
})

test('a Nominatim answer that cannot be read is not kept as a point with no name', withR2, async () => {
  const { cookie } = await person()
  const at = somewhere()
  const key = placeKey(at)
  answer(() => new Response('<html>busy</html>', { status: 200, headers: { 'content-type': 'text/html' } }))
  assert.deepEqual((await pick(at, cookie)).data, { label: '', address: '' })
  assert.equal(await getObject(key), undefined, 'a broken answer is not an answer to keep')
})

test('more than four seconds of queued Nominatim requests: the rest are told none at once, without asking', withR2, async () => {
  const { cookie } = await person()
  await sleep(1200)
  answer(() => named({ name: 'Queued Corner' }))
  const points = Array.from({ length: 8 }, somewhere)
  for (const p of points) placeKey(p)
  const all = await Promise.all(points.map((p) => pick(p, cookie)))
  const refused = all.filter((r) => r.data.label === '').length
  assert.ok(refused >= 1)
  assert.equal(asked.length + refused, 8, 'a refused one never asks')
  for (const [n, r] of all.entries()) if (r.data.label === '') assert.equal(await getObject(placeKey(points[n]!)), undefined, 'a refusal is not kept')
})
