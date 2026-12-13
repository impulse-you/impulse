// Pages Impulse makes (R13): who owns one, who may open it, the link that shares it, and which of Impulse's hosts
// serves it (R14.15). Storage is the in-memory stand-in, so none of this needs R2.
import { api, base, fakeDist, hasDb, opts, person, r2, reset, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import jpeg from 'jpeg-js'
import { closeDb } from '../src/db/pool.ts'
import { config } from '../src/config.ts'
import { pages, render } from '../src/pages/pages.ts'
import { hostOf, pageLink } from '../src/web/hosts.ts'

before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  delete process.env.FILES_URL
  delete process.env.INVITE_URL
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => assert.deepEqual(stray, [], 'nothing reached a real service'))
after(async () => {
  delete process.env.FILES_URL
  delete process.env.INVITE_URL
  await stopServer()
  if (hasDb) await closeDb()
})

const app = config.publicUrl.replace(/\/$/, '')
/** A request as it arrives for one of Impulse's hosts. */
const ask = (host: string, path: string, o: { method?: string; cookie?: string } = {}) =>
  new Promise<{ status: number; location?: string; body: string; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port: Number(new URL(base).port), path, method: o.method ?? 'GET', headers: { host, ...(o.cookie ? { cookie: o.cookie } : {}) } }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode!, location: res.headers.location, body, headers: res.headers }))
    })
    r.on('error', reject)
    r.end()
  })
const appHost = new URL(config.publicUrl).host

test('a page belongs to the person it was made for: only they can change it, and each edit keeps its link', opts, async () => {
  const a = await person()
  const b = await person()
  const made = await pages.create(a.u.id, 'Goa trip', '<p class="lede">Three days.</p>', { summary: '  A long weekend. ', madeFor: ' Asha ' })
  assert.equal(made.url, `${app}/p/${made.id}`)
  assert.match(made.id, /^[\w-]{8}$/)
  const stored = r2.get(`pages/${made.id}.html`)!
  assert.deepEqual([new TextDecoder().decode(stored.data), stored.type], ['<p class="lede">Three days.</p>', 'text/html; charset=utf-8'])
  const row = (await pages.byId(made.id))!
  assert.deepEqual([row.userId, row.isPublic, row.summary, row.madeFor, row.version], [a.u.id, false, 'A long weekend.', 'Asha', 1], 'private unless said otherwise')
  await assert.rejects(pages.update(b.u.id, made.id, { html: '<p>mine now</p>', isPublic: true }), new RegExp(`no page ${made.id}`))
  assert.equal(new TextDecoder().decode(r2.get(`pages/${made.id}.html`)!.data), '<p class="lede">Three days.</p>', 'someone else’s edit changes nothing')
  assert.equal((await pages.byId(made.id))!.isPublic, false)
  const renamed = await pages.update(a.u.id, made.id, { title: 'Goa, again' })
  assert.equal(renamed.url, made.url)
  assert.equal((await pages.byId(made.id))!.version, 1, 'a new title is not a new version')
  await pages.update(a.u.id, made.id, { html: '<p>Four days.</p>', summary: '' })
  const edited = (await pages.byId(made.id))!
  assert.deepEqual([edited.title, edited.version, edited.summary], ['Goa, again', 2, null])
  assert.equal(await pages.html(edited), '<p>Four days.</p>')
  await pages.create(b.u.id, 'Theirs', '<p>x</p>')
  assert.deepEqual((await pages.list(a.u.id)).map((p) => p.id), [made.id], 'a person’s list is theirs')
  assert.deepEqual(await pages.keys(a.u.id), [`pages/${made.id}.html`])
})

