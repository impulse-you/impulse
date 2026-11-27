// Live check: a cloud browser stays on its Indian address on every visit (no HTTP/3 around the proxy),
// moves to a fresh Indian address, and to another country, and keeps its cookies.
// Usage: node --env-file=.env scripts/address-check.ts
import { chromium } from 'playwright-core'
import { Sandbox } from 'e2b'
import { E2BMachines } from '../src/computer/e2b.ts'
import { proxyFor } from '../src/computer/egress.ts'

const m = new E2BMachines({ apiKey: process.env.E2B_API_KEY!, egress: async (id, fresh, country) => proxyFor(id, country ?? 'IN', undefined, fresh) })
const lease = await m.browser(`addr${Date.now()}`)
let b = await chromium.connectOverCDP(lease.cdp.wsEndpoint, { headers: lease.cdp.headers })
let ctx = b.contexts()[0] ?? (await b.newContext())
let p = ctx.pages().at(-1) ?? (await ctx.newPage())
const where = async () => {
  await p.goto('https://ipinfo.io/json', { timeout: 60_000 })
  const j = JSON.parse(await p.locator('body').innerText())
  return `${j.ip} ${j.country} ${j.city} (${j.org})`
}
let ok = false
try {
  const before = await where()
  const repeats: string[] = []
  for (let i = 2; i <= 4; i++) repeats.push(await where())
  console.log(`visits 2-4: ${repeats.join(' | ')}`)
  // A sign-in cookie: persistent, as real ones are.
  await ctx.addCookies([{ name: 'kept', value: 'yes', domain: 'ipinfo.io', path: '/', expires: Math.floor(Date.now() / 1000) + 86400 }])
  await new Promise((r) => setTimeout(r, 2000))
  await b.close().catch(() => {})
  const moved = await lease.freshAddress()
  b = await chromium.connectOverCDP(lease.cdp.wsEndpoint, { headers: lease.cdp.headers })
  ctx = b.contexts()[0] ?? (await b.newContext())
  p = ctx.pages().at(-1) ?? (await ctx.newPage())
  const after = await where()
  const kept = (await ctx.cookies('https://ipinfo.io')).some((c) => c.name === 'kept')
  console.log(`before: ${before}\nmoved: ${moved}\nafter:  ${after}\ncookie kept: ${kept}`)
  const again = await where()
  console.log(`after, again: ${again}`)
  // A site that serves another country: the browser goes online from there.
  await b.close().catch(() => {})
  const abroad = await lease.freshAddress('US')
  b = await chromium.connectOverCDP(lease.cdp.wsEndpoint, { headers: lease.cdp.headers })
  ctx = b.contexts()[0] ?? (await b.newContext())
  p = ctx.pages().at(-1) ?? (await ctx.newPage())
  const us = await where()
  const keptAbroad = (await ctx.cookies('https://ipinfo.io')).some((c) => c.name === 'kept')
  console.log(`moved to US: ${abroad} ${us}, cookie kept: ${keptAbroad}`)
  ok = moved && repeats.every((r) => r === before) && before.split(' ')[0] !== after.split(' ')[0] && after.includes(' IN ') && again === after && kept && abroad && us.includes(' US ') && keptAbroad
} catch (e) {
  console.log('FAILED:', (e as Error).message.split('\n')[0])
} finally {
  await b.close().catch(() => {})
  await Sandbox.kill(lease.sandboxId, { apiKey: process.env.E2B_API_KEY })
}
console.log(ok ? 'PASS' : 'FAIL')
process.exit(ok ? 0 : 1)
