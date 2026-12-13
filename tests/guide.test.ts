// Hotel guides: the order each priority asks for, how old the prices look, what a guide may show and load, the
// Book link on each app, who may read a guide back, and the guide closing to everyone but its owner at check-in.
// No model, site or provider is reached: the addresses Impulse is texted at are set here, and storage is the
// real one under keys deleted after each test.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handle } from '../src/server.ts'
import '../src/routes.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, messages, tasks, users, type User } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { hashToken } from '../src/web/tokens.ts'
import { deleteObject } from '../src/storage/r2.ts'
import { forgetNumbers, providers } from '../src/gateway/numbers.ts'
import { pages, reachOf, render, type PageRow } from '../src/pages/pages.ts'
import { ago, arrange, bookLink, copyFault, dayStart, readGuide, readStart, renderGuide, startCode, type Guide, type GuideOption, type Reach } from '../src/pages/guide.ts'
import { taskTools } from '../src/agent/task.ts'
import type { BrowserSession } from '../src/agent/browser.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { listingOf } from '../src/agent/listing.ts'
import { deleteAccount } from '../src/web/account.ts'
import { listKeys, getObject } from '../src/storage/r2.ts'
import { pagePdf } from '../src/pages/pdf.ts'
import { setMachines } from '../src/computer/machines.ts'
import { answer, resetStandIn, restoreFetch, standIn, unexpected } from './helpers/chat.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'

const db = { skip: hasDb && config.r2.accessKeyId ? false : 'needs the test database and R2' }
const HOUR = 3_600_000
const DAY = 24 * HOUR
let server: Server
let base = ''
/** Storage keys a test made, deleted after it. */
const made = new Set<string>()
const tg = new FakeChannel('telegram')

before(async () => {
  // The addresses people text Impulse at, so no provider is ever asked for them.
  process.env.WHATSAPP_DISPLAY_NUMBER = '+15550100200'
  process.env.TELEGRAM_BOT_USERNAME = 'ImpulseBot'
  process.env.LINQ_NUMBER = '+15550100300'
  forgetNumbers()
  for (const k of ['whatsapp', 'telegram', 'imessage'] as const) providers[k] = async () => { throw new Error(`a provider was asked for its ${k} address`) }
  setChannels({ get: (k) => (k === 'telegram' ? tg : undefined) })
  // Photon and the map's tiles are stood in for: Photon knows no place, and no tile can be had (a fake tile
  // must never be kept under a real square's key in the shared storage). The map has its own tests.
  standIn()
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  if (hasDb) await wipe()
  tg.sent.length = 0
  answer((url) => (url.hostname === 'photon.komoot.io' ? Response.json({ features: [] }) : new Response('down', { status: 503 })))
})
afterEach(async () => {
  resetStandIn()
  await Promise.all([...made].map((k) => deleteObject(k).catch(() => {})))
  made.clear()
  assert.deepEqual(unexpected.splice(0), [], 'nothing reached a map service unanswered')
})
after(async () => {
  restoreFetch()
  setChannels(undefined)
  await new Promise<void>((r) => server.close(() => r()))
  if (hasDb) await closeDb()
})

// ---- What a guide looks like ----------------------------------------------------------------------------------

