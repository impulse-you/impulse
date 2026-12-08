// The app comes back into view while a chat is open (opened onto it from a notification's address, /chat). On the same build the list under the chat is asked for again,
// so what shows after Back is current. On an old build it loads the new one (lib/fresh.ts), and Back must then go to
// the Chats list once and leave it the next time, as before the reload. The reload used to put a second list under
// the chat, so the second Back stayed on the list. On an iPhone the list beneath is also drawn again by the new build
// before the chat goes over it, so the swipe back's picture of it is current.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, webkit, devices } = require('playwright-core')
const base = CHAT_BASE

for (const [name, eng, dev, ios] of [['iphone', webkit, devices['iPhone 15'], true], ['android', chromium, devices['Pixel 7'], false]]) {
  const b = await eng.launch()
  // The service worker is kept out: in WebKit, Playwright cannot stage an answer (the new build below) for a page a
  // worker controls. What the worker does around a reload is checked in start-from-phone.mjs and tests/sw-start.test.ts.
  const ctx = await b.newContext({ ...dev, serviceWorkers: 'block' })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript((ios) => {
    if (ios) { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }
    else Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    try { localStorage.setItem('impulse:push-asked', '1') } catch {}
    // Each page load counts itself, and notes the list as it was when the chat went over it.
    const n = Number(sessionStorage.getItem('check:loads') ?? 0) + 1
    sessionStorage.setItem('check:loads', String(n))
    window.__load = n
    const push = history.pushState.bind(history)
    history.pushState = (s, t, u) => {
      const ul = [...document.querySelectorAll('ul[aria-label="Chats"]')].find((x) => !x.closest('aside') && x.getBoundingClientRect().width > 0)
      window.__pictured ??= { load: n, rows: ul ? ul.querySelectorAll('li[data-id]').length : 0, at: location.pathname }
      return push(s, t, u)
    }
  }, ios)
  const p = await ctx.newPage()
  await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2500)
  const opened = new URL(p.url()).pathname
  const flip = () => p.evaluate(() => {
    for (const v of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })
      document.dispatchEvent(new Event('visibilitychange'))
    }
  })
  // A new build has gone out; the app is put away and brought back.
  await ctx.route('**/api/version', (r) => r.fulfill({ contentType: 'application/json', body: '{"build":"a-newer-build"}' }))
  await flip()
  await p.waitForFunction(() => window.__load > 1, null, { timeout: 15000 }).catch(() => {})
  await ctx.unroute('**/api/version')
  await p.waitForTimeout(3000)
  // Brought back again, now on the same build: the list under the chat is asked for again (the live stream opens again and says
  // "ready"), so what shows after Back is current. Its picture is not drawn again (see lib/back.ts reloadOverList).
  const asked = []
  const note = (r) => new URL(r.url()).pathname === '/api/chats' && asked.push(r.url())
  p.on('request', note)
  await flip(); await p.waitForTimeout(1500)
  p.off('request', note)
  console.log(`${name}: brought back into view, the list under the chat is asked for again (${asked.length}):`, asked.length > 0)
  const load = await p.evaluate(() => window.__load)
  const where = new URL(p.url()).pathname
  console.log(`${name}: the new build loaded (load ${load}) and is back on the chat (${where}):`, load > 1 && where === opened && opened.startsWith('/chat'))
  if (ios) {
    const pictured = await p.evaluate(() => window.__pictured)
    console.log(`${name}: the new build drew the list before putting the chat over it (${JSON.stringify(pictured)}):`, !!pictured && pictured.at === '/chats' && pictured.rows > 0)
  }
  // Back: the list. Back again: out of the app's steps (the page this browser opened on), not a second list.
  const backOnce = async () => {
    if (ios) await p.evaluate(() => history.back())
    else if (new URL(p.url()).pathname.startsWith('/chat/') || new URL(p.url()).pathname === '/chat') await p.keyboard.press('Escape')
    else await p.goBack({ timeout: 3000 }).catch(() => {})
    await p.waitForTimeout(1500)
    return p.url().startsWith(base) ? new URL(p.url()).pathname : p.url()
  }
  const first = await backOnce()
  // Android's Back from a chat opened straight onto: the close watcher; if the browser took it, it was a step back.
  const second = await (async () => {
    if (ios) return backOnce()
    await p.goBack({ timeout: 3000 }).catch(() => {}); await p.waitForTimeout(1500)
    return p.url().startsWith(base) ? new URL(p.url()).pathname : p.url()
  })()
  console.log(`${name}: Back goes to the list (${first}), and Back again leaves it (${second}):`, first === '/chats' && second !== '/chats')
  await ctx.close(); await b.close()
}
