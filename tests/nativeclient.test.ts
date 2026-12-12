// The door the Android app comes in by (issue #348). The app is not a page in a browser: it has no cookie jar
// to trust and no human check of its own. So it carries its session as a bearer token, gets that token from the
// same two sign-in calls the page makes, names its device in a header, and opens the few pages that still live
// on the web (a vault form, a private file, connecting an account) without a second sign-in. Each of those is
// put through the server here as the app uses it, with the limits and the single-use rules that keep a link or a
// header from being worth more than the cookie it stands for.
import { api, base, codesSent, fakeDist, opts, person, reset, startServer, stopServer, stray, wipe, hasDb } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { config } from '../src/config.ts'
import { session, SESSION_TTL_MS } from '../src/web/auth.ts'
import { hashToken } from '../src/web/tokens.ts'
import { newDevice } from '../src/safety/device.ts'

const VARS = ['IMPULSE_LIMITS', 'IMPULSE_API_PER_MINUTE', 'IMPULSE_CODES_WITHOUT_DEVICE_PER_HOUR', 'IMPULSE_WEB_LINKS_PER_HOUR']
const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]))
const kept = { android: { ...config.android }, siteKey: config.turnstile.siteKey }

before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  for (const k of VARS) delete process.env[k]
  process.env.IMPULSE_LIMITS = '0'
  Object.assign(config.android, kept.android)
  config.turnstile.siteKey = kept.siteKey
  if (hasDb) await wipe()
})
afterEach(() => assert.deepEqual(stray, [], 'nothing reached a real service'))
after(async () => {
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  await stopServer()
  if (hasDb) await closeDb()
})