const NOW = new Date('2026-12-05T10:00:00Z')
const option = (o: Partial<GuideOption> & { n: number }): GuideOption => ({
  name: `Stay ${o.n}`, room: 'Family room', perNight: 9800, total: 29400, taxesIncluded: true, facts: ['Pool'], why: 'A pool and room for four.', link: `https://www.makemytrip.com/hotels/${o.n}`, site: 'MakeMyTrip', checkedAt: NOW.toISOString(), ...o,
})
const guide = (o: Partial<Guide> = {}): Guide => ({
  place: 'Udaipur', checkIn: '2026-12-12', checkOut: '2026-12-15', guests: '2 adults and 2 children', priority: 'family', intro: 'Four of you in one room, a pool first.', currency: 'INR', pick: 2,
  anchor: { name: 'City Palace', lat: 24.5764, lon: 73.6835 },
  options: [option({ n: 1, name: 'Lakend', area: 'Fateh Sagar', sleeps: 4, rating: 4.4, ratingOutOf: 5, reviews: 2140, cancellation: 'Free cancellation until 10 Dec', lat: 24.6, lon: 73.68 }), option({ n: 2, name: 'Jagat Niwas', perNight: 7000, total: 21000 }), option({ n: 3, name: 'Amet Haveli' })],
  ...o,
})
const view = (o: Partial<Parameters<typeof renderGuide>[2]> = {}) => ({ now: NOW, passed: false, picture: (k: string) => `${config.publicUrl}/m/${k}?s=x`, ...o })
/** What a person reads on a page: its body's words, with markup and entities gone. */
const words = (html: string) =>
  html.replace(/<head>[\s\S]*?<\/head>/, '').replace(/<(style|script)\b[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' })[e]!).replace(/\s+/g, ' ').trim()

/** Listings as a task would send them to make_guide. */
const sent = (o: Record<string, unknown> = {}) => ({
  title: 'Udaipur stays for 12 to 15 Dec', place: 'Udaipur', check_in: '2026-12-12', check_out: '2026-12-15', guests: '2 adults and 2 children in one room', priority: 'family',
  intro: 'Four of you in one room, a pool first. I looked on MakeMyTrip.', anchor: 'City Palace', currency: 'INR', pick: 2,
  options: [
    { name: 'Lakend', area: 'Fateh Sagar', room: 'Family room', sleeps: 4, per_night: 9800, total: 29400, taxes_included: true, rating: 8.8, rating_out_of: 10, reviews: 2140, cancellation: 'Free cancellation until 10 Dec, 11:00', facts: ['Pool', 'Breakfast included'], why: 'A big pool and a room for four.', link: 'https://www.makemytrip.com/hotels/lakend', site: 'MakeMyTrip' },
    { name: 'Jagat Niwas', area: 'Lal Ghat', room: 'Deluxe lake view', sleeps: 3, per_night: 7000, total: 21000, taxes_included: false, rating: 4.1, rating_out_of: 5, facts: ['Rooftop'], why: 'Old town, by the lake.', link: 'https://www.makemytrip.com/hotels/jagat', site: 'MakeMyTrip' },
    { name: 'Amet Haveli', room: 'Suite', per_night: 12000, total: 36000, taxes_included: true, facts: [], why: 'Quiet and on the water.', link: 'https://www.makemytrip.com/hotels/amet', site: 'MakeMyTrip' },
  ],
  ...o,
})

test('each priority puts the options in its own order, numbered from 1, and the pick follows its option', () => {
  const at = (lat: number) => ({ lat, lon: 73.6835 })
  const list = [
    { ...option({ n: 0, name: 'Far', total: 20000, rating: 9, ratingOutOf: 10, ...at(24.64) }) },
    { ...option({ n: 0, name: 'Near', total: 40000, rating: 4.0, ratingOutOf: 5, ...at(24.578) }) },
    { ...option({ n: 0, name: 'Middle', total: 30000, ...at(24.6) }) },
    { ...option({ n: 0, name: 'Unplaced', total: 10000, rating: 4.8, ratingOutOf: 5 }) },
  ].map(({ n: _n, ...o }) => o)
  const g = { anchor: { name: 'City Palace', lat: 24.5764, lon: 73.6835 } }
  const order = (priority: Guide['priority'], pick = 3) => {
    const r = arrange({ ...g, priority }, list, pick)
    assert.deepEqual(r.options.map((o) => o.n), [1, 2, 3, 4], 'numbered in the order shown')
    return { names: r.options.map((o) => o.name), pick: r.options[r.pick - 1]!.name }
  }
  assert.deepEqual(order('location'), { names: ['Near', 'Middle', 'Far', 'Unplaced'], pick: 'Middle' }, 'nearest first; one with no place last')
  assert.deepEqual(order('cost'), { names: ['Unplaced', 'Far', 'Middle', 'Near'], pick: 'Middle' }, 'cheapest for the stay first')
  // 4.8 of 5 is 9.6 of 10: scores on either scale are compared as one.
  assert.deepEqual(order('rating').names, ['Unplaced', 'Far', 'Near', 'Middle'], 'best scored first, an unscored one last')
  assert.deepEqual(order('family').names, ['Far', 'Near', 'Middle', 'Unplaced'], 'the task’s own order, best fit first')
  assert.deepEqual(order('balanced', 3), { names: ['Middle', 'Far', 'Near', 'Unplaced'], pick: 'Middle' }, 'the pick first')
  // With no place to measure from, location keeps the task's order.
  assert.deepEqual(arrange({ priority: 'location' }, list, 1).options.map((o) => o.name), ['Far', 'Near', 'Middle', 'Unplaced'])
})

test('each priority leads its cards with its own line, and the pick is marked whatever the order', () => {
  const lead = (priority: Guide['priority']) => [...renderGuide(guide({ priority }), 'Stays', view()).matchAll(/<p class="head">([^<]*)<\/p>/g)].map((m) => m[1])
  assert.deepEqual(lead('family'), ['Sleeps 4'])
  assert.deepEqual(lead('cost'), ['₹29,400 for 3 nights with taxes', '₹21,000 for 3 nights with taxes', '₹29,400 for 3 nights with taxes'])
  assert.deepEqual(lead('rating'), ['4.4 out of 5 from 2,140 reviews'])
  assert.match(lead('location')[0]!, /^\d\.\d km from City Palace in a straight line$/)
  assert.deepEqual(lead('balanced'), [])
  for (const p of ['location', 'cost', 'family', 'rating', 'balanced'] as const) {
    const html = renderGuide(guide({ priority: p }), 'Stays', view())
    assert.equal(html.match(/My pick/g)?.length, 1, p)
    assert.match(html, /<article class="stay" id="o2">(?:(?!<\/article>)[\s\S])*My pick/, `${p}: on option 2`)
  }
  assert.match(renderGuide(guide({ priority: 'cost' }), 'Stays', view()), /id="o2">(?:(?!<\/article>)[\s\S])*Cheapest/, 'cost marks the cheapest')
  assert.doesNotMatch(renderGuide(guide({ priority: 'family' }), 'Stays', view()), /Cheapest/)
})

test('the prices say how old they are, and after a day that the live price is checked before booking', () => {
  assert.equal(ago(NOW, NOW), 'just now')
  assert.equal(ago(new Date(NOW.getTime() - 60_000), NOW), 'a minute ago')
  assert.equal(ago(new Date(NOW.getTime() - 2 * HOUR), NOW), '2 hours ago')
  assert.equal(ago(new Date(NOW.getTime() - HOUR), NOW), 'an hour ago')
  assert.equal(ago(new Date(NOW.getTime() - DAY), NOW), 'a day ago')
  const fresh = words(renderGuide(guide(), 'Stays', view({ now: new Date(NOW.getTime() + 2 * HOUR) })))
  assert.match(fresh, /Prices checked 2 hours ago/)
  assert.doesNotMatch(fresh, /old\./)
  const old = words(renderGuide(guide(), 'Stays', view({ now: new Date(NOW.getTime() + 3 * DAY + HOUR) })))
  assert.match(old, /Prices checked 3 days ago These prices are 3 days old\. I check the live price before I book and tell you if it changed\./)
  assert.match(words(renderGuide(guide(), 'Stays', view({ now: new Date(NOW.getTime() + DAY) }))), /These prices are a day old\./)
  // One price read again since: the page gives the oldest, the card its own.
  const mixed = guide()
  mixed.options[1]!.checkedAt = new Date(NOW.getTime() + 3 * DAY).toISOString()
  const page = renderGuide(mixed, 'Stays', view({ now: new Date(NOW.getTime() + 3 * DAY + 30 * 60_000) }))
  assert.match(words(page), /Prices checked 3 days ago/)
  assert.match(page, /id="o2">(?:(?!<\/article>)[\s\S])*<p class="age">Price checked 30 minutes ago<\/p>/)
  assert.equal(page.match(/class="age"/g)?.length, 1, 'the others match the page’s line and say nothing more')
})

test('a guide loads no picture from outside: only our own copies, behind the app’s signed links', () => {
  const d = readGuide(sent({ options: sent().options.map((o) => ({ ...o, photo: 'https://evil.example/x.jpg', image: 'https://evil.example/y.jpg' })) }))
  for (const o of d.options) assert.ok(!('photo' in o) && !('image' in o), 'a picture address from the task is never taken')
  const g = guide()
  g.options[0]!.photo = 'pages/abcdefgh/1-aa.jpg'
  const row: PageRow = { id: 'abcdefgh', userId: 'u', title: 'Stays', isPublic: true, r2Key: 'pages/abcdefgh.json', summary: null, imageKey: null, madeFor: null, kind: 'guide', dataLocked: false, publicUntil: new Date('2026-12-11T18:30:00Z'), version: 1, createdAt: NOW, updatedAt: NOW, madeUnasked: false, openedAt: null, fromAccount: false, sourceRef: null }
  const html = render(row, JSON.stringify(g), { now: NOW })
  const srcs = [...html.matchAll(/<img[^>]* src="([^"]+)"/g)].map((m) => m[1]!)
  assert.ok(srcs.length >= 2)
  for (const s of srcs) assert.ok(s.startsWith(`${config.publicUrl.replace(/\/$/, '')}/`), s)
  assert.ok(srcs.some((s) => s.includes('/m/pages/abcdefgh/1-aa.jpg?s=')), 'the photo through a signed link')
  assert.doesNotMatch(html, /<script/, 'and it runs nothing')
  assert.doesNotMatch(html, /Made for/, 'and names nobody')
})

test('nothing a person reads on a guide has a colon, a semicolon or a long dash', () => {
  assert.equal(copyFault('Free cancellation until 10 Dec, 11:00'), undefined, 'a time is fine')
  assert.equal(copyFault('Pool; spa'), 'a semicolon')
  assert.equal(copyFault('Pool — spa'), 'a long dash')
  assert.equal(copyFault('Pool – spa'), 'a long dash')
  assert.equal(copyFault('Note: pool'), 'a colon')
  assert.throws(() => readGuide(sent({ intro: 'Here it is: six stays.' })), /intro has a colon/)
  assert.throws(() => readGuide(sent({ options: [{ ...sent().options[0], why: 'Pool; and quiet' }, ...sent().options.slice(1)] })), /option 1 why has a semicolon/)
  for (const priority of ['location', 'cost', 'family', 'rating', 'balanced'] as const) {
    for (const passed of [false, true]) {
      const row: PageRow = { id: 'abcdefgh', userId: 'u', title: 'Udaipur stays for 12 to 15 Dec', isPublic: true, r2Key: 'pages/abcdefgh.json', summary: null, imageKey: null, madeFor: null, kind: 'guide', dataLocked: false, publicUntil: passed ? NOW : new Date(NOW.getTime() + 10 * DAY), version: 2, createdAt: NOW, updatedAt: new Date(NOW.getTime() + 2 * DAY), madeUnasked: false, openedAt: null, fromAccount: false, sourceRef: null }
      const reach: Reach = { channel: 'whatsapp', whatsapp: '+15550100200', app: config.publicUrl }
      const text = words(render(row, JSON.stringify(guide({ priority })), { now: new Date(NOW.getTime() + 3 * DAY), reach, timeZone: 'Asia/Kolkata' }))
      assert.ok(text.length > 200)
      assert.equal(copyFault(text), undefined, `${priority}${passed ? ', passed' : ''}: ${text}`)
    }
  }
})

test('what the task sends is checked: 3 to 8 options, one currency, real days, https listings, a pick among them', () => {
  const d = readGuide(sent())
  assert.equal(d.options.length, 3)
  assert.equal(d.options[1]!.taxesIncluded, false)
  assert.deepEqual(d.options[0]!.facts, ['Pool', 'Breakfast included'])
  assert.throws(() => readGuide(sent({ options: sent().options.slice(0, 2) })), /3 to 8 options/)
  assert.throws(() => readGuide(sent({ options: Array.from({ length: 9 }, () => sent().options[0]) })), /3 to 8 options/)
  assert.throws(() => readGuide(sent({ currency: 'rupees' })), /one three-letter code/)
  assert.throws(() => readGuide(sent({ check_in: '2026-12-32' })), /YYYY-MM-DD/)
  assert.throws(() => readGuide(sent({ check_out: '2026-12-12' })), /1 to 30 nights/)
  assert.throws(() => readGuide(sent({ options: [{ ...sent().options[0], link: 'http://x.example/a' }, ...sent().options.slice(1)] })), /option 1 link/)
  assert.throws(() => readGuide(sent({ pick: 4 })), /pick must be/)
  assert.throws(() => readGuide(sent({ priority: 'vibes' })), /priority must be one of/)
})

test('Book opens the owner’s own chat with Impulse, with the same words typed on every app that can carry them', () => {
  const g = { place: 'Udaipur' }
  const o = { n: 3, name: 'Lakend', room: 'Family room' }
  const say = 'Book option 3 from my Udaipur guide, Lakend family room (guide K7f2Qa_x)'
  const r = (channel: string): Reach => ({ channel, whatsapp: '+1 555 010 0200', imessage: '+15550100300', telegram: 'ImpulseBot', sms: '+15550100400', email: 'sam@mail.impulse.you', app: 'https://app.impulse.you/' })
  assert.equal(bookLink(r('whatsapp'), 'K7f2Qa_x', g, o), `https://wa.me/15550100200?text=${encodeURIComponent(say)}`)
  assert.equal(bookLink(r('imessage'), 'K7f2Qa_x', g, o), `sms:+15550100300&body=${encodeURIComponent(say)}`)
  assert.equal(bookLink(r('sms'), 'K7f2Qa_x', g, o), `sms:+15550100400&body=${encodeURIComponent(say)}`)
  assert.equal(bookLink(r('email'), 'K7f2Qa_x', g, o), `mailto:sam@mail.impulse.you?subject=Book%20option%203&body=${encodeURIComponent(say)}`)
  assert.equal(bookLink(r('app'), 'K7f2Qa_x', g, o), `https://app.impulse.you/chat?draft=${encodeURIComponent(say)}`)
  // Telegram types nothing for the person: a start code, read back into the same words when it arrives.
  assert.equal(bookLink(r('telegram'), 'K7f2Qa_x', g, o), 'https://t.me/ImpulseBot?start=gK7f2Qa_x_3')
  assert.equal(startCode('K7f2Qa_x', 3), 'gK7f2Qa_x_3')
  assert.deepEqual(readStart('/start gK7f2Qa_x_3'), { id: 'K7f2Qa_x', n: 3 })
  assert.deepEqual(readStart('/start g-_ab12_-_12'), { id: '-_ab12_-', n: 12 }, 'an id may hold "_" and "-": it is read by its width')
  assert.equal(readStart('/start abcdefghijklmnopqrstu'), undefined, 'a sign-up token is not a guide')
  // An app with no address set up gives no link: the card says what to tell Impulse instead.
  assert.equal(bookLink({ channel: 'whatsapp', app: 'https://app.impulse.you' }, 'K7f2Qa_x', g, o), undefined)
  const html = renderGuide(guide(), 'Stays', view({ book: () => undefined }))
  assert.match(words(html), /Tell me “Book option 1” to book it\./)
  assert.doesNotMatch(html, /class="book"/)
})

test('a Book tap on Telegram reaches Impulse as the same words, only for the person’s own guide', db, async () => {
  const u = await users.create('+919800000041', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'g41@mail.impulse.you' })
  const other = await users.create('+919800000042', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'g42@mail.impulse.you' })
  await identities.upsert(u.id, 'telegram', '4141')
  const mine = await pages.saveGuide(u, readGuide(sent()))
  const theirs = await pages.saveGuide(other, readGuide(sent()))
  for (const id of [mine.id, theirs.id]) made.add(`pages/${id}.json`)
  const said = async (text: string, id: string) => {
    await handleInbound({ id, channel: 'telegram', from: '4141', threadId: '4141', at: new Date(), kind: 'text', text }, { channel: () => tg })
    return (await q<{ body: string }>(`SELECT body FROM messages WHERE provider_id = $1`, [id]))[0]?.body
  }
  const n = mine.guide.options.find((o) => o.name === 'Lakend')!.n
  assert.equal(await said(`/start ${startCode(mine.id, n)}`, 't1'), `Book option ${n} from my Udaipur guide, Lakend family room (guide ${mine.id})`)
  assert.equal(await said(`/start ${startCode(theirs.id, n)}`, 't2'), `/start ${startCode(theirs.id, n)}`, 'someone else’s guide: left as it came')
  assert.equal(await said(`/start ${startCode(mine.id, 9)}`, 't3'), `/start ${startCode(mine.id, 9)}`, 'no such option')
})

