// A page of the app, as the server sends it: the right address at once, and a signed-in page with its data in it.
import { hasDb, wipe } from './helpers/testdb.ts'
import './helpers/no-numbers.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { byteRange, handle } from '../src/server.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { SESSION_TTL_S, sessionUser } from '../src/web/auth.ts'
import { hashToken } from '../src/web/tokens.ts'
import { forgetNumbers, numbers, patience, providers } from '../src/gateway/numbers.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let server: Server
let base = ''

before(async () => {
  // A stand-in for the built workspace.
  const dist = mkdtempSync(join(tmpdir(), 'impulse-dist-'))
  mkdirSync(join(dist, 'assets'))
  writeFileSync(join(dist, 'index.html'), '<!doctype html><html lang="en"><head><title>Impulse</title></head><body><div id="root"></div><script type="module" src="/assets/index-abc123.js"></script></body></html>')
  for (const f of ['index-abc123.js', 'settings-s1.js', 'card-c1.js', 'signin-g1.js', 'geist-latin-wght-normal-Xy12.woff2', 'newsreader-latin-wght-normal-Zz9_.woff2', 'geist-cyrillic-wght-normal-Qq11.woff2']) writeFileSync(join(dist, 'assets', f), 'x')
  writeFileSync(join(dist, 'sw.js'), 'self.addEventListener("push", () => {})')
  mkdirSync(join(dist, 'install'))
  writeFileSync(join(dist, 'install', 'iphone.mp4'), Buffer.from(Array.from({ length: 100 }, (_, i) => i)))
  mkdirSync(join(dist, 'brand'))
  writeFileSync(join(dist, 'brand', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  // What the build says about which file each page's code is in.
  mkdirSync(join(dist, '.vite'))
  writeFileSync(join(dist, '.vite', 'manifest.json'), JSON.stringify({
    'index.html': { file: 'assets/index-abc123.js', isEntry: true },
    'src/routes/settings.tsx': { file: 'assets/settings-s1.js', imports: ['index.html', '_card-c1.js'] },
    '_card-c1.js': { file: 'assets/card-c1.js', imports: ['index.html'] },
    'src/routes/signin.tsx': { file: 'assets/signin-g1.js', imports: ['index.html'] },
  }))
  process.env.IMPULSE_WEB_DIST = dist
  process.env.IMPULSE_LIMITS = '0'
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  server.close()
  delete process.env.IMPULSE_WEB_DIST
  if (hasDb) await closeDb()
})

async function person(o: { name?: string | null; email?: string | null; phone?: string } = {}) {
  const u = await users.create(o.phone ?? '+12025550711', { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: `p${Math.random().toString(36).slice(2, 8)}@mail.impulse.you` })
  await q(`UPDATE users SET name = $2, email = $3 WHERE id = $1`, [u.id, o.name === undefined ? 'Sam Rao' : o.name, o.email === undefined ? 'sam@example.com' : o.email])
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  return { u, cookie: `imp_s=${token}` }
}
const get = (path: string, cookie?: string) => fetch(base + path, { redirect: 'manual', headers: cookie ? { cookie } : {} })
const bootOf = (html: string) => {
  const m = html.match(/<script id="boot" type="application\/json" data-at="\d+">(.*?)<\/script>/s)
  return m ? (JSON.parse(m[1]!) as Record<string, any>) : undefined
}

test('a person is sent to the right page by the server, before any of the app has loaded', opts, async () => {
  const { cookie } = await person()
  const where = async (path: string, c?: string) => { const r = await get(path, c); return [r.status, r.headers.get('location')] }
  // Not signed in.
  assert.deepEqual(await where('/'), [302, '/signin'])
  assert.deepEqual(await where('/settings'), [302, '/signin?next=%2Fsettings'])
  assert.deepEqual(await where('/vault?tab=cards'), [302, '/signin?next=%2Fvault%3Ftab%3Dcards'])
  assert.deepEqual(await where('/signin'), [200, null], 'the sign-in page itself is shown')
  // Signed in: the sign-in page is skipped. It used to load, ask who was there, and load the app a second time.
  // The start of the app is served: the page opens Chat when it is the installed app, Settings in a browser.
  assert.deepEqual(await where('/', cookie), [200, null])
  assert.deepEqual(await where('/signin', cookie), [302, '/'])
  assert.deepEqual(await where('/start', cookie), [302, '/'])
  assert.deepEqual(await where('/signin?next=/vault', cookie), [302, '/vault'])
  assert.deepEqual(await where('/signin?next=//evil.example', cookie), [302, '/'], 'never to another site')
  assert.deepEqual(await where('/signin?next=https://evil.example', cookie), [302, '/'])
  assert.deepEqual(await where('/settings', cookie), [200, null])
  // Chat's pages (issue #172) are pages of the workspace: they ask for sign-in, and are served once signed in.
  for (const path of ['/chat', '/chats', '/chat/5b1c2d3e-0000-4000-8000-000000000000', '/chat/join/g_abcdefghijkl']) {
    assert.deepEqual(await where(path), [302, `/signin?next=${encodeURIComponent(path)}`], path)
    assert.deepEqual(await where(path, cookie), [200, null], path)
  }
  // Signed in without a finished profile: to the profile form.
  const half = await person({ name: null, email: null, phone: '+12025550712' })
  assert.deepEqual(await where('/settings', half.cookie), [302, '/profile'])
  assert.deepEqual(await where('/signin', half.cookie), [302, '/profile'])
  assert.deepEqual(await where('/profile', half.cookie), [200, null])
  // A session that has run out counts as signed out.
  await q(`UPDATE sessions SET expires_at = now() - interval '1 minute'`)
  assert.deepEqual(await where('/settings', cookie), [302, '/signin?next=%2Fsettings'])
  assert.equal(await sessionUser(cookie.slice('imp_s='.length)), undefined)
})

test('a signed-in page arrives with its data in it, so the app asks for nothing before it draws', opts, async () => {
  const { cookie, u } = await person()
  const r = await get('/settings', cookie)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('cache-control'), 'private, no-store', 'a page with a person\'s details is never kept')
  const html = await r.text()
  const boot = bootOf(html)!
  assert.deepEqual(Object.keys(boot).sort(), ['connectors', 'invites', 'me', 'passkeys', 'usage'])
  // The same answers the app would have got by asking.
  const api = async (path: string) => (await fetch(base + path, { headers: { cookie } })).json()
  assert.deepEqual(boot.me, await api('/api/me'))
  assert.deepEqual(boot.connectors, await api('/api/connectors'))
  assert.deepEqual(boot.invites, await api('/api/invites'))
  assert.equal(boot.me.user.id, u.id)
  assert.equal(boot.usage.percent, (await api('/api/usage')).percent)
  assert.deepEqual(boot.passkeys.passkeys, [])
  // Other workspace pages carry who is signed in and the invites popup; pages outside it only who is signed in.
  assert.deepEqual(Object.keys(bootOf(await (await get('/vault', cookie)).text())!).sort(), ['invites', 'me'])
  assert.deepEqual(Object.keys(bootOf(await (await get('/shortcut', cookie)).text())!), ['me'])
  // Nobody signed in: the plain page, which a browser may keep and check.
  const anon = await get('/signin')
  assert.equal(anon.headers.get('cache-control'), 'no-cache')
  // ...and it says that nobody is signed in, so the app does not make a trip to the server to be told so.
  assert.deepEqual(bootOf(await anon.text()), { me: null })
  // The two typefaces every page uses are fetched with the page, and only those.
  assert.match(html, /<link rel="preload" href="\/assets\/geist-latin-wght-normal-Xy12\.woff2" as="font" type="font\/woff2" crossorigin>/)
  assert.match(html, /newsreader-latin-wght-normal-Zz9_\.woff2/)
  assert.doesNotMatch(html, /cyrillic/)
})

test('the start of the app and Chat\'s pages arrive with the Chats list in them, as the server has it now', opts, async () => {
  const { cookie } = await person()
  const api = async (path: string) => (await fetch(base + path, { headers: { cookie } })).json()
  // The list drawn at launch is the one an iPhone pictures under the chat, for its swipe back. Drawn from last time's
  // copy, it changed as the swipe ended (the owner, 2026-12-05).
  const list = await api('/api/chats')
  assert.equal(list.chats[0].id, 'impulse')
  for (const path of ['/', '/chats', '/chat', '/chat/5b1c2d3e-0000-4000-8000-000000000000']) assert.deepEqual(bootOf(await (await get(path, cookie)).text())!.chats, list, path)
  // A group's invite link may open in any browser, and other pages show no list: neither carries it.
  for (const path of ['/chat/join/g_abcdefghijkl', '/settings', '/vault']) assert.equal(bootOf(await (await get(path, cookie)).text())!.chats, undefined, path)
})

test("Settings' own pages are pages of the workspace, each sent with Settings' data and code", opts, async () => {
  const { cookie } = await person()
  const where = async (path: string, c?: string) => { const r = await get(path, c); return [r.status, r.headers.get('location')] }
  // Signed out, sign-in comes first and brings them back to the page they asked for.
  assert.deepEqual(await where('/settings/privacy'), [302, '/signin?next=%2Fsettings%2Fprivacy'])
  assert.deepEqual(await where('/settings/account-management', cookie), [200, null])
  // A profile not yet finished is finished first, with the page kept to go on to.
  const half = await person({ name: null, email: null, phone: '+12025550712' })
  assert.deepEqual(await where('/settings/general', half.cookie), [302, '/profile?next=%2Fsettings%2Fgeneral'])
  // Each carries what Settings carries, so going back to Settings, or on to another of its pages, asks for nothing.
  const html = await (await get('/settings/general', cookie)).text()
  assert.deepEqual(Object.keys(bootOf(html)!).sort(), ['connectors', 'invites', 'me', 'passkeys', 'usage'])
  // The What Impulse knows page is gone (as Instinct has none): its address, which may sit in a message already
  // sent, lands on Account management, where deleting imported data (External data) now is, as in Instinct.
  assert.deepEqual(await where('/settings/memory', cookie), [302, '/settings/account-management'])
  assert.deepEqual(await where('/settings/memory/', cookie), [302, '/settings/account-management'])
  assert.deepEqual(await where('/settings/memory'), [302, '/settings/account-management'], 'signed out too, then on to sign-in from there')
  // So is Reminders and routines (reminders are listed and cancelled by asking Impulse): its address lands on Settings.
  assert.deepEqual(await where('/settings/reminders', cookie), [302, '/settings'])
  assert.deepEqual(await where('/settings/reminders/', cookie), [302, '/settings'])
  assert.deepEqual(await where('/settings/reminders'), [302, '/settings'], 'signed out too')
  assert.deepEqual([...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]), ['/assets/settings-s1.js', '/assets/card-c1.js'])
  // Only one plain word under Settings is a page of it.
  for (const p of ['/settings/a/b', '/settings/Account', '/settings/x_y', '/settings/-a']) assert.equal((await get(p, cookie)).status, 404, p)
})

