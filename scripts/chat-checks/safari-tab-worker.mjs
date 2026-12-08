// Safari on an iPhone, as a tab and not the app on the Home Screen: Impulse runs no service worker there, and removes
// one left from before (web/src/lib/phonecopy.ts workerHere). With one running, Safari stopped tinting its top and
// bottom bars to the theme as the phone switched (owner, 2026-12-08). The installed app keeps its own.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, devices } = require('playwright-core')
const base = CHAT_BASE
const b = await webkit.launch()
const ctx = await b.newContext({ ...devices['iPhone 15'], serviceWorkers: 'allow' })
await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: base, httpOnly: true, sameSite: 'Lax' }])
await ctx.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }))
const p = await ctx.newPage()
await p.goto(base + '/settings', { waitUntil: 'load' })
// One left from before this change.
await p.evaluate(() => navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(() => navigator.serviceWorker.ready))
const before = await p.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)
await p.reload({ waitUntil: 'load' })
await p.waitForTimeout(2500)
const after = await p.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)
console.log(`iPhone Safari tab: a worker left from before is removed, and none is started (${before} then ${after}):`, before === 1 && after === 0)
await b.close()
