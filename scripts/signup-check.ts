// Signs up end to end in Chromium (code, profile, channel step). Run against a
// server using Turnstile's test keys and IMPULSE_DEV_CODES=1, passing its log:
// node scripts/signup-check.ts <server-log> http://localhost:3101
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const LOG = process.argv[2]!
const b = await chromium.launch({ executablePath: '/usr/bin/chromium' })
const page = await b.newPage({ viewport: { width: 1280, height: 860 } })
await page.goto((process.argv[3] ?? 'https://app.impulse.you') + '/start')
await page.waitForTimeout(3000)
console.log('country:', await page.getByLabel('Country').inputValue())
await page.getByLabel('Country').selectOption('US')
await page.getByLabel('Phone number').fill('2025550123')
for (let i = 0; i < 20 && !(await page.getByRole('button', { name: 'Send code' }).isEnabled()); i++) await page.waitForTimeout(1000)
await page.getByRole('button', { name: 'Send code' }).click()
await page.waitForTimeout(4000)
const code = [...readFileSync(LOG, 'utf8').matchAll(/DEV sign-in code for \+12025550123: (\d{6})/g)].pop()?.[1]
console.log('code step shown:', await page.getByLabel('6-digit code').isVisible(), 'code in log:', !!code)
if (code) {
  await page.getByLabel('6-digit code').fill(code)
  await page.waitForURL('**/profile', { timeout: 15000 })
  await page.getByLabel('Name').fill('Public Check')
  await page.getByLabel('Email').fill('public-check@example.com')
  await page.getByLabel('Date of birth').fill('1990-01-01')
  await page.getByLabel('Gender').selectOption('unspecified')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.waitForURL('**/get-started', { timeout: 15000 })
  await page.getByRole('radio', { name: /Telegram/ }).click()
  await page.getByRole('button', { name: 'Get started' }).click()
  await page.waitForTimeout(3000)
  const qrLink = await page.getByText('Or open it on this computer').getAttribute('href').catch(() => null)
  console.log('channel step link:', qrLink?.replace(/start=[\w-]+/, 'start=<token>'))
  await page.screenshot({ path: 'signup-check.png' })
}
await b.close()
