// The Phase 1 E2B spike. Answers, with timings, the questions the design
// rests on. Needs E2B_API_KEY and both templates built (npm run e2b:templates).
//
//   1. Does a new browser sandbox come up with Chrome answering DevTools
//      through the private host URL, and is it refused without the token?
//   2. How long do a profile export and a pause take, separately?
//   3. Does Chrome survive pause and resume with its tab intact?
//   4. Is the traffic token handed out again on a reconnect?
//   5. Do forks start with the primary's logins, and what do they inherit
//      (metadata, auto-pause)?
//   6. If the primary is lost, does a new one come back with the logins?
//   7. Is the sandbox timeout a deadline (so long tasks need keep-alives),
//      and do the keep-alives hold it open?
//
// Not covered: the cold-boot path for a snapshot E2B will not resume with
// memory. It cannot be produced on demand; unit tests cover the logic.
//
// Usage: npm run e2b:spike            (cleans up after itself)
//        npm run e2b:spike -- --keep  (leaves the sandboxes for inspection)
import { Sandbox } from 'e2b'
import { chromium } from 'playwright-core'
import { E2BMachines, MemoryProfileStore, MemorySandboxRegistry, type BrowserLease } from '../src/computer/e2b.ts'

const apiKey = process.env.E2B_API_KEY
if (!apiKey) {
  console.error('E2B_API_KEY is not set. Put it in .env (see .env.example).')
  process.exit(1)
}
const keep = process.argv.includes('--keep')
const userId = `spike-${Date.now().toString(36)}`
const users = [userId, `${userId}-t`, `${userId}-u`]
const registry = new MemorySandboxRegistry()
const profiles = new MemoryProfileStore()
const machines = new E2BMachines({ apiKey, registry, profiles })
const rows: Array<[string, string]> = []
const timed = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  const t0 = performance.now()
  const out = await fn()
  rows.push([label, `${Math.round(performance.now() - t0)} ms`])
  return out
}
const created = new Set<string>()
const COOKIE = 'impulse_spike'

async function cookieIn(lease: BrowserLease): Promise<boolean> {
  const b = await chromium.connectOverCDP(lease.cdp.wsEndpoint, { headers: lease.cdp.headers })
  const cookies = await b.contexts()[0]!.cookies('https://example.com')
  await b.close()
  return cookies.some((c) => c.name === COOKIE && c.value === userId)
}

try {
  // 1. create + DevTools through the secured host
  const lease = await timed('create browser sandbox + DevTools reachable', () => machines.browser(userId))
  created.add(lease.sandboxId)
  const browser = await timed('Playwright connect over DevTools', () =>
    chromium.connectOverCDP(lease.cdp.wsEndpoint, { headers: lease.cdp.headers }),
  )
  const ctx = browser.contexts()[0]!
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  await timed('load example.com', () => page.goto('https://example.com'))
  await ctx.addCookies([{ name: COOKIE, value: userId, domain: 'example.com', path: '/', expires: Date.now() / 1000 + 86_400 }])
  rows.push(['page title', await page.title()])
  rows.push(['navigator.webdriver', String(await page.evaluate(() => navigator.webdriver))])
  await browser.close()
  const raw = await Sandbox.connect(lease.sandboxId, { apiKey })
  const open = await fetch(`https://${raw.getHost(9222)}/json/version`).then((r) => r.status, () => 'network error')
  rows.push(['DevTools without the token', `${open} (expect 401/403)`])
  rows.push(['traffic token returned by connect', raw.trafficAccessToken ? 'yes' : 'no (the registry is required)'])
  const info = await raw.getInfo()
  rows.push(['size', `${info.cpuCount} vCPU / ${info.memoryMB} MB`])

  // 2. export and pause, timed apart (release skips its own export: one was just made)
  await timed('profile export', () => machines.exportProfile(userId, raw as never, { force: true }))
  rows.push(['profile archive size', `${Math.round(((await profiles.get(userId))!.data.byteLength / 1024))} KiB`])
  await timed('pause (memory kept)', () => lease.release())

  // 3. resume, same tab
  const again = await timed('resume + DevTools reachable', () => machines.browser(userId))
  const b2 = await chromium.connectOverCDP(again.cdp.wsEndpoint, { headers: again.cdp.headers })
  const urls = b2.contexts()[0]!.pages().map((p) => p.url())
  await b2.close()
  rows.push(['Chrome survived the pause', urls.some((u) => u.includes('example.com')) ? 'yes' : `NO (${urls.join(', ')})`])

  // 5. forks: logins, and what they inherit
  const forks = await timed('fork 2 browsers', () => machines.forkBrowsers(userId, 2))
  for (const f of forks) created.add(f.sandboxId)
  rows.push(['fork has the primary’s cookie', (await cookieIn(forks[0]!)) ? 'yes' : 'NO'])
  const forkInfo = await Sandbox.getInfo(forks[0]!.sandboxId, { apiKey })
  rows.push(['fork metadata', JSON.stringify(forkInfo.metadata)])
  rows.push(['fork lifecycle', JSON.stringify(forkInfo.lifecycle)])
  await timed('release 2 forks (kill)', () => Promise.all(forks.map((f) => f.release())).then(() => undefined))
  await again.release()

  // 6. lose the primary; the next lease must come back logged in
  await Sandbox.kill(again.sandboxId, { apiKey })
  const reborn = await timed('replace a lost primary + restore profile', () => machines.browser(userId))
  created.add(reborn.sandboxId)
  rows.push(['new sandbox, not the dead one', reborn.sandboxId !== again.sandboxId ? 'yes' : 'NO (idempotency replayed the dead one)'])
  rows.push(['logins restored after loss', (await cookieIn(reborn)) ? 'yes' : 'NO'])
  await reborn.release()

  // 7. timeout is a deadline; keep-alive holds it open
  const short = new E2BMachines({ apiKey, idleMs: 20_000, keepAliveMs: 5_000 })
  const held = await short.browser(users[1]!)
  created.add(held.sandboxId)
  await new Promise((r) => setTimeout(r, 45_000))
  const heldState = (await Sandbox.getInfo(held.sandboxId, { apiKey })).state
  rows.push(['held lease after 45 s with a 20 s timeout', heldState === 'running' ? 'running (keep-alive works)' : `${heldState} (KEEP-ALIVE FAILED)`])
  await held.release()
  const bare = await short.ensure(users[2]!, 'computer')
  created.add(bare.sandboxId)
  await new Promise((r) => setTimeout(r, 35_000))
  rows.push(['unheld sandbox after 35 s with a 20 s timeout', (await Sandbox.getInfo(bare.sandboxId, { apiKey })).state])
} catch (err) {
  rows.push(['FAILED', err instanceof Error ? (err.stack ?? err.message) : String(err)])
  process.exitCode = 1
} finally {
  if (!keep) {
    for (const u of users) {
      const page = Sandbox.list({ apiKey, query: { metadata: { app: 'impulse', userId: u } } })
      for (const s of await page.nextItems()) created.add(s.sandboxId)
    }
    for (const id of created) await Sandbox.kill(id, { apiKey }).catch(() => {})
  }
  const w = Math.max(...rows.map(([k]) => k.length))
  console.log('\n| What | Result |\n|---|---|')
  for (const [k, v] of rows) console.log(`| ${k.padEnd(w)} | ${v} |`)
}
