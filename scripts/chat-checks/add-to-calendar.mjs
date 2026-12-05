// Add to calendar hands over the event's file, even when it is slow to come (review of PR #243, round 6: closing the
// sheet steps back in history, and on a slow answer that step cancelled the file's load, so nothing opened). A tap
// on an underlined time and on "Add to calendar", with the file held back 1.5 s: the file is handed over, its load
// finishing or turning into a download, on an iPhone and on Android.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
for (const [name, engine, device, setup] of [['iPhone', webkit, devices['iPhone 15'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }], ['Android', chromium, devices['Pixel 7'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' }); const real = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q)) }]]) {
  const b = await engine.launch()
  const ctx = await b.newContext({ ...device, acceptDownloads: true })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(setup)
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  const seen = []
  const ics = (r) => r.url().includes('/api/chat/event.ics')
  await p.route('**/api/chat/event.ics*', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue().catch(() => {}) })
  p.on('request', (r) => ics(r) && seen.push('asked'))
  p.on('requestfinished', (r) => ics(r) && seen.push('finished'))
  p.on('requestfailed', (r) => ics(r) && seen.push(`interrupted (${r.failure()?.errorText})`))
  p.on('download', () => seen.push('download'))
  const time = p.locator('[data-bubble] span[role="button"].underline', { hasText: '9:25' }).first()
  await time.scrollIntoViewIfNeeded(); await time.tap(); await p.waitForTimeout(600)
  const add = p.getByRole('dialog', { name: /9:25/ }).getByRole('button', { name: 'Add to calendar' })
  const offered = (await add.count()) === 1
  if (offered) await add.tap()
  await p.waitForTimeout(4000)
  // A page load that turns into a download is reported as an interrupted request by both browsers, just before the
  // download: so what tells a cancelled load from a handed-over file is whether the download (or the load) came.
  console.log(`${name}: a tap on "9:25" offers Add to calendar:`, offered)
  console.log(`${name}: its file, held back 1.5 s, is handed over (${seen.join(', ') || 'nothing'}):`, seen.includes('asked') && (seen.includes('download') || seen.includes('finished')))
  await p.unrouteAll({ behavior: 'ignoreErrors' })
  await b.close()
}
