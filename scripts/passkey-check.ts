// Checks passkeys end to end in headless Chromium with a virtual
// authenticator, against a test server on :3101 started with
// PUBLIC_URL=http://localhost:3101 and IMPULSE_PASSKEY_AFTER_MS=0.
// Usage: node --env-file=.env scripts/passkey-check.ts
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { chromium } from 'playwright-core'
import { users } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { hashToken, newToken } from '../src/web/tokens.ts'

await wipe()
const u = await users.create('+14155550199', { status: 'active', agentEmail: 'pk0001@mail.impulse.you' })
await users.update(u.id, { name: 'Pat Key', email: 'pat@example.com' })
const token = newToken(32)
await q(`INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ($1,$2,now() + interval '1 day', now() - interval '4 days')`, [hashToken(token), u.id])
const b = await chromium.launch({ executablePath: '/usr/bin/chromium' })
const ctx = await b.newContext()
const page = await ctx.newPage()
const cdp = await ctx.newCDPSession(page)
await cdp.send('WebAuthn.enable')
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true } })
await ctx.addCookies([{ name: 'imp_s', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true }])
// Secure sign-in is on Settings' Account page.
await page.goto('http://localhost:3101/settings/account')
await page.getByRole('button', { name: 'Set up' }).click()
await page.waitForTimeout(1500)
const saved = await q(`SELECT count(*)::int AS n FROM passkeys WHERE user_id = $1`, [u.id])
console.log('passkey saved:', saved[0]!.n === 1)
await ctx.clearCookies()
await page.goto('http://localhost:3101/signin')
await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
await page.waitForURL('**/settings', { timeout: 10_000 }).catch(() => {})
console.log('signed in with the passkey:', page.url().endsWith('/settings'), (await ctx.cookies()).some((c) => c.name === 'imp_s'))
await b.close()
await closeDb()
