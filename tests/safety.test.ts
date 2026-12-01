import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, type Browser, type Page } from 'playwright-core'
import { siteMatches } from '../src/safety/monitor.ts'
import { browserTools, type BrowserSession } from '../src/agent/browser.ts'
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { vault } from '../src/vault/vault.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p))
let browser: Browser | undefined
let page: Page
before(async () => {
  setKek(new LocalKek())
  if (!exe) return
  browser = await chromium.launch({ executablePath: exe })
  page = await browser.newPage()
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  await browser?.close()
  setKek(undefined)
  if (hasDb) await closeDb()
})

test('logins only go to their own sites', () => {
  assert.equal(siteMatches('https://www.blinkit.com/login', ['blinkit.com']), true)
  assert.equal(siteMatches('https://blinkit.com', ['blinkit.com']), true)
  assert.equal(siteMatches('https://blinkit.com.evil.io/login', ['blinkit.com']), false)
  assert.equal(siteMatches('https://my-blinkit.com', ['blinkit.com']), false)
})

test('the vault refuses to fill a login into a look-alike page (R15)', { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }, async () => {
  const u = await users.create('+15550005000', { status: 'active', agentEmail: 'safe01@mail.impulse.you' })
  const item = await vault.add(u.id, 'login', 'Blinkit', { username: 'me', password: 'pw-123456' }, ['blinkit.com'])
  await assert.rejects(vault.reveal(u.id, item.id, 'password', 'https://blinkit-secure-login.com/'), /fake sign-in page/)
  assert.equal(await vault.reveal(u.id, item.id, 'password', 'https://www.blinkit.com/login'), 'pw-123456')
})

test('a page that fails at the network level is tried once more after the address is checked', { skip: exe ? false : 'no local Chromium' }, async () => {
  const { NETWORK_ERROR } = await import('../src/agent/browser.ts')
  for (const e of ['net::ERR_TIMED_OUT at https://x', 'net::ERR_CONNECTION_CLOSED', 'net::ERR_TUNNEL_CONNECTION_FAILED', 'net::ERR_PROXY_CONNECTION_FAILED']) assert.match(e, NETWORK_ERROR)
  // Names are looked up through the address as well, so a lookup that fails counts as the address failing.
  for (const e of ['net::ERR_NAME_NOT_RESOLVED', 'net::ERR_DNS_TIMED_OUT']) assert.match(e, NETWORK_ERROR)
  for (const e of ['net::ERR_ABORTED', 'Timeout 45000ms exceeded', 'net::ERR_CERT_DATE_INVALID']) assert.doesNotMatch(e, NETWORK_ERROR)
  const bound = (t: object, k: string | symbol) => { const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v }
  // A page stand-in whose first load dies as a dead proxy does, and whose second works.
  let loads = 0
  let checks = 0
  await page.setContent('<h1>Shop</h1>')
  const flaky = new Proxy(page, { get: (t, k) => (k === 'goto' ? async () => { if (++loads === 1) throw new Error('page.goto: net::ERR_CONNECTION_CLOSED at https://shop.example/'); return null } : bound(t, k)) })
  const session: BrowserSession = { page: async () => flaky, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true, checkAddress: async () => (checks++, true) }
  const tools = Object.fromEntries(browserTools(session, { userId: 'u' }).map((t) => [t.name, t]))
  assert.match(String(await tools.browser_open!.run({ url: 'https://shop.example/' })), /Shop/)
  assert.deepEqual([loads, checks], [2, 1])
  // An address that answers the check but still cannot load the page (slow, half-working): a fresh one is
  // taken, and the page is tried a third time.
  let tries = 0
  let fresh = 0
  const slow = new Proxy(page, { get: (t, k) => (k === 'goto' ? async () => { if (++tries < 3) throw new Error('page.goto: net::ERR_TIMED_OUT at https://shop.example/'); return null } : bound(t, k)) })
  const tools3 = Object.fromEntries(browserTools({ ...session, page: async () => slow, checkAddress: async () => false, freshAddress: async () => (fresh++, { moved: true, country: 'BR' }) }, { userId: 'u' }).map((t) => [t.name, t]))
  assert.match(String(await tools3.browser_open!.run({ url: 'https://shop.example/' })), /Shop/)
  assert.deepEqual([tries, fresh], [3, 1])
  // A site's own failure is not retried, and the address is left alone.
  const down = new Proxy(page, { get: (t, k) => (k === 'goto' ? async () => { throw new Error('page.goto: net::ERR_CERT_DATE_INVALID at https://nope.example/') } : bound(t, k)) })
  const tools2 = Object.fromEntries(browserTools({ ...session, page: async () => down }, { userId: 'u' }).map((t) => [t.name, t]))
  await assert.rejects(tools2.browser_open!.run({ url: 'https://nope.example/' }), /ERR_CERT_DATE_INVALID/)
  assert.equal(checks, 1)
  // A browser with no way online at all: the task is told so at once, whose fault it is and to stop, before
  // any page is tried.
  let opened = 0
  const never = new Proxy(page, { get: (t, k) => (k === 'goto' ? async () => { opened++; throw new Error('page.goto: net::ERR_NAME_NOT_RESOLVED at https://shop.example/') } : bound(t, k)) })
  const off = Object.fromEntries(browserTools({ ...session, page: async () => never, offline: () => true }, { userId: 'u' }).map((t) => [t.name, t]))
  await assert.rejects(off.browser_open!.run({ url: 'https://shop.example/' }), /^Error: OFFLINE: Impulse's browser cannot get online at all right now\. The fault is on Impulse's side.*Do not suggest another site or app\.$/)
  assert.equal(opened, 0)
  // It went offline while the task was working: the first failed load finds out, and nothing is retried.
  let dead = false
  const dying = Object.fromEntries(browserTools({ ...session, page: async () => never, offline: () => dead, checkAddress: async () => ((dead = true), false), freshAddress: async () => { throw new Error('a new address must not be asked for') } }, { userId: 'u' }).map((t) => [t.name, t]))
  await assert.rejects(dying.browser_open!.run({ url: 'https://shop.example/' }), /OFFLINE/)
  assert.equal(opened, 1)
})

