// The files and invite hosts (R14.15): each answers its own kind of link and nothing else, and never knows
// who is signed in.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handle } from '../src/server.ts'
import '../src/routes.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { pages } from '../src/pages/pages.ts'
import { connectLink } from '../src/people/people.ts'
import { hashToken } from '../src/web/tokens.ts'
import { pageIdsIn, pageLink, slug, trustedLink } from '../src/web/hosts.ts'
import { readGuide } from '../src/pages/guide.ts'
import { forgetNumbers, providers } from '../src/gateway/numbers.ts'
import { deleteObject } from '../src/storage/r2.ts'

const r2 = { skip: hasDb && config.r2.accessKeyId ? false : 'needs the test database and R2' }
let server: Server
let port = 0
before(async () => {
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  port = (server.address() as AddressInfo).port
})
beforeEach(async () => {
  delete process.env.FILES_URL
  delete process.env.INVITE_URL
  if (hasDb) await wipe()
})
after(async () => {
  delete process.env.FILES_URL
  delete process.env.INVITE_URL
  await new Promise<void>((r) => server.close(() => r()))
  await closeDb()
})

/** A request as it arrives for one of the hosts. */
const ask = (host: string, path: string, o: { method?: string; cookie?: string } = {}) =>
  new Promise<{ status: number; location?: string; body: string; csp?: string }>((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method: o.method ?? 'GET', headers: { host, ...(o.cookie ? { cookie: o.cookie } : {}) } }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode!, location: res.headers.location, body, csp: String(res.headers['content-security-policy'] ?? '') }))
    })
    r.on('error', reject)
    r.end()
  })
const tag = (html: string, name: string) => new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(html)?.[1]

test('links stay on the app until the two hosts are set up; then each kind gets its own', () => {
  const page = { id: 'WeuhoCtT', title: 'A 7-day vegetarian meal plan' }
  assert.equal(pageLink(page), 'https://app.impulse.you/p/WeuhoCtT')
  assert.equal(trustedLink('tok'), 'https://app.impulse.you/c/tok')
  process.env.FILES_URL = 'https://files.impulse.you/'
  process.env.INVITE_URL = 'https://invite.impulse.you'
  assert.equal(pageLink(page), 'https://files.impulse.you/WeuhoCtT-a-7-day-vegetarian-meal-plan')
  assert.equal(pageLink({ id: 'WeuhoCtT', title: 'साप्ताहिक योजना' }), 'https://files.impulse.you/WeuhoCtT', 'a title with no plain letters adds nothing')
  assert.equal(trustedLink('tok'), 'https://invite.impulse.you/j/tok')
  // Pointing a "host" at the app itself changes nothing.
  process.env.FILES_URL = 'https://app.impulse.you'
  assert.equal(pageLink(page), 'https://app.impulse.you/p/WeuhoCtT')
  assert.equal(slug('  Trip: Goa & back — 3 nights!  '), 'trip-goa-back-3-nights')
  assert.equal(slug('x'.repeat(80)).length, 60)
  // An id may itself hold a hyphen, so a title is only read off after its eight characters.
  assert.deepEqual(pageIdsIn('/nHF-zzSd-your-week'), ['nHF-zzSd', 'nHF-zzSd-your-week'])
  assert.deepEqual(pageIdsIn('/nHF-zzSd'), ['nHF-zzSd'])
  assert.deepEqual(pageIdsIn('/a/b'), [])
})

test('the files host shows a public page to anyone, hands a private one to the app, and answers nothing else', r2, async () => {
  process.env.FILES_URL = 'https://files.impulse.you'
  const u = await users.create('+15550001401', { agentEmail: 'hosts1@mail.impulse.you' })
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken('tok-owner'), u.id])
  const open = await pages.create(u.id, 'A week of meals', '<p class="lede">Seven days.</p>', { isPublic: true, summary: 'Home food.' })
  const closed = await pages.create(u.id, 'My bookings', '<p>Private.</p>')
  assert.equal(open.url, `https://files.impulse.you/${open.id}-a-week-of-meals`, 'the link the person is sent')
  const path = new URL(open.url).pathname

  const shown = await ask('files.impulse.you', path)
  assert.equal(shown.status, 200)
  assert.match(shown.csp!, /^sandbox allow-scripts/, 'in the same box as on the app')
  assert.equal(tag(shown.body, 'og:url'), open.url)
  assert.equal(tag(shown.body, 'og:description'), 'Home food.')
  assert.match(shown.body, new RegExp(`<a class="share" href="https://app\\.impulse\\.you/signin\\?next=%2Fp%2F${open.id}">Sign in</a>`))
  // The owner's cookie means nothing here: no Share button on this host, even if a browser sent it.
  assert.doesNotMatch((await ask('files.impulse.you', path, { cookie: 'imp_s=tok-owner' })).body, />Share</)
  assert.equal((await ask('files.impulse.you', `/${open.id}`)).status, 200, 'the title is decoration: the id alone opens it')
  assert.equal((await ask('files.impulse.you', `/${open.id}-some-old-title`)).status, 200, 'and a renamed page keeps its old links')

  const priv = await ask('files.impulse.you', new URL(closed.url).pathname)
  assert.deepEqual([priv.status, priv.location], [302, `https://app.impulse.you/p/${closed.id}`])
  assert.equal((await ask('files.impulse.you', '/nope1234')).status, 404)
  assert.deepEqual([(await ask('files.impulse.you', '/')).status, (await ask('files.impulse.you', '/')).location], [302, 'https://impulse.you'])
  // No workspace, no API, no writes.
  for (const p of ['/settings', '/signin', '/api/config', '/api/me', `/p/${open.id}`, `/p/${open.id}/share`, '/m/x']) assert.equal((await ask('files.impulse.you', p)).status, 404, p)
  assert.equal((await ask('files.impulse.you', '/api/me', { method: 'POST' })).status, 405)
  assert.equal((await ask('files.impulse.you', '/health')).status, 200, 'the host’s own health check still answers')

  // On the app's host the same page still opens at its old address, and its owner gets Share there.
  const old = await ask('app.impulse.you', `/p/${open.id}`, { cookie: 'imp_s=tok-owner' })
  assert.equal(old.status, 200)
  assert.match(old.body, new RegExp(`<a class="share" href="/p/${open.id}/share">Share</a>`))
  assert.equal((await ask('app.impulse.you', path)).status, 404, 'the app does not answer the files host’s addresses')
})