const APP = { 'x-impulse-app': 'android' }
const bearer = (token: string) => ({ authorization: `Bearer ${token}` })
const cookieOf = (h: Headers) => /imp_s=([^;]*)/.exec(h.get('set-cookie') ?? '')?.[1]
const sessions = async (userId: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM sessions WHERE user_id = $1`, [userId]))[0]!.n

// ---- The session as a bearer token ------------------------------------------------------------------------

test('the app is signed in by its bearer token, on reads and writes, and a token that names no session is no one', opts, async () => {
  const { u, token } = await person({ name: 'Asha Rao' })
  const me = await api('/api/me', { headers: bearer(token) })
  assert.equal(me.status, 200)
  assert.equal(me.data.user.name, 'Asha Rao')
  assert.equal((await api('/api/me', { body: { name: 'Asha R' }, headers: bearer(token) })).status, 200)
  assert.equal((await q<{ name: string }>(`SELECT name FROM users WHERE id = $1`, [u.id]))[0]!.name, 'Asha R')
  for (const bad of ['Bearer tok-nobody', `Basic ${token}`, `Bearer ${token} extra`, 'Bearer ']) assert.equal((await api('/api/me', { headers: { authorization: bad } })).status, 401, bad)
})

test('a bearer session renewed by use is renewed in the database and hands the app no cookie', opts, async () => {
  const { token } = await person()
  // A day old at sign-in in the helper: far enough from its full life to be renewed by this request.
  const r = await api('/api/me', { headers: bearer(token) })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('set-cookie'), null, 'a cookie in the app would be a second, unkept copy of the session')
  const [s] = await q<{ expires_at: Date }>(`SELECT expires_at FROM sessions WHERE id = $1`, [hashToken(token)])
  assert.ok(s!.expires_at.getTime() > Date.now() + SESSION_TTL_MS - 60_000, 'the sign-in slides forward as a cookie session does')
  // The same session in a browser is still given its cookie again.
  const again = await person()
  assert.ok(cookieOf((await api('/api/me', { cookie: again.cookie })).headers), 'a browser keeps getting its renewed cookie')
})

test('signing out with the bearer token ends that session', opts, async () => {
  const { u, token } = await person()
  assert.equal((await api('/api/auth/signout', { body: {}, headers: bearer(token) })).status, 200)
  assert.equal(await sessions(u.id), 0)
  assert.equal((await api('/api/me', { headers: bearer(token) })).status, 401)
})

// ---- Signing in from the app ------------------------------------------------------------------------------

const PHONE = '+12025550142'
const device = () => newDevice(Date.now() - 60_000)!

test('the app gets its session as a token from the same two calls, and a browser still gets only a cookie', opts, async () => {
  const dev = device()
  assert.equal((await api('/api/auth/code', { body: { phone: PHONE, turnstile: 'ok' }, headers: { ...APP, 'x-impulse-device': dev } })).status, 200)
  const code = codesSent.at(-1)!.code
  const r = await api('/api/auth/verify', { body: { phone: PHONE, code, country: 'US', timeZone: 'America/Chicago' }, headers: { ...APP, 'x-impulse-device': dev } })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  assert.equal(r.headers.get('set-cookie'), null)
  assert.match(r.data.token, /^[A-Za-z0-9_-]{40,}$/)
  assert.deepEqual([r.data.isNew, r.data.needsProfile, r.data.status], [true, true, 'active'])
  assert.equal((await api('/api/me', { headers: bearer(r.data.token) })).status, 200)

  // The page: the token never reaches a script.
  await q(`UPDATE sign_in_codes SET sent_at = now() - interval '1 minute' WHERE phone = $1`, [PHONE])
  assert.equal((await api('/api/auth/code', { body: { phone: PHONE, turnstile: 'ok' }, headers: { cookie: `imp_d=${dev}` } })).status, 200)
  const page = await api('/api/auth/verify', { body: { phone: PHONE, code: codesSent.at(-1)!.code } })
  assert.equal(page.status, 200)
  assert.ok(cookieOf(page.headers))
  assert.equal('token' in page.data, false)
})

test('the app must pass the human check like any page', opts, async () => {
  config.turnstile.secret = 'secret'
  try {
    const r = await api('/api/auth/code', { body: { phone: PHONE, turnstile: 'robot' }, headers: { ...APP, 'x-impulse-device': device() } })
    assert.equal(r.status, 403)
    assert.equal(codesSent.length, 0)
  } finally {
    config.turnstile.secret = undefined
  }
})

test('the app is handed its device id in the answer, and it counts as the browser cookie does', opts, async () => {
  const c = await api('/api/config', { headers: APP })
  assert.equal(c.status, 200)
  assert.equal(c.headers.get('set-cookie'), null)
  assert.match(c.data.device, /^[\w-]+\.\d+\.[\w-]+$/)
  // A page is never shown the value: its cookie is kept from scripts.
  const page = await api('/api/config')
  assert.equal('device' in page.data, false)
  assert.match(page.headers.get('set-cookie') ?? '', /imp_d=/)
  // The app that already has one is not handed another.
  assert.equal('device' in (await api('/api/config', { headers: { ...APP, 'x-impulse-device': c.data.device } })).data, false)

  // With the limits on, a network gets one code an hour here for requests that name no device. One that names
  // its device is not counted among those.
  delete process.env.IMPULSE_LIMITS
  process.env.IMPULSE_API_PER_MINUTE = '100000'
  process.env.IMPULSE_CODES_WITHOUT_DEVICE_PER_HOUR = '1'
  const ask = (phone: string, dev?: string) => api('/api/auth/code', { body: { phone, turnstile: 'ok' }, headers: { ...APP, 'x-real-ip': '198.51.100.7', ...(dev ? { 'x-impulse-device': dev } : {}) } })
  assert.equal((await ask('+12025550143')).status, 200)
  assert.equal((await ask('+12025550144')).status, 429)
  assert.equal((await ask('+12025550145', device())).status, 200)
  // A made-up device is no device.
  assert.equal((await ask('+12025550146', 'abc.1.def')).status, 429)
})

test('the page that shows only the human check carries the site key and hands the answer to the app', opts, async () => {
  config.turnstile.siteKey = '0x4AAAAAAA-test'
  const r = await fetch(`${(await import('./helpers/acct-standins.ts')).base}/app/check`)
  const html = await r.text()
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-type') ?? '', /text\/html/)
  assert.ok(html.includes('0x4AAAAAAA-test'))
  assert.ok(html.includes('ReactNativeWebView'))
  assert.ok(html.includes('challenges.cloudflare.com/turnstile'))
  // The page says when the check's script never arrives, and when it is showing its box and waiting for a tap, so
  // the app can ask again in the first case and leave the person alone in the second.
  assert.ok(html.includes("onerror=\"tell({error:'unreachable'})\""))
  assert.ok(html.includes("'before-interactive-callback':function(){tell({asking:true})}"))
  // With no check set up (a developer's machine) the page says so at once, and the app goes on without a token.
  config.turnstile.siteKey = undefined
  const none = await (await fetch(`${(await import('./helpers/acct-standins.ts')).base}/app/check`)).text()
  assert.ok(!none.includes('challenges.cloudflare.com'))
  assert.ok(none.includes('ReactNativeWebView'))
})

// ---- Opening a page of the web, signed in ------------------------------------------------------------------

test("the app's own web view opens a page signed in for an hour, as a session that ends with the app's", opts, async () => {
  const { u, token } = await person()
  const r = await api('/api/session/web?to=%2Fs%2Fabc123', { headers: bearer(token) })
  assert.equal(r.status, 302)
  assert.equal(r.location, '/s/abc123')
  const set = r.headers.get('set-cookie') ?? ''
  assert.match(set, /imp_s=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600$/)
  const child = cookieOf(r.headers)!
  assert.notEqual(child, token)
  assert.equal((await api('/api/me', { cookie: `imp_s=${child}` })).status, 200)

  // It lasts the hour and no longer: use does not renew it, and the browser is handed no longer cookie.
  const [row] = await q<{ expires_at: Date; parent_id: string; method: string }>(`SELECT expires_at, parent_id, method FROM sessions WHERE id = $1`, [hashToken(child)])
  assert.deepEqual([row!.parent_id, row!.method], [hashToken(token), 'app'])
  assert.ok(Math.abs(row!.expires_at.getTime() - Date.now() - 3600_000) < 60_000)
  const later = new Date(Date.now() + 50 * 60_000)
  assert.equal((await session(child, later))?.renewed, false)
  assert.equal((await api('/api/me', { cookie: `imp_s=${child}` })).headers.get('set-cookie'), null)
  assert.equal(await session(child, new Date(Date.now() + 61 * 60_000)), undefined)

  // Signing out of the app ends the page's session with it.
  assert.equal(await sessions(u.id), 2)
  await api('/api/auth/signout', { body: {}, headers: bearer(token) })
  assert.equal(await sessions(u.id), 0)
  assert.equal((await api('/api/me', { cookie: `imp_s=${child}` })).status, 401)
})

test('only the bearer token opens a page this way, and only a page of this site', opts, async () => {
  const { u, token, cookie } = await person()
  // A cookie is what a browser sends by itself to any link it is led to: it opens nothing here.
  assert.equal((await api('/api/session/web?to=%2Fsettings', { cookie })).status, 401)
  assert.equal((await api('/api/session/web?to=%2Fsettings')).status, 401)
  for (const to of ['https://evil.example/', '//evil.example', '/\\evil.example', 'settings', '']) {
    assert.equal((await api(`/api/session/web?to=${encodeURIComponent(to)}`, { headers: bearer(token) })).status, 400, to)
  }
  assert.equal(await sessions(u.id), 1)
  // A page's session cannot make another: it is not the app.
  const r = await api('/api/session/web?to=%2Fsettings', { headers: bearer(token) })
  const child = cookieOf(r.headers)!
  assert.equal((await api('/api/session/web?to=%2Fsettings', { headers: bearer(child) })).status, 403)
  assert.equal((await api('/api/session/link', { body: { to: '/settings' }, headers: bearer(child) })).status, 403)
})

test("a link for the phone's own browser asks before it signs anyone in, and works once", opts, async () => {
  const { u, token } = await person({ name: 'Asha Rao', phone: '+12025550177' })
  const made = await api('/api/session/link', { body: { to: '/api/connect/google?back=%2Fconnected' }, headers: bearer(token) })
  assert.equal(made.status, 200, JSON.stringify(made.data))
  const url = new URL(made.data.url)
  assert.equal(url.origin + url.pathname, `${config.publicUrl.replace(/\/$/, '')}/api/session/open`)
  const path = url.pathname + url.search

  // Looking at the link signs no one in and uses nothing up: a browser, or a preview of the link, may ask twice.
  for (let i = 0; i < 2; i++) {
    const page = await api(path)
    assert.equal(page.status, 200)
    assert.equal(page.headers.get('set-cookie'), null)
    assert.ok(page.data.text.includes('Asha'), 'the account is named, so someone led here by another person sees whose it is')
    assert.ok(page.data.text.includes('0177') && !page.data.text.includes('2025550177'), 'by the end of its number only')
    assert.ok(/<form[^>]+method="post"/i.test(page.data.text))
  }
  assert.equal(await sessions(u.id), 1)

  // Saying yes signs this browser in for the hour and goes where the app asked.
  const t = url.searchParams.get('t')!
  const yes = await fetch(`${(await import('./helpers/acct-standins.ts')).base}/api/session/open`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ t }) })
  assert.equal(yes.status, 303)
  assert.equal(yes.headers.get('location'), '/api/connect/google?back=%2Fconnected')
  assert.match(yes.headers.get('set-cookie') ?? '', /imp_s=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600$/)
  const child = cookieOf(yes.headers)!
  assert.equal((await api('/api/me', { cookie: `imp_s=${child}` })).status, 200)

  // Once: the same link again signs no one in.
  const again = await fetch(`${(await import('./helpers/acct-standins.ts')).base}/api/session/open`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ t }) })
  assert.equal(again.status, 410)
  assert.equal(again.headers.get('set-cookie'), null)
  assert.equal((await api(path)).status, 410)
  assert.equal(await sessions(u.id), 2)
})

test('a browser already signed in as the same person goes straight on and keeps its own sign-in', opts, async () => {
  const { u, token } = await person()
  // Their browser has a sign-in of its own, made the usual way.
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '400 days' + interval '1 hour')`, [hashToken('tok-browser'), u.id])
  const made = await api('/api/session/link', { body: { to: '/settings/privacy' }, headers: bearer(token) })
  const url = new URL(made.data.url)
  const r = await api(url.pathname + url.search, { cookie: 'imp_s=tok-browser' })
  assert.equal(r.status, 302)
  assert.equal(r.location, '/settings/privacy')
  assert.equal(r.headers.get('set-cookie'), null, 'a 400 day sign-in is not swapped for an hour')
  assert.equal(await sessions(u.id), 2)
  // Used up all the same.
  assert.equal((await api(url.pathname + url.search)).status, 410)
})

