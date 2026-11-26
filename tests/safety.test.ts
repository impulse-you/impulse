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