test('the invite host shows the card for a trusted-people link and sends the person on to the app', { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }, async () => {
  process.env.INVITE_URL = 'https://invite.impulse.you'
  const u = await users.create('+15550001402', { agentEmail: 'hosts2@mail.impulse.you' })
  await users.update(u.id, { name: 'Asha Rao' })
  const link = await connectLink(u.id)
  assert.match(link, /^https:\/\/invite\.impulse\.you\/j\/[\w-]+$/)
  const token = link.split('/').pop()!
  const r = await ask('invite.impulse.you', `/j/${token}`)
  assert.equal(r.status, 200)
  assert.equal(tag(r.body, 'og:title'), 'Join as Asha’s trusted contact on Impulse')
  assert.equal(tag(r.body, 'og:url'), link)
  assert.match(tag(r.body, 'og:image')!, /\/brand\/trusted-card\.png\?v=2$/)
  assert.match(r.body, new RegExp(`<meta http-equiv="refresh" content="0;url=https://app\\.impulse\\.you/c/${token}">`))
  assert.doesNotMatch(r.body, /<script/)
  // A link nobody made still lands on the app, which says what is wrong with it.
  assert.equal(tag((await ask('invite.impulse.you', '/j/nope')).body, 'og:title'), 'Join as my trusted contact on Impulse')
  for (const p of ['/settings', '/api/config', '/c/' + token, '/invite/abc']) assert.equal((await ask('invite.impulse.you', p)).status, 404, p)
  // The same link still works where it used to live, and its card there names the invite host's link, so a
  // chat app that follows a redirect to it shows the address the person was sent.
  const onApp = await ask('app.impulse.you', `/c/${token}`)
  assert.equal(onApp.status, 200)
  assert.equal(tag(onApp.body, 'og:url'), link)
})

test('the files host shows a hotel guide in its stricter box until check-in day, then hands it to the app', r2, async () => {
  process.env.FILES_URL = 'https://files.impulse.you'
  // The addresses Impulse is texted at, for the Book links, so no provider is asked for them.
  process.env.WHATSAPP_DISPLAY_NUMBER = '+15550100200'
  process.env.TELEGRAM_BOT_USERNAME = 'ImpulseBot'
  process.env.LINQ_NUMBER = '+15550100300'
  forgetNumbers()
  for (const k of ['whatsapp', 'telegram', 'imessage'] as const) providers[k] = async () => { throw new Error(`a provider was asked for its ${k} address`) }
  const u = await users.create('+15550001403', { agentEmail: 'hosts3@mail.impulse.you', timeZone: 'Asia/Kolkata' })
  await q(`UPDATE users SET channel_choice = 'whatsapp' WHERE id = $1`, [u.id])
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
  const stay = (name: string) => ({ name, room: 'Family room', per_night: 9800, total: 29400, taxes_included: true, facts: [], why: 'A room for four.', link: `https://www.makemytrip.com/hotels/${name.toLowerCase()}`, site: 'MakeMyTrip' })
  const guide = (from: number) => readGuide({ title: 'Udaipur stays', place: 'Udaipur', check_in: day(from), check_out: day(from + 3), guests: '2 adults', priority: 'balanced', intro: 'Three stays.', currency: 'INR', pick: 1, options: [stay('Lakend'), stay('Jagat'), stay('Amet')] })
  // Each stay placed from its listing: nothing is asked of Photon, and the map is made only when it is opened.
  const placed = [{ url: 'x', lat: 24.6, lon: 73.68 }, { url: 'y', lat: 24.58, lon: 73.68 }, { url: 'z', lat: 24.57, lon: 73.69 }]
  const soon = await pages.saveGuide(u, guide(10), { listings: placed })
  const begun = await pages.saveGuide(u, guide(-1), { listings: placed })
  try {
    assert.equal(soon.url, `https://files.impulse.you/${soon.id}-udaipur-stays`)
    const shown = await ask('files.impulse.you', new URL(soon.url).pathname)
    assert.equal(shown.status, 200)
    assert.match(shown.csp!, /^sandbox allow-popups allow-popups-to-escape-sandbox allow-top-navigation-to-custom-protocols; default-src 'none'; img-src https:\/\/app\.impulse\.you data:;/, 'no script, pictures only from the app')
    assert.equal(shown.body.match(/<a class="book" href="https:\/\/wa\.me\/15550100200\?text=Book%20option/g)?.length, 3)
    assert.match(shown.body, />Sign in</)
    assert.match(shown.body, new RegExp(`<img src="https://app\\.impulse\\.you/p/${soon.id}/map\\?v=`), 'its map from the app, where it is made')
    const closed = await ask('files.impulse.you', new URL(begun.url).pathname)
    assert.deepEqual([closed.status, closed.location], [302, `https://app.impulse.you/p/${begun.id}`], 'from check-in day: to the app, which asks who it is')
  } finally {
    for (const id of [soon.id, begun.id]) await deleteObject(`pages/${id}.json`).catch(() => {})
  }
})
