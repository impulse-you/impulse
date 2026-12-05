// A link card whose site icon fails to load, then turns from the wide layout to the compact one once its square
// picture is measured (review of PR #243): the icon was taken out of the page by hand while React still drew it, and
// the change of layout then failed and showed "Something went wrong". The card is added to the newest message, with
// its picture held back a moment so the icon fails first.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1420, height: 910 } })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
const p = await ctx.newPage()
const square = Buffer.from(await p.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 120; const g = c.getContext('2d'); g.fillStyle = '#3a7'; g.fillRect(0, 0, 120, 120); return c.toDataURL('image/png').split(',')[1] }), 'base64')
const url = 'https://example.test/card-icon'
await p.route(/\/__check\/square\.png/, async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.fulfill({ status: 200, contentType: 'image/png', body: square }) })
await p.route(/\/__check\/icon\.png/, (r) => r.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' }))
await p.route(/\/api\/chat(\?|$)/, async (r) => {
  if (r.request().method() !== 'GET') return r.continue()
  const res = await r.fetch()
  const j = await res.json().catch(() => undefined)
  if (!j?.items) return r.fulfill({ response: res })
  j.items.push({ id: 'check-card-icon', at: new Date().toISOString(), from: 'impulse', channel: 'app', kind: 'text', text: `Have a look: ${url}`, link: url, preview: { url, title: 'A square picture', site: 'example.test', description: 'Its icon is missing.', image: `${CHAT_BASE}/__check/square.png`, icon: `${CHAT_BASE}/__check/icon.png` } })
  await r.fulfill({ response: res, json: j })
})
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
p.on('console', (m) => m.type() === 'error' && /removeChild|not a child/i.test(m.text()) && errors.push(m.text().split('\n')[0]))
await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(4000)
const card = p.locator(`a[href="${url}"]`).filter({ has: p.locator('img') })
console.log('the card turns compact with no error screen:', (await p.getByText('Something went wrong').count()) === 0 && errors.length === 0, errors.slice(0, 1).join(''))
console.log('the compact card is drawn, its picture at the left:', (await card.count()) === 1 && (await card.locator('img').first().evaluate((i) => Math.round(i.getBoundingClientRect().width)).catch(() => 0)) === 107)
await b.close()