test('a link is made only by the signed-in app, for a page of this site, lasts a minute, and only so many an hour', opts, async () => {
  const { token } = await person()
  assert.equal((await api('/api/session/link', { body: { to: '/settings' } })).status, 401)
  for (const to of ['https://evil.example/', '//evil.example', '', undefined]) assert.equal((await api('/api/session/link', { body: { to }, headers: bearer(token) })).status, 400, String(to))
  const made = await api('/api/session/link', { body: { to: '/settings' }, headers: bearer(token) })
  const url = new URL(made.data.url)
  const [l] = await q<{ expires_at: Date; purpose: string }>(`SELECT expires_at, purpose FROM secure_links WHERE id = $1`, [hashToken(url.searchParams.get('t')!)])
  assert.equal(l!.purpose, 'open')
  assert.ok(l!.expires_at.getTime() - Date.now() <= 60_000 && l!.expires_at.getTime() > Date.now())
  // It is not one of the secure forms: the form's own routes do not know it.
  assert.equal((await api(`/api/links/${url.searchParams.get('t')}`, { headers: bearer(token) })).status, 410)
  // Out of time.
  await q(`UPDATE secure_links SET expires_at = now() - interval '1 second' WHERE id = $1`, [hashToken(url.searchParams.get('t')!)])
  assert.equal((await api(url.pathname + url.search)).status, 410)

  delete process.env.IMPULSE_LIMITS
  process.env.IMPULSE_API_PER_MINUTE = '100000'
  process.env.IMPULSE_WEB_LINKS_PER_HOUR = '2'
  const other = await person()
  for (const want of [200, 200, 429]) assert.equal((await api('/api/session/link', { body: { to: '/settings' }, headers: bearer(other.token) })).status, want)
  // Counted by the person: someone else is not slowed.
  assert.equal((await api('/api/session/link', { body: { to: '/settings' }, headers: bearer(token) })).status, 200)
})

