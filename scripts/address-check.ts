// Live check of where a person's cloud browser goes online from, against E2B and the proxy provider.
// One run covers: no leak around the proxy on repeat visits, a fresh address in the same country, a move to
// each of several countries, a bad country code, a resumed task staying abroad, a new task (from a new
// process) starting back home, a second task alongside one that is abroad, and a brand-new browser getting
// its saved sign-ins back. A sign-in cookie must survive all of it.
// Usage: node --env-file=.env scripts/address-check.ts [home country] [countries to visit, comma separated]
// Takes about five minutes and a few cents.
import { chromium, type Browser } from 'playwright-core'
import { Sandbox } from 'e2b'
import { E2BMachines, MemoryProfileStore, MemorySandboxRegistry, type BrowserLease } from '../src/computer/e2b.ts'
import { proxyFor } from '../src/computer/egress.ts'

const home = (process.argv[2] ?? 'IN').toUpperCase()
const visit = (process.argv[3] ?? 'US,GB,DE,AE,JP,BR,SG,AU').toUpperCase().split(',').filter((c) => c !== home)
const apiKey = process.env.E2B_API_KEY!
const uid = `addr${Date.now()}`
const registry = new MemorySandboxRegistry()
const profiles = new MemoryProfileStore()
const warnings: string[] = []
// A "process": what a deploy replaces. All of them share what the database and file store hold.
const process_ = () => new E2BMachines({ apiKey, registry, profiles, profileEveryMs: 0, warn: (m, e) => void warnings.push(`${m}: ${e instanceof Error ? e.message : e}`), egress: async (id, fresh, country, anyNetwork) => proxyFor(id, country ?? home, undefined, fresh, anyNetwork) })
const results: Array<[string, boolean, string]> = []
const note = (name: string, ok: boolean, detail = '') => { results.push([name, ok, detail]); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`) }

async function look(lease: BrowserLease) {
  const b: Browser = await chromium.connectOverCDP(lease.cdp.wsEndpoint, { headers: lease.cdp.headers, timeout: 60_000 })
  const ctx = b.contexts()[0]!
  const p = ctx.pages().at(-1) ?? (await ctx.newPage())
  const where = async () => {
    for (let i = 0; i < 2; i++) {
      try { await p.goto('https://ipinfo.io/json', { timeout: 45_000 }); const j = JSON.parse(await p.locator('body').innerText()); return { country: String(j.country), text: `${j.country} ${j.city} (${String(j.org).replace(/^AS\d+ /, '')})` } } catch (e) { if (i) return { country: '?', text: (e as Error).message.split('\n')[0]! } }
    }
    return { country: '?', text: '?' }
  }
  const cookie = async () => (await ctx.cookies('https://ipinfo.io')).some((c) => c.name === 'signin' && c.value === uid)
  return { b, ctx, where, cookie }
}

const sandboxes = new Set<string>()
try {
  // 1. A new browser, in the home country; repeat visits must not slip around the proxy.
  let m = process_()
  let lease = await m.browser(uid); sandboxes.add(lease.sandboxId)
  let v = await look(lease)
  const first = await v.where()
  const repeats = [await v.where(), await v.where(), await v.where()]
  note(`starts in ${home}`, first.country === home && lease.country === home, first.text)
  note('repeat visits stay on the proxy', repeats.every((r) => r.country === home), repeats.map((r) => r.text).join(' | '))
  await v.ctx.addCookies([{ name: 'signin', value: uid, domain: 'ipinfo.io', path: '/', expires: Math.floor(Date.now() / 1000) + 86400 }])
  await v.b.close()

  // 2. A fresh address in the same country.
  let move = await lease.freshAddress()
  v = await look(lease)
  let now = await v.where()
  note('fresh address, same country', move.moved && now.country === home && (await v.cookie()), `${now.text}; sign-in kept: ${await v.cookie()}`)
  await v.b.close()

  // 3. Not a country: the browser stays online where it was.
  move = await lease.freshAddress('ZZ')
  v = await look(lease); now = await v.where()
  note('a bad country code changes nothing', !move.moved && now.country === home, `${move.why}; still ${now.text}`)
  await v.b.close()

  // 4. Each country in turn.
  for (const c of visit) {
    const t = Date.now()
    move = await lease.freshAddress(c)
    v = await look(lease); now = await v.where(); const again = await v.where()
    note(`moves to ${c}`, move.moved && now.country === c && again.country === c && (await v.cookie()), `${now.text}; ${Math.round((Date.now() - t) / 1000)} s; sign-in kept: ${await v.cookie()}`)
    await v.b.close()
  }
  const last = visit.at(-1)!
  await lease.release()

  // 5. The task paused abroad and is resumed after a deploy: still there.
  m = process_()
  lease = await m.browser(uid, { keepCountry: true })
  v = await look(lease); now = await v.where()
  note(`a resumed task is still in ${last}`, lease.country === last && now.country === last && (await v.cookie()), now.text)
  await v.b.close()

  // 6. A second task alongside it starts at home; the first is not disturbed.
  const [fork] = await m.forkBrowsers(uid, 1); sandboxes.add(fork!.sandboxId)
  const fv = await look(fork!); const fnow = await fv.where(); const fcookie = await fv.cookie()
  await fv.b.close(); await fork!.release()
  v = await look(lease); now = await v.where(); await v.b.close()
  note(`a second task alongside starts in ${home}`, fnow.country === home && fcookie && now.country === last, `second: ${fnow.text}; first still: ${now.text}`)
  await lease.release()

  // 7. A new task, after another deploy: back home.
  m = process_()
  lease = await m.browser(uid)
  v = await look(lease); now = await v.where()
  note(`a new task starts back in ${home}`, lease.country === home && now.country === home && (await v.cookie()), now.text)
  await v.b.close()
  await lease.release() // exports the profile

  // 8. The sandbox is lost; a brand-new browser gets the saved sign-ins back.
  await Sandbox.kill(lease.sandboxId, { apiKey })
  m = process_()
  lease = await m.browser(uid); sandboxes.add(lease.sandboxId)
  v = await look(lease); now = await v.where()
  note('a brand-new browser has the saved sign-in', now.country === home && (await v.cookie()), `${now.text}; sign-in kept: ${await v.cookie()}`)
  await v.b.close()
  await lease.release()
} catch (e) {
  note('the run completed', false, (e as Error).message.split('\n')[0]!)
} finally {
  for (const id of sandboxes) await Sandbox.kill(id, { apiKey }).catch(() => {})
}
if (warnings.length) console.log('warnings:', warnings.join(' | ').slice(0, 600))
const failed = results.filter((r) => !r[1])
console.log(failed.length ? `FAIL: ${failed.length} of ${results.length}` : `PASS: all ${results.length}`)
process.exit(failed.length ? 1 : 0)
