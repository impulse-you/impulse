// Back from a chat to the Chats list, on an installed app just opened onto a chat (a notification's address, /chat;
// from its icon the app stays on the list): the list must show at once, whole and still,
// and be the same list an iPhone pictured under the chat for its swipe back. The owner saw the list flash as a swipe
// back ended (2026-12-05). The list drawn at launch came from last time's copy on the phone while the server's
// answer was on the way, so the iPhone's picture was out of date and the list changed as the swipe ended.
//
// Here last time's copy is made out of date on purpose (a group renamed in it), and the server's answer to the list
// is held back, as a slow phone network does. Every state of the page from the step back on is read: as the step
// happens (before anything else runs) and at every change to the page after it.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium, webkit, devices } = require('playwright-core')
const base = CHAT_BASE
const OLD = 'Old copy of the list'

for (const [name, eng, dev, ios] of [['iphone', webkit, devices['iPhone 15'], true], ['android', chromium, devices['Pixel 7'], false]]) {
  const b = await eng.launch()
  const ctx = await b.newContext({ ...dev })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(({ ios, OLD }) => {
    if (ios) { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }
    else Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
    try {
      localStorage.setItem('impulse:push-asked', '1')
      // Last time's copy of the list, out of date: every group in it has another name.
      if (localStorage.getItem('check:stale') === '1') {
        localStorage.removeItem('check:stale')
        const key = 'impulse:chat-cache:~list'
        const list = JSON.parse(localStorage.getItem(key))
        for (const c of list.chats) if (c.isGroup) c.name = OLD
        localStorage.setItem(key, JSON.stringify(list))
      }
    } catch {}
    // The list on screen as its own page (not the one kept beside a chat for a computer).
    const state = () => {
      const ul = [...document.querySelectorAll('ul[aria-label="Chats"]')].find((u) => !u.closest('aside') && u.getBoundingClientRect().width > 0)
      const rows = ul ? [...ul.querySelectorAll('li[data-id]')] : []
      let still = true
      for (let el = ul; el; el = el.parentElement) { const c = getComputedStyle(el); if (c.opacity !== '1' || c.transform !== 'none' || c.visibility !== 'visible') still = false }
      for (const li of rows) { const c = getComputedStyle(li); if (c.opacity !== '1' || c.transform !== 'none' || li.getAnimations().length) still = false }
      // The pictures on the rows (Impulse's face, a group's), and how many of them are drawn.
      const imgs = rows.flatMap((li) => [...li.querySelectorAll('img')])
      const pics = `${imgs.filter((i) => i.complete && i.naturalWidth > 0).length}/${imgs.length}`
      return { t: Math.round(performance.now() - (window.__back ?? 0)), path: location.pathname, rows: rows.map((li) => li.innerText.replace(/\s+/g, ' ').trim()), pics, still }
    }
    window.__state = state
    window.__states = []
    const push = history.pushState.bind(history)
    history.pushState = (s, t, u) => { if (!window.__picture) { const now = state(); window.__picture = now.rows; window.__pictured = now.pics } return push(s, t, u) }
    // From the step back: the page as the step happens, after everything that runs with it (the next task), and at
    // every change to the page.
    window.__watchBack = () => {
      window.__back = performance.now()
      const ch = new MessageChannel()
      ch.port1.onmessage = () => window.__states.push({ ...state(), at: 'next task' })
      ch.port2.postMessage(0)
      let queued = false
      new MutationObserver(() => { if (!queued) (queued = true), queueMicrotask(() => { queued = false; window.__states.push({ ...state(), at: 'change' }) }) }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true })
    }
    addEventListener('popstate', () => window.__watchBack(), { capture: true, once: true })
  }, { ios, OLD })
  // The server's list as it is now.
  const now = (await (await ctx.request.get(base + '/api/chats')).json()).chats
  // A first launch leaves its copy of the list on the phone, then the copy is made out of date.
  const first = await ctx.newPage()
  await first.goto(base + '/chat', { waitUntil: 'load' }); await first.waitForTimeout(2500)
  await first.evaluate(() => localStorage.setItem('check:stale', '1'))
  await first.close()
  const p = await ctx.newPage()
  // A slow network: the list's own answer comes long after the chat is open.
  await p.route('**/api/chats', async (r) => { await new Promise((res) => setTimeout(res, 6000)); await r.continue().catch(() => {}) })
  // The first open after a deploy: the pictures the rows show are fetched again, and take a while (the owner saw the
  // list flash on the first swipe back after a deploy, 2026-12-05: its picture of the list had none drawn yet).
  await p.route('**/brand/impulse-avatar-*', async (r) => { await new Promise((res) => setTimeout(res, 1500)); await r.continue().catch(() => {}) })
  await p.goto(base + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(2500)
  if (ios) {
    // The edge swipe: the phone slides the screen itself, then steps back.
    const touch = (type, x) => p.evaluate(({ type, x }) => { const e = new Event(type, { bubbles: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: 400, identifier: 7 }] }); window.dispatchEvent(e) }, { type, x })
    await touch('touchstart', 8); await touch('touchmove', 300); await touch('touchend', 300)
    await p.evaluate(() => history.back())
  } else {
    // Android opens straight on the chat; its Back (Escape in a test browser) is heard by the close watcher.
    await p.evaluate(() => window.__watchBack())
    await p.keyboard.press('Escape')
  }
  await p.waitForTimeout(2000)
  const { picture, pictured, states } = await p.evaluate(() => ({ picture: window.__picture, pictured: window.__pictured, states: window.__states }))
  const named = (rows) => rows.length === now.length && now.every((c, i) => rows[i]?.includes(c.name)) && !rows.some((r) => r.includes(OLD))
  // The list from the moment it shows: once there, every later state is the whole list, unmoved and unchanged.
  const from = states.findIndex((s) => s.rows.length)
  const shown = from < 0 ? [] : states.slice(from)
  const steady = shown.length > 0 && shown.every((s) => s.path === '/chats' && s.still && JSON.stringify(s.rows) === JSON.stringify(shown[0].rows))
  if (ios) {
    console.log(`${name}: the list pictured under the chat at launch is the server's current list, not last time's copy:`, !!picture && named(picture))
    const [drawn, all] = String(pictured).split('/').map(Number)
    console.log(`${name}: every picture on the rows is drawn in the list pictured under the chat (${pictured}):`, all > 0 && drawn === all)
    const next = states.find((s) => s.at === 'next task')
    console.log(`${name}: the whole list is drawn as the swipe back ends, before anything else runs (${next?.rows.length} rows, still ${next?.still}):`, !!next && next.rows.length === now.length && next.still)
    console.log(`${name}: after Back every state shows the same list as the picture, whole and still (${shown.length} states):`, steady && JSON.stringify(shown[0].rows) === JSON.stringify(picture))
  } else {
    console.log(`${name}: after Back the list is the server's current list, not last time's copy:`, shown.length > 0 && named(shown[0].rows))
    console.log(`${name}: after Back every state shows the same list, whole and still (${shown.length} states):`, steady)
  }
  await ctx.close(); await b.close()
}