// ---- What tells Android the app and the site are one --------------------------------------------------------

test("the site names the app that may open its links, from the server's settings", opts, async () => {
  config.android.certs = ['AA:BB:CC', 'DD:EE:FF']
  config.android.appId = 'you.impulse.app'
  const r = await api('/.well-known/assetlinks.json')
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-type') ?? '', /application\/json/)
  assert.deepEqual(r.data, [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'you.impulse.app', sha256_cert_fingerprints: ['AA:BB:CC', 'DD:EE:FF'] } }])
  // No fingerprints set: no app is named, and the answer is still a list.
  config.android.certs = []
  assert.deepEqual((await api('/.well-known/assetlinks.json')).data, [])
})

test('the server says the oldest build of the app it still serves', opts, async () => {
  config.android.minBuild = 7
  const r = await api('/api/version')
  assert.equal(r.status, 200)
  assert.deepEqual(r.data.app, { android: { min: 7 } })
  assert.ok('build' in r.data)
})

// ---- Coming back from connecting an account ------------------------------------------------------------------

test('after connecting an account in the browser, a page says so and sends the person back to the app', opts, async () => {
  const { base } = await import('./helpers/acct-standins.ts')
  const page = async (q: string) => {
    const r = await fetch(`${base}/app/done${q}`)
    return { status: r.status, html: await r.text() }
  }
  const ok = await page('?connected=google')
  assert.equal(ok.status, 200)
  assert.ok(ok.html.includes('is connected'))
  assert.ok(/go back to (the )?Impulse/i.test(ok.html))
  // The service is named from the list of services, never from the address as written.
  const odd = await page('?connected=%3Cscript%3Ealert(1)%3C/script%3E')
  assert.ok(!odd.html.includes('<script>alert'))
  assert.ok(odd.html.includes('Your account is connected'))
  const failed = await page('?error=access_denied')
  assert.equal(failed.status, 200)
  assert.ok(failed.html.includes('did not connect'))
  assert.ok(!failed.html.includes('access_denied'), 'the provider’s own code is not shown')
  // Opened with nothing to say.
  assert.ok((await page('')).html.includes('go back to'))
})