test('a page’s picture comes only from the person’s own files, is made light, and replacing it removes the old one', opts, async () => {
  const a = await person()
  const b = await person()
  const photo = jpeg.encode({ data: Buffer.alloc(40 * 30 * 4, 140), width: 40, height: 30 }, 80).data
  r2.set(`inbound/${a.u.id}/beach.jpg`, { data: photo, type: 'image/jpeg', meta: {} })
  r2.set(`images/${a.u.id}/drawn.jpg`, { data: photo, type: 'image/jpeg', meta: {} })
  await assert.rejects(pages.create(b.u.id, 'Theirs', '<p>x</p>', { image: `inbound/${a.u.id}/beach.jpg` }), /is not one of their pictures/)
  await assert.rejects(pages.create(a.u.id, 'Gone', '<p>x</p>', { image: `inbound/${a.u.id}/missing.jpg` }), /is no longer stored/)
  await assert.rejects(pages.create(a.u.id, 'Elsewhere', '<p>x</p>', { image: `pages/${a.u.id}/x.jpg` }), /is not one of their pictures/)
  const p = await pages.create(a.u.id, 'Beach', '<p>x</p>', { image: `r2:inbound/${a.u.id}/beach.jpg` })
  const first = (await pages.byId(p.id))!.imageKey!
  assert.match(first, new RegExp(`^pages/${p.id}-photo-[0-9a-f]{8}\\.jpg$`), 'their own photo')
  assert.equal(r2.get(first)!.type, 'image/jpeg')
  assert.ok(Buffer.from(r2.get(first)!.data).equals(Buffer.from(photo)), 'a small JPEG is kept as it is')
  await pages.update(a.u.id, p.id, { image: `images/${a.u.id}/drawn.jpg` })
  const second = (await pages.byId(p.id))!
  assert.match(second.imageKey!, /-made-[0-9a-f]{8}\.jpg$/, 'one Impulse drew')
  assert.equal(second.version, 2)
  assert.equal(r2.has(first), false, 'the old picture is removed')
  assert.deepEqual((await pages.keys(a.u.id)).sort(), [`pages/${p.id}.html`, second.imageKey!].sort())
})

test('a public page opens for anyone, a private one for its owner only, and only the owner sees Share', opts, async () => {
  const a = await person({ timeZone: 'Asia/Kolkata' })
  const open = await pages.create(a.u.id, 'Meals', '<p>Seven days.</p>', { isPublic: true })
  const closed = await pages.create(a.u.id, 'Bookings', '<p>PNR 4XK2.</p>')
  const anyone = await api(`/p/${open.id}`)
  assert.equal(anyone.status, 200)
  assert.equal(anyone.headers.get('content-security-policy'), "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src https: data: 'unsafe-inline'; connect-src https: https://app.impulse.you; frame-ancestors 'none'", 'the agent’s HTML runs boxed, with no origin of its own, and reaches only the app for what is entered on it')
  assert.equal(anyone.headers.get('cache-control'), 'no-store')
  assert.doesNotMatch(anyone.data.text, /class="share"/)
  assert.match((await api(`/p/${open.id}`, { cookie: a.cookie })).data.text, new RegExp(`<a class="share" href="/p/${open.id}/share">Share</a>`))
  const out = await api(`/p/${closed.id}`)
  assert.deepEqual([out.status, out.location], [302, `/signin?next=%2Fp%2F${closed.id}`])
  assert.doesNotMatch(JSON.stringify(out.data), /PNR/)
  const mine = await api(`/p/${closed.id}`, { cookie: a.cookie })
  assert.equal(mine.status, 200)
  assert.match(mine.data.text, /PNR 4XK2/)
  const nothing = await api('/p/nope1234')
  assert.equal(nothing.status, 404)
  assert.match(nothing.data.text, /This page isn’t here\./)
  // Its stored HTML gone: not found, not an error.
  r2.delete(`pages/${open.id}.html`)
  assert.equal((await api(`/p/${open.id}`)).status, 404)
})

test('someone else signed in is not shown a private page', opts, async () => {
  const a = await person()
  const b = await person()
  const closed = await pages.create(a.u.id, 'Bookings', '<p>PNR 4XK2.</p>')
  const r = await api(`/p/${closed.id}`, { cookie: b.cookie })
  assert.notEqual(r.status, 200)
  assert.doesNotMatch(JSON.stringify(r.data), /PNR/)
})

test('a signed-in person who does not own a private page is not sent round in a loop', opts, async () => {
  const a = await person()
  const b = await person()
  const closed = await pages.create(a.u.id, 'Bookings', '<p>PNR 4XK2.</p>')
  let path = `/p/${closed.id}`
  const seen: string[] = []
  for (let hop = 0; hop < 5; hop++) {
    const r = await api(path, { cookie: b.cookie })
    if (r.status !== 302) break
    seen.push(r.location!)
    path = r.location!
  }
  assert.ok(seen.length < 5, `redirected round: ${seen.slice(0, 3).join(' → ')} …`)
  const told = await api(`/p/${closed.id}`, { cookie: b.cookie })
  assert.equal(told.status, 404)
  assert.match(told.data.text, /This page is private\./)
  assert.doesNotMatch(told.data.text, /PNR/)
})