// ---- Making, reading back and closing ---------------------------------------------------------------------------

const session: BrowserSession = { page: async () => { throw new Error('no browser in this test') }, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: false }
async function toolsOf(user: User, s = session) {
  const task = await tasks.create(user.id, 'Hotel guide for Udaipur', null, 'whatsapp', 'Make a guide', false)
  const tools = Object.fromEntries((await taskTools(user, task, s, { stop: false, ordered: false, careful: false, finishAttempts: 0, cancelled: false })).map((t) => [t.name, t]))
  return { task, tools }
}

test('make_guide makes a public guide with no name on it, notes its options, and only its owner can read it back', db, async () => {
  const u = await users.create('+919800000043', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'g43@mail.impulse.you' })
  await q(`UPDATE users SET name = 'Sam Rao' WHERE id = $1`, [u.id])
  const owner = (await users.byId(u.id))!
  const { task, tools } = await toolsOf(owner)
  const out = String(await tools.make_guide!.run(sent({ priority: 'cost' })))
  const id = /\/p\/([A-Za-z0-9_-]{8})/.exec(out)![1]!
  made.add(`pages/${id}.json`)
  const row = (await pages.byId(id))!
  assert.equal(row.kind, 'guide')
  assert.equal(row.isPublic, true)
  assert.equal(row.madeFor, null, 'a guide names nobody')
  assert.equal(row.publicUntil!.toISOString(), '2026-12-11T18:30:00.000Z', 'open until the start of check-in day in India')
  assert.deepEqual(row.publicUntil, dayStart('2026-12-12', 'Asia/Kolkata'))
  // Cost: cheapest for the stay first, and the pick (Jagat Niwas, sent second) follows it.
  assert.match(out, /^1\. Jagat Niwas, Deluxe lake view, sleeps 3\. ₹7,000 a night, ₹21,000 total before taxes/m)
  assert.match(out, /Pick option 1\./)
  assert.match((await tasks.byId(task.id))!.notes!, new RegExp(`\\[guide ${id}\\] \\S+ Guide ${id}: Udaipur`), 'its options are in the task’s notes')
  assert.match(String(await tools.read_guide!.run({ page_id: id })), /^3\. Amet Haveli, Suite\. ₹12,000 a night/m)
  const stranger = await users.create('+919800000044', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'g44@mail.impulse.you' })
  await assert.rejects((await toolsOf(stranger)).tools.read_guide!.run({ page_id: id }), /no guide/)
  // A guide is changed only as a guide: HTML over it would lose its prices and Book links.
  await assert.rejects(pages.update(u.id, id, { html: '<p>x</p>' }), /hotel guide/)
  // Replaced in place: same link, a price read again gets a new time and an unchanged one keeps its own.
  const first = (await pages.guide(row))!
  const changed = sent({ priority: 'cost' })
  changed.options[2] = { ...changed.options[2]!, total: 33000 }
  const again = await pages.saveGuide(owner, readGuide(changed), { id, now: new Date(Date.now() + HOUR) })
  assert.equal(again.id, id)
  const times = (g: Guide, name: string) => g.options.find((o) => o.name === name)!.checkedAt
  assert.equal(times(again.guide, 'Lakend'), times(first, 'Lakend'))
  assert.notEqual(times(again.guide, 'Amet Haveli'), times(first, 'Amet Haveli'))
  assert.equal((await pages.byId(id))!.version, 2)
  await assert.rejects(pages.saveGuide(stranger, readGuide(sent()), { id }), /no guide/)
})