// ---- Attaching from the app -------------------------------------------------------------------------------

test('the app puts a photo and a file up as raw bytes with its bearer token, and sends them in one message with a caption', opts, async () => {
  const { u, token } = await person({ name: 'Asha Rao' })
  // As the phone's own upload sends it: the bytes as the body, their length said up front, the type and the name
  // in headers, and the session as a bearer token. No cookie.
  const put = async (bytes: Uint8Array<ArrayBuffer>, type: string, name: string) => {
    const r = await fetch(base + '/api/chat/upload', { method: 'POST', headers: { ...APP, ...bearer(token), 'content-type': type, 'x-file-name': encodeURIComponent(name) }, body: bytes })
    return { status: r.status, data: (await r.json().catch(() => ({}))) as { key?: string; url?: string; error?: string } }
  }
  const photo = await put(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]), 'image/jpeg', 'holiday photo.jpg')
  assert.equal(photo.status, 200, JSON.stringify(photo.data))
  assert.match(photo.data.key!, new RegExp(`^inbound/${u.id}/[0-9a-f-]{36}\\.jpg$`))
  const paper = await put(new TextEncoder().encode('%PDF-1.7 made up'), 'application/pdf', 'tickets.pdf')
  assert.equal(paper.status, 200)

  const thumb = `data:image/jpeg;base64,${'A'.repeat(40)}`
  const id = '0f0e0d0c-0b0a-4908-8706-050403020100'
  const sent = await api('/api/chat/send', {
    headers: { ...APP, ...bearer(token) },
    body: { id, text: 'For the trip', files: [{ key: photo.data.key, mime: 'image/jpeg', name: 'holiday photo.jpg', size: 8, w: 1600, h: 1200, thumb }, { key: paper.data.key, mime: 'application/pdf', name: 'tickets.pdf', size: 16, doc: true }] },
  })
  assert.equal(sent.status, 200, JSON.stringify(sent.data))
  const items = (await api('/api/chat', { headers: { ...APP, ...bearer(token) } })).data.items as Array<{ cid?: string; text: string; files?: Array<{ url: string; mime: string; name?: string; w?: number; h?: number; thumb?: string; doc?: boolean }> }>
  const mine = items.find((i) => i.cid === id)!
  assert.equal(mine.text, 'For the trip', 'the words are the caption of the same message')
  assert.equal(mine.files!.length, 2)
  assert.deepEqual({ w: mine.files![0]!.w, h: mine.files![0]!.h, thumb: mine.files![0]!.thumb, doc: mine.files![0]!.doc }, { w: 1600, h: 1200, thumb, doc: undefined })
  assert.equal(mine.files![1]!.doc, true, 'what came from the file picker is drawn as a document')
  assert.equal(mine.files![1]!.name, 'tickets.pdf')

  // Without the token it is nobody's, and an empty file is not kept.
  const stranger = await fetch(base + '/api/chat/upload', { method: 'POST', headers: { ...APP, 'content-type': 'image/jpeg' }, body: new Uint8Array(4) })
  assert.equal(stranger.status, 401)
  assert.equal((await put(new Uint8Array(0), 'image/jpeg', 'empty.jpg')).status, 400)
})

