// The Phase 1 E2B spike. Answers, with timings, the questions the design
// rests on. Needs E2B_API_KEY and both templates built (npm run e2b:templates).
//
//   1. Does a new browser sandbox come up with Chrome answering DevTools
//      through the private host URL?
//   2. Does Chrome survive pause and resume with its tab intact, and how long
//      do pause and resume take?
//   3. Is the traffic token still handed out on a reconnect?
//   4. Do forks start with the primary's logins (cookies)?
//   5. Is the sandbox timeout a deadline (so a long task needs keep-alives),
//      and do the keep-alives hold it open?
//   6. How big is an exported Chrome profile, and how long does it take?
//
// Usage: npm run e2b:spike            (cleans up after itself)
//        npm run e2b:spike -- --keep  (leaves the sandboxes for inspection)
import { Sandbox } from 'e2b'
import { chromium } from 'playwright-core'
import { E2BMachines } from '../src/computer/e2b.ts'

const apiKey = process.env.E2B_API_KEY
if (!apiKey) {
  console.error('E2B_API_KEY is not set. Put it in .env (see .env.example).')
  process.exit(1)
}
const keep = process.argv.includes('--keep')
const userId = `spike-${Date.now().toString(36)}`
const machines = new E2BMachines({ apiKey })
const rows: Array<[string, string]> = []
const timed = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  const t0 = performance.now()
  const out = await fn()
  rows.push([label, `${Math.round(performance.now() - t0)} ms`])
  return out
}
const created: string[] = []

try {
  // 1. create + DevTools through the secured host
  const lease = await timed('create browser sandbox + DevTools reachable', () => machines.browser(userId))
  created.push(lease.sandboxId)
  const browser = await timed('Playwright connect over DevTools', () =>
    chromium.connectOverCDP(lease.cdp.wsEndpoint, { headers: lease.cdp.headers }),
  )
  const ctx = browser.contexts()[0]!
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  await timed('load example.com', () => page.goto('https://example.com'))
  await ctx.addCookies([{ name: 'impulse_spike', value: userId, domain: 'example.com', path: '/', expires: Date.now() / 1000 + 86_400 }])
  rows.push(['page title', await page.title()])
  rows.push(['user agent', await page.evaluate(() => navigator.userAgent)])
  rows.push(['navigator.webdriver', String(await page.evaluate(() => navigator.webdriver))])
  await browser.close()

  // 2. pause, resume, same tab
  await timed('pause (memory kept)', () => lease.release())
  const again = await timed('resume + DevTools reachable', () => machines.browser(userId))
  const b2 = await chromium.connectOverCDP(again.cdp.wsEndpoint, { headers: again.cdp.headers })
  const urls = b2.contexts()[0]!.pages().map((p) => p.url())
  rows.push(['tabs after resume', urls.join(', ')])
  rows.push(['Chrome survived the pause', urls.some((u) => u.includes('example.com')) ? 'yes' : 'NO'])
  await b2.close()

  // 3. token on reconnect
  const raw = await Sandbox.connect(again.sandboxId, { apiKey })
  rows.push(['traffic token returned by connect', raw.trafficAccessToken ? 'yes' : 'no (the token store is required)'])
  const info = await raw.getInfo()
  rows.push(['size', `${info.cpuCount} vCPU / ${info.memoryMB} MB`])
  rows.push(['public traffic allowed', String(info.network?.allowPublicTraffic)])
  const open = await fetch(`https://${raw.getHost(9222)}/json/version`).then((r) => r.status, () => 'network error')
  rows.push(['DevTools without the token', String(open)])

  // 4. forks carry the logins
  const forks = await timed('fork 2 browsers', () => machines.forkBrowsers(userId, 2))
  for (const f of forks) created.push(f.sandboxId)
  const fb = await chromium.connectOverCDP(forks[0]!.cdp.wsEndpoint, { headers: forks[0]!.cdp.headers })
  const cookies = await fb.contexts()[0]!.cookies('https://example.com')
  rows.push(['fork has the primary’s cookie', cookies.some((c) => c.name === 'impulse_spike' && c.value === userId) ? 'yes' : 'NO'])
  await fb.close()
  await timed('release 2 forks (kill)', () => Promise.all(forks.map((f) => f.release())).then(() => undefined))

  // 6. profile export size and time
  const primary = await Sandbox.connect(again.sandboxId, { apiKey })
  const before = Date.now()
  await machines.exportProfile(userId, primary as never, { force: true })
  rows.push(['profile export', `${Date.now() - before} ms`])
  const lsz = await primary.commands.run(`du -sh /home/user/.config/impulse/chrome | cut -f1`)
  rows.push(['profile on disk', lsz.stdout.trim()])
  await again.release()

  // 5. timeout is a deadline; keep-alive holds it open
  const shortUser = `${userId}-t`
  const short = new E2BMachines({ apiKey, idleMs: 20_000, keepAliveMs: 5_000 })
  const held = await short.browser(shortUser)
  created.push(held.sandboxId)
  await new Promise((r) => setTimeout(r, 45_000))
  const heldInfo = await Sandbox.getInfo(held.sandboxId, { apiKey })
  rows.push(['held lease after 45 s with a 20 s timeout', heldInfo.state === 'running' ? 'running (keep-alive works)' : `${heldInfo.state} (KEEP-ALIVE FAILED)`])
  await held.release()
  const bare = await short.ensure(`${shortUser}2`, 'computer')
  created.push(bare.sandboxId)
  await new Promise((r) => setTimeout(r, 35_000))
  const bareInfo = await Sandbox.getInfo(bare.sandboxId, { apiKey })
  rows.push(['unheld sandbox after 35 s with a 20 s timeout', bareInfo.state])
} catch (err) {
  rows.push(['FAILED', err instanceof Error ? (err.stack ?? err.message) : String(err)])
  process.exitCode = 1
} finally {
  if (!keep) {
    for (const u of [userId, `${userId}-t`, `${userId}-t2`]) {
      const page = Sandbox.list({ apiKey, query: { metadata: { app: 'impulse', userId: u } } })
      for (const s of await page.nextItems()) await Sandbox.kill(s.sandboxId, { apiKey }).catch(() => {})
    }
    for (const id of created) await Sandbox.kill(id, { apiKey }).catch(() => {})
  }
  const w = Math.max(...rows.map(([k]) => k.length))
  console.log('\n| What | Result |\n|---|---|')
  for (const [k, v] of rows) console.log(`| ${k.padEnd(w)} | ${v} |`)
}