test('a guide is open to anyone with the link until check-in day, then only to its owner, and never runs a script', db, async () => {
  const u = await users.create('+919800000045', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'g45@mail.impulse.you' })
  await q(`UPDATE users SET channel_choice = 'whatsapp' WHERE id = $1`, [u.id])
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10)
  const soon = await pages.saveGuide(u, readGuide(sent({ check_in: day(10), check_out: day(13) })))
  const begun = await pages.saveGuide(u, readGuide(sent({ check_in: day(-1), check_out: day(2) })))
  for (const g of [soon, begun]) made.add(`pages/${g.id}.json`)
  const open = (id: string, cookie?: string) => fetch(`${base}/p/${id}`, { redirect: 'manual', headers: cookie ? { cookie } : {} })

  const r = await open(soon.id)
  assert.equal(r.status, 200)
  const policy = r.headers.get('content-security-policy')!
  assert.match(policy, /^sandbox allow-popups allow-popups-to-escape-sandbox allow-top-navigation-to-custom-protocols;/, 'no allow-scripts')
  assert.match(policy, new RegExp(`img-src ${new URL(config.publicUrl).origin} data:;`))
  assert.match(policy, /default-src 'none'/)
  const html = await r.text()
  assert.equal(html.match(/<a class="book" href="https:\/\/wa\.me\/15550100200\?text=Book%20option%20\d%20from%20my%20Udaipur%20guide/g)?.length, 3, 'a Book link on each card, to the owner’s WhatsApp chat')

  // Its Share page says it closes at check-in, and once it has, that it is the owner's alone.
  const share = async (id: string) => (await fetch(`${base}/api/pages/${id}`, { headers: { cookie: `imp_s=${token}` } })).json() as Promise<Record<string, unknown>>
  assert.deepEqual(await share(soon.id), { title: 'Udaipur stays for 12 to 15 Dec', public: true, link: soon.url, interactive: false, locked: false, closesAt: (await pages.byId(soon.id))!.publicUntil!.toISOString(), closed: false })
  assert.equal((await share(begun.id)).closed, true)
  const closed = await open(begun.id)
  assert.equal(closed.status, 302, 'from check-in day a stranger is sent to sign in')
  assert.match(closed.headers.get('location')!, /^\/signin\?next=/)
  const mine = await open(begun.id, `imp_s=${token}`)
  assert.equal(mine.status, 200, 'its owner still opens it')
  const text = await mine.text()
  assert.match(words(text), /These dates have passed\. Ask me for a new guide\./)
  assert.doesNotMatch(text, /class="book"/, 'and the Book buttons are gone')
})

