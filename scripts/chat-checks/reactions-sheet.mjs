// Who reacted (issue #242, the owner's WhatsApp screenshot): a tap on a message's reaction pill opens a sheet with
// "N Reaction(s)", a button to add one, and the people with their emoji; the add button opens the emoji picker.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const OUT = process.env.CHAT_OUT ?? '/tmp'
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
for (const [name, engine, device, setup] of [['iPhone', webkit, devices['iPhone 15'], () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }], ['computer', chromium, { viewport: { width: 1440, height: 900 } }, null]]) {
  const b = await engine.launch()
  const ctx = await b.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch {} })
  if (setup) await ctx.addInitScript(setup)
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200)
  const pill = p.locator('button[aria-label^="Reactions:"]').last()
  await pill.scrollIntoViewIfNeeded(); await pill.click(); await p.waitForTimeout(500)
  const sheet = p.getByRole('dialog', { name: /Reactions?$/ })
  const open = await sheet.count()
  const heading = open ? await sheet.locator('h2').first().textContent() : ''
  const people = open ? await sheet.locator('li').count() : 0
  if (name === 'iPhone') await p.screenshot({ path: `${OUT}/reactions-sheet.png` })
  console.log(`${name}: a tap on the reaction pill opens who reacted ("${heading}", ${people} listed):`, open === 1 && /^\d+ Reactions?$/.test(heading ?? '') && people > 0)
  await sheet.getByRole('button', { name: 'Add a reaction' }).click(); await p.waitForTimeout(500)
  console.log(`${name}: its add button opens the emoji picker:`, (await p.getByRole('dialog', { name: /Message actions|React/ }).count()) === 1)
  await b.close()
}
