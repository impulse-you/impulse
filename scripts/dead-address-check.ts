// Live check: a browser whose usual address is dead is given a working one before it is handed over.
// Usage: node --env-file=.env scripts/dead-address-check.ts <session name known to be dead>
import { chromium } from 'playwright-core'
import { Sandbox } from 'e2b'
import { E2BMachines } from '../src/computer/e2b.ts'
import { proxyFor } from '../src/computer/egress.ts'
const dead = process.argv[2]!
const apiKey = process.env.E2B_API_KEY!
const warnings: string[] = []
// The person's usual session name is the dead one; a fresh address gets another name.
const m = new E2BMachines({ apiKey, warn: (w) => void warnings.push(w), egress: async (_id, fresh, country, anyNetwork) => proxyFor(dead, country ?? 'IN', undefined, fresh, anyNetwork) })
const t0 = Date.now()
const lease = await m.browser(`dead${Date.now()}`)
let ok = false
try {
  console.log(`leased in ${Math.round((Date.now() - t0) / 1000)} s; warnings: ${warnings.join(' | ') || 'none'}`)
  const b = await chromium.connectOverCDP(lease.cdp.wsEndpoint, { headers: lease.cdp.headers })
  const p = b.contexts()[0]!.pages().at(-1)!
  const sb = await Sandbox.connect(lease.sandboxId, { apiKey })
  const curl = async () => (await sb.commands.run('curl -s -m 15 -o /dev/null -w "%{http_code} %{time_total}s" https://ipinfo.io/json; true', { timeoutMs: 30_000 })).stdout
  console.log('curl just after the lease:', await curl())
  for (let i = 1; i <= 3; i++) {
    const t = Date.now()
    const err = await p.goto('https://ipinfo.io/json', { timeout: 60_000 }).then(() => '', (e) => (e as Error).message.split('\n')[0]!)
    console.log(`browser try ${i}: ${err || 'ok'} (${Date.now() - t} ms)`)
    if (!err) break
    console.log('  curl now:', await curl())
  }
  const j = JSON.parse(await p.locator('body').innerText())
  const r = await p.goto('https://www.zepto.com/', { waitUntil: 'domcontentloaded', timeout: 60_000 })
  // Zepto first answers with a short challenge page that reloads itself.
  await p.waitForFunction(() => /zepto/i.test(document.title), undefined, { timeout: 40_000 }).catch(() => {})
  console.log(`browser goes online from ${j.country} ${j.city} (${j.org}); zepto.com: ${r?.status()} "${await p.title()}"`)
  ok = j.country === 'IN' && warnings.some((w) => /is dead; taking a fresh one/.test(w)) && /Zepto/i.test(await p.title())
  await b.close()
} catch (e) { console.log('FAILED:', (e as Error).message.split('\n')[0]) } finally { await Sandbox.kill(lease.sandboxId, { apiKey }).catch(() => {}) }
console.log(ok ? 'PASS' : 'FAIL'); process.exit(ok ? 0 : 1)
