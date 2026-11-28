import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, type Browser } from 'playwright-core'
import '../src/vault/routes.ts'
import { taskTools } from '../src/agent/task.ts'
import { vault } from '../src/vault/vault.ts'
import { totp } from '../src/vault/totp.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { users, type Task } from '../src/db/repo.ts'
import { closeDb } from '../src/db/pool.ts'
import type { BrowserSession } from '../src/agent/browser.ts'

const exe = ['/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => existsSync(p))
const opts = { skip: exe && hasDb ? false : 'needs Chromium and the test database' }
let browser: Browser | undefined
before(async () => {
  setKek(new LocalKek())
  if (exe) browser = await chromium.launch({ executablePath: exe })
  if (hasDb) await wipe()
})
after(async () => {
  await browser?.close()
  setKek(undefined)
  if (hasDb) await closeDb()
})

test('the agent enrols itself as the authenticator without seeing the key (R5.5)', opts, async () => {
  const page = await browser!.newPage()
  await page.setContent(`<p>Can't scan? Enter this key: <code id="key">JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP</code></p><input id="code">`)
  const u = await users.create('+15550006000', { status: 'active', agentEmail: 'totp01@mail.impulse.you' })
  const item = await vault.add(u.id, 'login', 'Example', { username: 'me', password: 'pw-123456' })
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const tools = Object.fromEntries((await taskTools(u, { id: 't', title: 'x', startedBy: null, channel: null } as unknown as Task, session, { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false })).map((x) => [x.name, x]))
  const said = String(await tools.enrol_authenticator!.run({ target: '#key', item_id: item.id }))
  assert.ok(!said.includes('JBSW'), 'the key is not shown to the model')
  assert.equal(await vault.reveal(u.id, item.id, 'totp'), totp('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'))
  assert.ok(!String(await tools.browser_read!.run({})).includes('JBSW Y3DP'), 'and page reads hide it from then on')
})
