// Editing a vault item, as Instinct's vault allows (owner, 2026-12-08). A login opens with its name, username and
// website filled in, and its password only as dots: the saved one never reaches the page. Typing replaces it, the eye
// shows only what was typed, and Save keeps it; opened again, the password is dots again. Delete is in the popup.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const say = (line, ok, detail) => console.log(`${line}:`, ok, detail === undefined ? '' : JSON.stringify(detail))
for (const [name, eng, dev] of [['iPhone', webkit, devices['iPhone 15']], ['Android', chromium, devices['Pixel 7']], ['Computer', chromium, { viewport: { width: 1440, height: 900 } }]]) {
  const b = await eng.launch()
  const ctx = await b.newContext({ ...dev })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/vault', { waitUntil: 'load' })
  const label = `Mail ${name}`
  const saved = await p.evaluate(async (label) => (await fetch('/api/vault', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ section: 'login', label, fields: { username: 'sam@example.com', password: 'first-secret' }, sites: ['mail.example.com'] }) })).ok, label)
  await p.reload({ waitUntil: 'load' })
  const row = p.getByRole('button', { name: `Open ${label}` })
  await row.waitFor({ timeout: 8000 })
  say(`${name}: the row has no delete button of its own`, (await p.getByRole('button', { name: `Delete ${label}` }).count()) === 0 && saved)
  let answers = ''
  p.on('response', async (r) => { if (/\/api\/vault\/[0-9a-f-]{36}$/.test(new URL(r.url()).pathname) && r.request().method() === 'GET') answers += await r.text().catch(() => '') })
  await row.click()
  const dialog = p.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Delete' }).waitFor({ timeout: 8000 })
  const inputs = dialog.locator('input')
  const values = await inputs.evaluateAll((els) => els.map((e) => ({ type: e.type, value: e.value, placeholder: e.placeholder })))
  const password = values.find((v) => v.type === 'password')
  say(`${name}: it opens with its name, username and website, and the password only as dots`, values.some((v) => v.value === label) && values.some((v) => v.value === 'sam@example.com') && values.some((v) => v.value.includes('mail.example.com')) && !!password && password.value === '' && /•/.test(password.placeholder), values)
  say(`${name}: the saved password never reached the page`, !answers.includes('first-secret') && !(await p.content()).includes('first-secret'))
  const field = dialog.locator('input[type="password"]').first()
  await field.fill('second-secret')
  await dialog.getByRole('button', { name: 'Show what you typed' }).click()
  say(`${name}: the eye shows what was typed`, (await dialog.locator('input[value="second-secret"], input').evaluateAll((els) => els.some((e) => e.type === 'text' && e.value === 'second-secret'))))
  await dialog.getByRole('button', { name: 'Save' }).click()
  await dialog.waitFor({ state: 'detached', timeout: 8000 }).catch(() => {})
  await row.click()
  await p.getByRole('dialog').getByRole('button', { name: 'Delete' }).waitFor({ timeout: 8000 })
  const again = await p.getByRole('dialog').locator('input[type="password"]').first().evaluate((e) => ({ value: e.value, placeholder: e.placeholder }))
  say(`${name}: saved, and opened again the password is dots again`, again.value === '' && /•/.test(again.placeholder), again)
  await p.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  const confirm = p.getByRole('alertdialog').or(p.getByRole('dialog'))
  await confirm.getByRole('button', { name: 'Delete' }).last().click()
  await p.waitForTimeout(800)
  say(`${name}: Delete in the popup asks first, then removes it`, (await p.getByRole('button', { name: `Open ${label}` }).count()) === 0)
  await b.close()
}