test('a typed secret never reaches the model, even when the page echoes it (R5.3)', { skip: exe ? false : 'no local Chromium' }, async () => {
  await page.setContent(`<label>Password <input id="pw" oninput="document.getElementById('echo').textContent='You typed: ' + this.value"></label><p id="echo"></p>`)
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const tools = Object.fromEntries(browserTools(session, { userId: 'u', fill: async () => 'S3cr3t-Value!' }).map((t) => [t.name, t]))
  await tools.fill_from_vault!.run({ target: '#pw', item_id: 'x', field: 'password' })
  await page.dispatchEvent('#pw', 'input')
  const read = String(await tools.browser_read!.run({}))
  const found = String(await tools.browser_find!.run({ text: 'typed' }))
  assert.ok(!read.includes('S3cr3t-Value!') && !found.includes('S3cr3t-Value!'))
  assert.match(found, /\[hidden\]/)
})

test('only the pictures a task names go on to the person; with none named, its last look', async () => {
  const { worthSending } = await import('../src/agent/task.ts')
  const taken = ['shots/u/code-screen.png', 'shots/u/search.png', 'shots/u/cart.png']
  assert.deepEqual(worthSending('Cart is ready. Screenshot: shots/u/cart.png', taken), ['shots/u/cart.png'], 'not the code screen or the search page along the way')
  assert.deepEqual(worthSending('Booked. Seat map shots/u/search.png and confirmation shots/u/cart.png', taken), ['shots/u/search.png', 'shots/u/cart.png'])
  assert.deepEqual(worthSending('Cart is ready.', taken), ['shots/u/cart.png'], 'none named: the state it finished in')
  assert.deepEqual(worthSending('Nothing to show.', []), [])
})

test('a look at the whole screen is kept with an id the task can name; a zoomed look is not', { skip: exe && (await import('../src/config.ts')).config.r2.accessKeyId ? false : 'needs local Chromium and R2' }, async () => {
  const { computerFor } = await import('../src/agent/screen.ts')
  const { getObject, deleteObject } = await import('../src/storage/r2.ts')
  await page.setContent('<h1>Your cart</h1><p>Milk × 1</p>')
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const look = computerFor(session, 'u-test')
  const whole = (await look('screenshot', {})) as Array<{ type: string; text?: string }>
  const id = /^Screenshot id: (shots\/u-test\/[\w-]+\.png)$/.exec(whole.find((c) => c.type === 'text')?.text ?? '')?.[1]
  assert.ok(id, 'it comes back with an id')
  assert.deepEqual(session.screenshots, [id])
  assert.equal((await getObject(id!))?.contentType, 'image/png')
  await deleteObject(id!)
  const zoomed = (await look('zoom', { region: [0, 0, 100, 60] })) as Array<{ type: string }>
  assert.deepEqual(zoomed.map((c) => c.type), ['image'])
  assert.equal(session.screenshots.length, 1)
  // Without a person to file it under (a caller that only looks), nothing is stored.
  assert.deepEqual(((await computerFor(session)('screenshot', {})) as Array<{ type: string }>).map((c) => c.type), ['image'])
})