// ---- A listing's picture and place ------------------------------------------------------------------------------

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p))
const withBrowser = { skip: !(hasDb && config.r2.accessKeyId) ? 'needs the test database and R2' : exe ? false : 'no local Chromium' }
/** A plain picture of one colour, as a page would show it. */
const picture = (width: number, height: number, [r, g, b]: number[]) => {
  const png = new PNG({ width, height })
  for (let i = 0; i < png.data.length; i += 4) (png.data[i] = r!), (png.data[i + 1] = g!), (png.data[i + 2] = b!), (png.data[i + 3] = 255)
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`
}
/** The colour in the middle of a stored JPEG, and its size. */
async function middle(key: string) {
  const img = jpeg.decode((await getObject(key))!.data, { useTArray: true })
  const i = (Math.floor(img.height / 2) * img.width + Math.floor(img.width / 2)) * 4
  return { width: img.width, height: img.height, rgb: [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!] }
}

test('capture_listing keeps the largest picture on screen and the place from the page’s own data, and shows the task neither', withBrowser, async () => {
  const u = await users.create('+919800000046', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'g46@mail.impulse.you' })
  const browser = await chromium.launch({ executablePath: exe!, headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    const s: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
    const { tools } = await toolsOf((await users.byId(u.id))!, s)
    const capture = async () => {
      const out = await tools.capture_listing!.run({})
      assert.equal(typeof out, 'string', 'words only: no picture goes to the model')
      const id = /Listing ([0-9a-f]{10}):/.exec(String(out))![1]!
      made.add(`shots/${u.id}/listing-${id}.json`).add(`shots/${u.id}/listing-${id}.jpg`)
      return { out: String(out), id, kept: (await listingOf(u.id, id))! }
    }
    // A logo, then the gallery's big red picture far down the page, scrolled to; the place in JSON-LD.
    await page.setContent(`<html><body style="margin:0"><img src="${picture(90, 40, [0, 0, 255])}"><div style="height:1200px"></div><img id="hero" src="${picture(640, 400, [210, 30, 30])}"><script type="application/ld+json">[{"@type":"Hotel","name":"Lakend","geo":{"@type":"GeoCoordinates","latitude":"24.6012","longitude":73.6801}}]</script></body></html>`)
    await page.locator('#hero').scrollIntoViewIfNeeded()
    const a = await capture()
    assert.match(a.out, /its picture and its place on the map/)
    assert.equal(a.kept.lat, 24.6012)
    assert.equal(a.kept.lon, 73.6801)
    assert.equal(a.kept.photo, `shots/${u.id}/listing-${a.id}.jpg`)
    const m = await middle(a.kept.photo!)
    assert.deepEqual([m.width, m.height], [640, 400], 'the picture itself, clipped where it is on screen')
    assert.ok(m.rgb[0]! > 180 && m.rgb[1]! < 70 && m.rgb[2]! < 70, `the red picture, not the page around it: ${m.rgb}`)
    assert.deepEqual(s.screenshots, [], 'not a screenshot to send the person')
    // Booking.com's map link, no picture large enough: the place is still kept.
    await page.setContent(`<html><body><a data-atlas-latlng="24.5801,73.6912" href="#map">Show on map</a><img src="${picture(120, 80, [0, 200, 0])}"></body></html>`)
    const b = await capture()
    assert.match(b.out, /no picture .* and its place on the map/)
    assert.deepEqual([b.kept.lat, b.kept.lon, b.kept.photo], [24.5801, 73.6912, undefined])
    // A maps link with the point in it; nothing at all on another page.
    await page.setContent(`<html><body><a href="https://www.google.com/maps/search/?api=1&query=24.5712%2C73.6915">Map</a></body></html>`)
    assert.deepEqual([(await capture()).kept.lat], [24.5712])
    await page.setContent('<html><body><p>Lakend</p></body></html>')
    assert.match((await capture()).out, /no place on the map \(the guide looks it up by name\)/)
  } finally {
    await browser.close()
  }
})

test('a guide copies its listings’ pictures beside it, shows the pick on its card, prints them inside its PDF, and they go with the account', withBrowser, async () => {
  const u = await users.create('+919800000047', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'g47@mail.impulse.you' })
  const owner = (await users.byId(u.id))!
  const browser = await chromium.launch({ executablePath: exe!, headless: true })
  const ids: string[] = []
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    const s: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
    const { tools } = await toolsOf(owner, s)
    for (const [k, colour] of [[0, [200, 0, 0]], [1, [0, 0, 200]]] as const) {
      await page.setContent(`<html><body style="margin:0"><img src="${picture(500, 300, [...colour])}"><meta property="place:location:latitude" content="24.5${k}"><meta property="place:location:longitude" content="73.6${k}"></body></html>`)
      const id = /Listing ([0-9a-f]{10}):/.exec(String(await tools.capture_listing!.run({})))![1]!
      made.add(`shots/${u.id}/listing-${id}.json`).add(`shots/${u.id}/listing-${id}.jpg`)
      ids.push(id)
    }
  } finally {
    await browser.close()
  }
  const other = await users.create('+919800000048', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'g48@mail.impulse.you' })
  const listed = sent()
  listed.options = [{ ...listed.options[0]!, listing: ids[0] }, { ...listed.options[1]!, listing: ids[1] }, listed.options[2]!] as typeof listed.options
  await assert.rejects((await toolsOf((await users.byId(other.id))!)).tools.make_guide!.run(listed), /no listing .* was captured/, 'another person’s listing cannot be used')
  const out = String(await (await toolsOf(owner)).tools.make_guide!.run(listed))
  const id = /\/p\/([A-Za-z0-9_-]{8})/.exec(out)![1]!
  made.add(`pages/${id}.json`)
  const row = (await pages.byId(id))!
  const g = (await pages.guide(row))!
  const byName = (n: string) => g.options.find((o) => o.name === n)!
  assert.equal(byName('Lakend').photo, `pages/${id}/listing-${ids[0]}.jpg`)
  assert.deepEqual([byName('Lakend').lat, byName('Lakend').lon], [24.5, 73.6])
  assert.equal(byName('Amet Haveli').photo, undefined)
  assert.equal(row.imageKey, byName('Jagat Niwas').photo, 'the link’s card shows the pick')
  assert.ok((await middle(byName('Jagat Niwas').photo!)).rgb[2]! > 150, 'the pick’s own blue picture')
  // (A map is drawn only from tiles already kept for these points: none is fetched here.)
  const photos = async () => (await listKeys(`pages/${id}/`)).filter((k) => !k.includes('/map-')).sort()
  assert.deepEqual(await photos(), [byName('Lakend').photo!, byName('Jagat Niwas').photo!].sort())
  const html = render(row, JSON.stringify(g), {})
  assert.match(html, new RegExp(`<img src="[^"]+/m/pages/${id}/listing-${ids[0]}\\.jpg\\?s=[^"]+" alt="Lakend"`))
  assert.match(html, new RegExp(`og:image" content="[^"]+/m/pages/${id}/listing-${ids[1]}\\.jpg`))

  // The PDF: printed from a file with the pictures inside it.
  const wrote = new Map<string, string>()
  setMachines({ ensure: async () => ({ files: { write: async (path: string, data: string) => void wrote.set(path, data), read: async () => new TextEncoder().encode('%PDF-1.7 made') } }), run: async () => ({ stdout: '', stderr: '', exitCode: 0 }) } as never)
  try {
    const f = await pagePdf(owner, row)
    made.add(f.id)
  } finally {
    setMachines(undefined)
  }
  const printed = [...wrote.values()][0]!
  // Both photos inside the file, and the map too when tiles for it are kept already (none is fetched here).
  assert.ok((printed.match(/<img src="data:image\/jpeg;base64,/g)?.length ?? 0) >= 2, 'both photos inside the file')
  assert.doesNotMatch(printed, /<img src="(?!data:)/, 'no picture is fetched while printing')
  assert.doesNotMatch(printed, /<img src="[^"]*\/m\/pages\//, 'none fetched while printing')
  assert.doesNotMatch(printed, /class="book"/, 'a printed guide has no Book buttons')

  // Replaced from a resumed run's notes, with no listing ids: each stay it had keeps its picture.
  await pages.saveGuide(owner, readGuide(sent({ title: 'Udaipur stays for 3 nights' })), { id })
  const kept = (await pages.guide((await pages.byId(id))!))!
  assert.equal(kept.options.find((o) => o.name === 'Jagat Niwas')!.photo, byName('Jagat Niwas').photo)
  assert.equal(kept.options.find((o) => o.name === 'Lakend')!.photo, byName('Lakend').photo)
  assert.deepEqual(await photos(), [byName('Lakend').photo!, byName('Jagat Niwas').photo!].sort())
  // Replaced without one of the stays: its copy goes. The account's deletion takes the rest.
  const fewer = sent()
  fewer.options = [fewer.options[0]!, { ...fewer.options[1]!, name: 'Udai Kothi', link: 'https://www.makemytrip.com/hotels/udai' }, fewer.options[2]!] as typeof fewer.options
  await pages.saveGuide(owner, readGuide(fewer), { id })
  assert.deepEqual(await photos(), [`pages/${id}/listing-${ids[0]}.jpg`])
  await deleteAccount(u.id)
  assert.deepEqual(await listKeys(`pages/${id}/`), [], 'erased with the account')
  assert.deepEqual(await listKeys(`shots/${u.id}/`), [], 'and so is what capture_listing kept')
})

test('a Book link on Messages texts the number Settings shows them, held back on a shared line until they have texted it', db, async () => {
  const u = await users.create('+919800000049', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'g49@mail.impulse.you' })
  await q(`UPDATE users SET channel_choice = 'imessage' WHERE id = $1`, [u.id])
  // What the Messages provider calls the chat is not a number to text.
  await identities.upsert(u.id, 'imessage', '+919800000049', { agentAddr: 'chat_7f3e1d' })
  process.env.LINQ_SHARED_LINE = '1'
  try {
    const before = (await reachOf(u.id))!
    assert.equal(before.imessage, undefined, 'a shared line passes on texts only from numbers added to it: not shown until one of theirs arrives')
    assert.equal(bookLink(before, 'K7f2Qa_x', { place: 'Udaipur' }, { n: 1, name: 'Lakend', room: 'Family room' }), undefined)
    await messages.add({ userId: u.id, groupId: null, channel: 'imessage', direction: 'in', providerId: 'im-1', replyTo: null, kind: 'text', body: 'hi', meta: {}, taskId: null })
    const after = (await reachOf(u.id))!
    assert.equal(after.imessage, '+15550100300')
    assert.match(bookLink(after, 'K7f2Qa_x', { place: 'Udaipur' }, { n: 1, name: 'Lakend', room: 'Family room' })!, /^sms:\+15550100300&body=Book%20option%201/)
  } finally {
    delete process.env.LINQ_SHARED_LINE
  }
})
