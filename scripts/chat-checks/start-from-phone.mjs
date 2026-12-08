// The installed app's start, kept on the phone by its service worker (web/public/sw.js): once the app has been
// opened, the next start draws its Chats list without waiting for the server (owner, 2026-12-08), and asks the server
// for the current list at once. Here the server's answer to the page is held back four seconds, as a slow phone
// network does (in Chromium: Playwright holds a request before WebKit's worker sees it, so on the iPhone engine the
// page is shown to come through the worker by its timing). Opening the sign-in page drops the kept start, so whoever
// signs in next never sees the list.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, webkit, devices } = require('playwright-core')
const base = CHAT_BASE
const say = (line, ok, detail) => console.log(`${line}:`, ok, detail === undefined ? '' : JSON.stringify(detail))

for (const [name, eng, dev] of [['iphone', webkit, devices['iPhone 15']], ['android', chromium, devices['Pixel 7']]]) {
  const b = await eng.launch()
  const ctx = await b.newContext({ ...dev, serviceWorkers: 'allow' })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { get: () => true })
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
  })
  const p = await ctx.newPage()
  await p.goto(base + '/chats', { waitUntil: 'load' })
  await p.waitForSelector('ul[data-ready] li', { timeout: 15000 })
  // The worker starts a moment after the page is up, then the page is opened once more under it, which keeps it.
  const worker = await p.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return 'none'
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(undefined), 8000))])
    return reg ? 'ready' : 'never ready'
  })
  if (worker !== 'ready') {
    say(`${name}: this engine runs the service worker`, false, { worker })
    await b.close()
    continue
  }
  await p.reload({ waitUntil: 'load' })
  await p.waitForTimeout(1500)
  const kept = await p.evaluate(async () => !!(await (await caches.open('impulse-pages-v1')).match('/chats')))
  say(`${name}: after a start, the list's page is kept on the phone`, kept)

  // Answered by the worker from the phone: the page starts arriving within milliseconds of being asked for.
  await p.reload({ waitUntil: 'load' })
  const nav = await p.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return { workerStart: Math.round(n.workerStart), responseStart: Math.round(n.responseStart - n.requestStart), controlled: !!navigator.serviceWorker.controller } })
  say(`${name}: the next start's page comes from the phone through the worker`, nav.controlled && nav.workerStart > 0 && nav.responseStart < 50, nav)
  // Playwright holds a request back before WebKit's worker sees it, so the slow server can be staged only in Chromium.
  if (name === 'iphone') {
    await p.goto(base + '/signin', { waitUntil: 'load' }).catch(() => {})
    await p.waitForTimeout(800)
    const gone = await p.evaluate(async () => !(await (await caches.open('impulse-pages-v1')).match('/chats')))
    say(`${name}: opening the sign-in page drops the kept list`, gone)
    await b.close()
    continue
  }
  // The server is slow now: its page comes four seconds late. The list must draw well before that.
  let served = 0
  await ctx.route((u) => u.pathname === '/chats', async (r) => { served++; await new Promise((x) => setTimeout(x, 4000)); await r.continue() })
  const asked = []
  p.on('request', (r) => { if (new URL(r.url()).pathname === '/api/chats') asked.push(Math.round(performance.now())) })
  const t0 = Date.now()
  await p.goto(base + '/chats', { waitUntil: 'commit' })
  await p.waitForSelector('ul[data-ready] li', { timeout: 15000 })
  const drawnIn = Date.now() - t0
  say(`${name}: with the server four seconds slow, the list draws from the phone in under 1.5 seconds (${drawnIn} ms)`, drawnIn < 1500)
  await p.waitForTimeout(800)
  say(`${name}: the list kept on the phone is asked for again at once`, asked.length >= 1, { asked: asked.length })
  await ctx.unroute((u) => u.pathname === '/chats')
  await p.waitForTimeout(4500)
  say(`${name}: the server was still asked for the page, to keep for the next start`, served >= 1, { served })

  // A tap at once on a kept start: the chat opens only once the server's list is in (held back 600 ms here), so the
  // list pictured under it for the swipe back is the current one.
  let listAt = 0
  // The kept page is made a few seconds old first: one just kept is read as fresh from the server.
  await p.waitForTimeout(6000)
  await ctx.route((u) => u.pathname === '/api/chats', async (r) => { await new Promise((x) => setTimeout(x, 600)); await r.continue(); listAt = Date.now() })
  await p.goto(base + '/chats', { waitUntil: 'commit' })
  await p.waitForSelector('ul[data-ready] li a', { timeout: 10000 })
  await p.evaluate(() => { window.__pushedAt = 0; const push = history.pushState.bind(history); history.pushState = (a, b2, c) => (window.__pushedAt ||= Date.now(), push(a, b2, c)) })
  const tapAt = Date.now()
  await p.locator('ul[data-ready] li a').first().click()
  await p.waitForFunction(() => window.__pushedAt > 0, null, { timeout: 5000 }).catch(() => {})
  const pushedAt = await p.evaluate(() => window.__pushedAt)
  await ctx.unroute((u) => u.pathname === '/api/chats')
  say(`${name}: a tap at once on a kept start opens the chat after the server's list is in, within a second`, listAt > 0 && pushedAt >= listAt && pushedAt - tapAt < 1500, { afterList: pushedAt - listAt, afterTap: pushedAt - tapAt })

  // A deploy behind a kept start, with the browser's copy of its files gone: the kept page's main script is no longer
  // on the server. The app must not stay blank: it drops the kept start and loads once from the server.
  let gone = 0
  await ctx.route((u) => /^\/assets\/index-[^/]+\.js$/.test(u.pathname), async (r) => { if (gone++ === 0) return r.fulfill({ status: 404, body: 'gone' }); return r.continue() })
  await p.goto(base + '/chats', { waitUntil: 'load' })
  const recovered = await p.waitForSelector('ul[data-ready] li', { timeout: 10000 }).then(() => true, () => false)
  await ctx.unroute((u) => /^\/assets\/index-[^/]+\.js$/.test(u.pathname))
  say(`${name}: with its build's main script gone, the kept start reloads once from the server and draws the list`, recovered && gone >= 2, { asked: gone })

  // Opening the sign-in page drops it: whoever signs in next must not see this list.
  await p.goto(base + '/signin', { waitUntil: 'load' }).catch(() => {})
  await p.waitForTimeout(800)
  const left = await p.evaluate(async () => !!(await (await caches.open('impulse-pages-v1')).match('/chats')))
  say(`${name}: opening the sign-in page drops the kept list`, !left)
  await b.close()
}