test('the owner decides who can open a page, and the change is at once what everyone gets', opts, async () => {
  const a = await person()
  const p = await pages.create(a.u.id, 'Plan', '<p>x</p>')
  assert.equal((await api(`/p/${p.id}`)).status, 302)
  assert.deepEqual((await api(`/api/pages/${p.id}`, { cookie: a.cookie, body: { public: true } })).data, { public: true })
  assert.equal((await api(`/p/${p.id}`)).status, 200)
  await api(`/api/pages/${p.id}`, { cookie: a.cookie, body: { public: false } })
  assert.equal((await api(`/p/${p.id}`)).status, 302)
  assert.equal((await api(`/api/pages/${p.id}`, { cookie: a.cookie, body: {} })).data.error, 'Say who can open it.')
  assert.equal((await api('/api/pages/nope', { cookie: a.cookie })).status, 404)
})

test('with the files host set up, a page’s link and its share answer are on that host, which never knows who is asking', opts, async () => {
  process.env.FILES_URL = 'https://files.example.test'
  const a = await person()
  const p = await pages.create(a.u.id, 'A week of meals', '<p>Seven days.</p>', { isPublic: true })
  assert.equal(p.url, `https://files.example.test/${p.id}-a-week-of-meals`)
  assert.equal((await api(`/api/pages/${p.id}`, { cookie: a.cookie })).data.link, p.url)
  const shown = await ask('files.example.test', new URL(p.url).pathname, { cookie: a.cookie })
  assert.equal(shown.status, 200)
  assert.doesNotMatch(shown.body, />Share</, 'the owner’s cookie means nothing on this host')
  assert.match(shown.body, />Sign in</)
  assert.equal((await ask('files.example.test', `/${p.id}`, { method: 'HEAD' })).status, 200)
  assert.equal((await ask('files.example.test', `/${p.id}`, { method: 'POST' })).status, 405)
  // Made private: the files host hands it to the app, which knows who is asking.
  await api(`/api/pages/${p.id}`, { cookie: a.cookie, body: { public: false } })
  const moved = await ask('files.example.test', new URL(p.url).pathname)
  assert.deepEqual([moved.status, moved.location, moved.headers['cache-control']], [302, `${app}/p/${p.id}`, 'no-store'])
  assert.equal((await ask(appHost, `/p/${p.id}`, { cookie: a.cookie })).status, 200)
  // Each host knows itself; the app's own address is never mistaken for it.
  assert.equal(hostOf({ headers: { host: 'FILES.example.test' } } as never), 'files')
  assert.equal(hostOf({ headers: { host: appHost } } as never), 'app')
  assert.equal(hostOf({ headers: {} } as never), 'app')
  assert.equal(pageLink({ id: 'abcdefgh', title: '' }), 'https://files.example.test/abcdefgh')
})

test('a page made in someone’s time zone is dated there, and an unknown zone falls back to UTC', () => {
  const row = { id: 'abc', userId: 'u', title: 'T', isPublic: true, r2Key: 'pages/abc.html', summary: null, imageKey: null, madeFor: null, kind: 'page', dataLocked: false, publicUntil: null, version: 1, createdAt: new Date('2026-12-01T20:05:00Z'), updatedAt: new Date('2026-12-01T20:05:00Z'), madeUnasked: false, openedAt: null, fromAccount: false, sourceRef: null }
  assert.match(render(row, '<p>x</p>', { timeZone: 'Asia/Kolkata' }), /on Wed 2 Dec 2026\./)
  assert.match(render(row, '<p>x</p>', { timeZone: 'Not/AZone' }), /on Tue 1 Dec 2026\./)
  assert.match(render(row, '<p>x</p>', { signIn: 'https://app.example/signin?next=%2Fp%2Fabc' }), /<a class="share" href="https:\/\/app\.example\/signin\?next=%2Fp%2Fabc">Sign in<\/a>/)
  // A whole document without a head still opens as written.
  assert.equal(render(row, '<html><body>raw</body></html>'), '<html><body>raw</body></html>')
})

test("a page's card shows its title only to its owner, or to anyone once it is public, never from a shared copy", opts, async () => {
  const { cardFor } = await import('../src/web/preview.ts')
  const a = await person()
  const b = await person()
  const made = await pages.create(a.u.id, 'Prep for the therapy visit', '<p>x</p>', { summary: 'Questions to bring.' })
  assert.equal((await cardFor(made.url, a.u.id))?.title, 'Prep for the therapy visit', 'the owner sees their own card')
  assert.equal(await cardFor(made.url, b.u.id), undefined, 'someone else gets no card, even after the owner made one')
  await pages.update(a.u.id, made.id, { isPublic: true })
  assert.equal((await cardFor(made.url, b.u.id))?.title, 'Prep for the therapy visit', 'a public page has a card for anyone')
})