test('a page is sent with its own code already on the way; files that never change are kept, others are checked cheaply', opts, async () => {
  const { cookie } = await person()
  const preloads = (html: string) => [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1])
  // Settings: its own file and the one it shares, not the main file (the page asks for that itself).
  assert.deepEqual(preloads(await (await get('/settings', cookie)).text()), ['/assets/settings-s1.js', '/assets/card-c1.js'])
  assert.deepEqual(preloads(await (await get('/signin')).text()), ['/assets/signin-g1.js'])
  assert.deepEqual(preloads(await (await get('/vault', cookie)).text()), [], 'a page the build has no entry for gets none, and still works')
  // The build's own notes are not for visitors.
  assert.equal((await get('/.vite/manifest.json')).status, 404)
  // A file without a fingerprint in its name: kept for a day, then checked against its tag.
  const logo = await get('/brand/logo.svg')
  assert.equal(logo.status, 200)
  assert.equal(logo.headers.get('cache-control'), 'public, max-age=86400, stale-while-revalidate=604800')
  const tag = logo.headers.get('etag')!
  assert.match(tag, /^"[a-z0-9]+-[a-z0-9]+"$/)
  const again = await fetch(base + '/brand/logo.svg', { headers: { 'if-none-match': tag } })
  assert.equal(again.status, 304)
  assert.equal(await again.text(), '')
  assert.equal((await fetch(base + '/brand/logo.svg', { headers: { 'if-none-match': '"something-else"' } })).status, 200)
})