// ---- Files Impulse made, opened inside the app ----------------------------------------------------------------

test("a file on Impulse's own files address opens inside the app signed in, and no other address does", opts, async () => {
  // In production a file's link is on its own address (files.impulse.you), not the app's. The app must know that
  // address to hold the page in its own web view, and the server sends the web view there with its hour of sign-in,
  // so a private file, which the files address hands back to the app's address, opens too.
  const { token } = await person()
  const file = 'https://files.example.test/ab12cd34-a-weekend-in-the-hills'
  process.env.FILES_URL = 'https://files.example.test'
  try {
    assert.equal((await api('/api/config', { headers: APP })).data.filesUrl, 'https://files.example.test')
    const r = await api(`/api/session/web?to=${encodeURIComponent(file)}`, { headers: bearer(token) })
    assert.equal(r.status, 302)
    assert.equal(r.headers.get('location'), file)
    assert.ok(cookieOf(r.headers), 'with the hour of sign-in for the page')
    // Only that address, exactly: not one that starts or ends like it, not it over plain http, not it as a user name.
    for (const to of ['https://files.example.test.evil.example/x', 'https://evil.example/https://files.example.test/x', 'http://files.example.test/x', 'https://files.example.test@evil.example/x', 'https://files.example.test:8443/x']) {
      assert.equal((await api(`/api/session/web?to=${encodeURIComponent(to)}`, { headers: bearer(token) })).status, 400, to)
    }
    // The link for the phone's own browser stays on this site.
    assert.equal((await api('/api/session/link', { body: { to: file }, headers: bearer(token) })).status, 400)
  } finally {
    delete process.env.FILES_URL
  }
  // With no files address set up, files are on this site and nothing off it opens.
  assert.equal((await api('/api/config', { headers: APP })).data.filesUrl, null)
  assert.equal((await api(`/api/session/web?to=${encodeURIComponent(file)}`, { headers: bearer(token) })).status, 400)
})