test('nothing a person typed can break out of the data in the page', opts, async () => {
  const { cookie } = await person({ name: '</script><script>alert(1)</script>', email: 'a&b@example.com' })
  const html = await (await get('/settings', cookie)).text()
  assert.equal(html.split('<script').length - 1, 2, 'the data block and the app, nothing else')
  assert.doesNotMatch(html, /alert\(1\)<\/script>/)
  const boot = bootOf(html)!
  assert.equal(boot.me.user.name, '</script><script>alert(1)</script>', 'and it reads back exactly as typed')
  assert.equal(boot.me.user.email, 'a&b@example.com')
})

test('an address the app does not have is answered as not found; a missing file is not handed the app', opts, async () => {
  const page = await get('/no-such-page')
  assert.equal(page.status, 404)
  assert.match(await page.text(), /<div id="root">/, 'the app still loads and shows its own not-found page')
  const file = await get('/assets/missing-file.js')
  assert.equal(file.status, 404)
  assert.equal(await file.text(), 'Not found')
  const real = await get('/assets/index-abc123.js')
  assert.equal(real.status, 200)
  assert.equal(real.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  for (const p of ['/signin', '/start', '/profile', '/shortcut', '/connect/whatsapp', '/link-icloud', '/s/abc', '/c/abc', '/invite/abc']) assert.equal((await get(p)).status, 200, p)
})

test('on a shared Messages line, a person is told that number only once a text of theirs has arrived on it', opts, async () => {
  const { numbersFor } = await import('../src/gateway/numbers.ts')
  const { identities, messages } = await import('../src/db/repo.ts')
  const all = { whatsapp: '+15551560517', imessage: '+12052611117', call: '+16592157624' }
  delete process.env.LINQ_SHARED_LINE
  assert.deepEqual(numbersFor(all, false), all, 'a line of Impulse\'s own is shown to everyone')
  process.env.LINQ_SHARED_LINE = '1'
  try {
    assert.deepEqual(numbersFor(all, false), { whatsapp: '+15551560517', call: '+16592157624' }, 'texting it would reach nobody, so it is not offered')
    assert.deepEqual(numbersFor(all, true), all)
    // As the page gets it: withheld for someone new, there for someone whose text has come through.
    forgetNumbers()
    const real = { ...providers }
    Object.assign(providers, { whatsapp: async () => all.whatsapp, telegram: async () => undefined, imessage: async () => all.imessage })
    try {
      const { u, cookie } = await person()
      const mine = async () => (await (await fetch(base + '/api/me', { headers: { cookie } })).json() as { numbers: Record<string, string> }).numbers
      // Their messages are read only once they have an iMessage identity, made as their first text arrives: every
      // page they open asks, and for someone who never texted it used to walk their whole history.
      const realLast = messages.lastInboundAt
      let asked = 0
      messages.lastInboundAt = async (...a) => (asked++, realLast.apply(messages, a))
      try {
        assert.equal((await mine()).imessage, undefined)
        assert.equal((await mine()).whatsapp, all.whatsapp)
        assert.equal(asked, 0, 'no iMessage identity: their messages are not read')
        // As inbound.ts records a first text: the identity, then the message.
        await identities.upsert(u.id, 'imessage', u.phone, { agentAddr: 'chat_1' })
        await messages.add({ userId: u.id, groupId: null, channel: 'imessage', direction: 'in', providerId: 'im-1', replyTo: null, kind: 'text', body: 'Hello', meta: {}, taskId: null })
        assert.equal((await mine()).imessage, all.imessage)
        assert.equal(asked, 1)
        delete process.env.LINQ_SHARED_LINE
        assert.equal((await mine()).imessage, all.imessage)
        assert.equal(asked, 1, 'on a line of Impulse\'s own everyone is told the number, and nothing is read')
      } finally {
        messages.lastInboundAt = realLast
      }
    } finally {
      Object.assign(providers, real)
      forgetNumbers()
    }
  } finally {
    delete process.env.LINQ_SHARED_LINE
  }
})

test('a link made to be pasted into a chat gets a card that says what it is', opts, async () => {
  const { u } = await person({ name: 'Asha Rao' })
  const { connectLink } = await import('../src/people/people.ts')
  const { inviteFor } = await import('../src/web/api.ts')
  const tag = (html: string, name: string) => new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(html)?.[1]
  const read = async (link: string) => (await get(new URL(link).pathname)).text()
  const trusted = await read(await connectLink(u.id))
  assert.equal(tag(trusted, 'og:title'), 'Join as Asha’s trusted contact on Impulse')
  assert.match(tag(trusted, 'og:description')!, /send a request/)
  assert.match(tag(trusted, 'og:image')!, /\/brand\/trusted-card\.png\?v=3$/)
  const invite = await read((await inviteFor(u.id)).link)
  assert.equal(tag(invite, 'og:title'), 'Asha invited you to Impulse')
  assert.match(tag(invite, 'og:image')!, /\/brand\/invite-card\.png\?v=2$/)
  assert.equal(invite.match(/name="description"/g)!.length, 1, 'one description: the card’s')
  // A link nobody made still gets a card, without a name; the page says what is wrong with it.
  assert.equal(tag(await (await get('/c/nope')).text(), 'og:title'), 'Join as my trusted contact on Impulse')
  assert.equal(tag(await (await get('/invite/nope')).text(), 'og:title'), 'You’re invited to Impulse')
  // The workspace's own pages get none.
  assert.equal(tag(await (await get('/signin')).text(), 'og:title'), undefined)
})

test('who can open a page is its owner’s choice, made from the page', opts, async () => {
  const { u, cookie } = await person()
  const other = await person({ phone: '+12025550712' })
  await q(`INSERT INTO pages (id, user_id, title, is_public, r2_key) VALUES ('pg9', $1, 'Trip', false, 'pages/pg9.html')`, [u.id])
  // The screen needs its owner signed in.
  const out = await get('/p/pg9/share')
  assert.deepEqual([out.status, out.headers.get('location')], [302, '/signin?next=%2Fp%2Fpg9%2Fshare'])
  assert.equal((await get('/p/pg9/share', cookie)).status, 200)
  const ask = (c: string | undefined, body?: object) => fetch(`${base}/api/pages/pg9`, { method: body ? 'POST' : 'GET', headers: { ...(c ? { cookie: c } : {}), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  assert.deepEqual(await (await ask(cookie)).json(), { title: 'Trip', public: false, link: 'https://app.impulse.you/p/pg9', interactive: false, locked: false })
  assert.equal((await ask(undefined)).status, 401)
  assert.equal((await ask(other.cookie)).status, 404, 'someone else is not told the page exists')
  assert.equal((await ask(other.cookie, { public: true })).status, 404)
  assert.equal((await ask(other.cookie, { locked: true })).status, 404, 'nor may they lock it')
  assert.equal((await ask(cookie, { public: 'yes' })).status, 400)
  assert.deepEqual(await (await ask(cookie, { public: true })).json(), { public: true })
  assert.equal((await q<{ is_public: boolean }>(`SELECT is_public FROM pages WHERE id = 'pg9'`))[0]!.is_public, true)
  assert.deepEqual(await (await ask(cookie, { public: false })).json(), { public: false })
})

test('a video is served in the pieces a phone asks for, which an iPhone needs before it will play one', async () => {
  const ask = (range?: string) => fetch(base + '/install/iphone.mp4', { headers: range ? { range } : {} })
  const whole = await ask()
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get('content-type'), 'video/mp4')
  assert.equal(whole.headers.get('accept-ranges'), 'bytes')
  assert.equal(whole.headers.get('content-length'), '100')
  // Safari's first question: the first two bytes.
  const first = await ask('bytes=0-1')
  assert.equal(first.status, 206)
  assert.equal(first.headers.get('content-range'), 'bytes 0-1/100')
  assert.deepEqual([...new Uint8Array(await first.arrayBuffer())], [0, 1])
  const tail = await ask('bytes=90-')
  assert.equal(tail.headers.get('content-range'), 'bytes 90-99/100')
  assert.equal((await tail.arrayBuffer()).byteLength, 10)
  const last = await ask('bytes=-5')
  assert.deepEqual([...new Uint8Array(await last.arrayBuffer())], [95, 96, 97, 98, 99])
  // Asked for more than there is: what there is. Asked for something past the end: told so.
  assert.equal((await ask('bytes=50-500')).headers.get('content-range'), 'bytes 50-99/100')
  const past = await ask('bytes=100-')
  assert.equal(past.status, 416)
  assert.equal(past.headers.get('content-range'), 'bytes */100')
  assert.equal(byteRange(undefined, 100), undefined)
  assert.equal(byteRange('lines=1-2', 100), undefined, 'not bytes: the whole file')
})

test('every answer says how long the server took', opts, async () => {
  const r = await get('/health')
  assert.match(r.headers.get('server-timing') ?? '', /^app;dur=\d+(\.\d)?$/)
  assert.match((await get('/signin')).headers.get('server-timing') ?? '', /^app;dur=/)
})

test('Impulse\'s own addresses: asked of the providers at once, never waited on for long, and asked again later if one was missing', async () => {
  const real = { ...providers }
  const was = { ...patience }
  const env = { w: process.env.WHATSAPP_DISPLAY_NUMBER, t: process.env.TELEGRAM_BOT_USERNAME, l: process.env.LINQ_NUMBER }
  delete process.env.WHATSAPP_DISPLAY_NUMBER
  delete process.env.TELEGRAM_BOT_USERNAME
  delete process.env.LINQ_NUMBER
  try {
    forgetNumbers()
    patience.lookupMs = 80
    patience.retryMs = 60_000
    let asked = 0
    let telegram: string | undefined
    providers.whatsapp = async () => { asked++; return '+15550100200' }
    providers.telegram = async () => { asked++; return telegram }
    // A provider that never answers.
    providers.imessage = () => { asked++; return new Promise<string>(() => {}) }
    const t0 = Date.now()
    const first = await numbers()
    assert.ok(Date.now() - t0 < 1000, 'a provider that hangs holds nobody up beyond its time limit')
    assert.equal(first.whatsapp, '+15550100200')
    assert.equal(first.telegram, undefined)
    assert.equal(first.imessage, undefined)
    assert.equal(asked, 3)
    // Asked again straight away: from memory, no provider is called.
    await numbers()
    assert.equal(asked, 3)
    // Later, what was missing is asked for again, in the background; what was found is not asked for twice.
    telegram = 'impulse_bot'
    patience.retryMs = 0
    const meanwhile = await numbers()
    assert.equal(meanwhile.telegram, undefined, 'the caller that triggered the retry does not wait for it')
    await new Promise((r) => setTimeout(r, 150))
    patience.retryMs = 60_000
    const later = await numbers()
    assert.equal(later.telegram, 'impulse_bot')
    assert.equal(later.whatsapp, '+15550100200')
    assert.equal(asked, 5, 'only the two that were missing were asked again')
    // One set outright is never asked for.
    forgetNumbers()
    process.env.LINQ_NUMBER = '+15550100300'
    asked = 0
    assert.equal((await numbers()).imessage, '+15550100300')
    assert.equal(asked, 2)
  } finally {
    Object.assign(providers, real)
    Object.assign(patience, was)
    forgetNumbers()
    for (const [k, v] of [['WHATSAPP_DISPLAY_NUMBER', env.w], ['TELEGRAM_BOT_USERNAME', env.t], ['LINQ_NUMBER', env.l]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
})

test('a sign-in in use never lapses: each day it is used, it runs for another 400 days, cookie and all', opts, async () => {
  const { u, cookie } = await person()
  const token = cookie.slice('imp_s='.length)
  const ends = async () => new Date((await q<{ e: Date }>(`SELECT expires_at AS e FROM sessions WHERE id = $1`, [hashToken(token)]))[0]!.e).getTime()
  const days = (ms: number) => Math.round((ms - Date.now()) / 86_400_000)
  assert.equal(days(await ends()), 1, 'this sign-in had a day left')
  // Used: pushed back to 400 days, and the browser is told to keep the cookie as long.
  const r = await get('/api/me', cookie)
  assert.equal(r.status, 200)
  assert.equal(days(await ends()), 400)
  assert.match(r.headers.get('set-cookie') ?? '', new RegExp(`^imp_s=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_S}$`))
  assert.equal(SESSION_TTL_S, 400 * 24 * 3600)
  // Used again the same day: nothing written, no new cookie.
  const before = await ends()
  const again = await get('/api/me', cookie)
  assert.equal(again.headers.get('set-cookie'), null)
  assert.equal(await ends(), before)
  // Opening a page renews it too, the same way.
  await q(`UPDATE sessions SET expires_at = now() + interval '3 days' WHERE id = $1`, [hashToken(token)])
  const page = await get('/settings', cookie)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('set-cookie') ?? '', /Max-Age=34560000$/)
  assert.equal(days(await ends()), 400)
  // Signing out still ends it, renewal or not.
  await q(`UPDATE sessions SET expires_at = now() + interval '3 days' WHERE id = $1`, [hashToken(token)])
  const out = await fetch(base + '/api/auth/signout', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })
  assert.match(out.headers.get('set-cookie') ?? '', /^imp_s=; .*Max-Age=0$/)
  assert.equal(await sessionUser(token), undefined)
  // One that has already lapsed is not brought back.
  const other = await person({ phone: '+12025550712' })
  await q(`UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [other.u.id])
  assert.equal((await get('/api/me', other.cookie)).status, 401)
  void u
})

test('an install is recorded once on the account, for the dashboard', opts, async () => {
  const { u, cookie } = await person()
  const me = async () => ((await (await get('/api/me', cookie)).json()) as { user: { appInstalled?: boolean } }).user.appInstalled
  const post = () => fetch(base + '/api/me/app-installed', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })
  assert.equal(await me(), false)
  assert.equal((await post()).status, 200)
  assert.equal(await me(), true)
  // Installed again on another phone: the first date stays.
  const first = (await users.byId(u.id))!.appInstalledAt
  assert.ok(first)
  await post()
  assert.deepEqual((await users.byId(u.id))!.appInstalledAt, first)
  assert.equal((await fetch(base + '/api/me/app-installed', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401)
})

test('the service worker is checked on every load, so a changed one is used at once', opts, async () => {
  const r = await get('/sw.js')
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('cache-control'), 'no-cache')
})
