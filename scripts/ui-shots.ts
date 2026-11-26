// Screenshots of the workspace against a test server on :3101 (test database).
// Usage: node --env-file=.env scripts/ui-shots.ts <out-dir>
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { chromium } from 'playwright-core'
import { users, identities } from '../src/db/repo.ts'
import { q, closeDb } from '../src/db/pool.ts'
import { hashToken, newToken } from '../src/web/tokens.ts'

const out = process.argv[2] ?? '.'
await wipe()
const u = await users.create('+14155550123', { country: 'US', timeZone: 'America/Los_Angeles', status: 'active', agentEmail: 'k7m2qp@mail.impulse.you' })
await users.update(u.id, { name: 'Sam Lee', email: 'sam@example.com' })
await identities.upsert(u.id, 'whatsapp', '+14155550123')
const token = newToken(32)
await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,now() + interval '1 day')`, [hashToken(token), u.id])
const { vault } = await import('../src/vault/vault.ts')
const { createLink } = await import('../src/agent/links.ts')
const card = await vault.add(u.id, 'card', 'HDFC Visa', { number: '4111111111111111', exp_month: '12', exp_year: '2031', zip: '411001' })
await vault.add(u.id, 'login', 'Blinkit', { username: '+14155550123', password: 'x-pass-123' }, ['blinkit.com'])
await vault.add(u.id, 'agent', 'zomato.com', { username: 'k7m2qp@mail.impulse.you', password: 'agent-made' }, ['zomato.com'])
const buy = await createLink(u.id, 'purchase_confirm', { item: "Lay's wafers, 2 × 52 g", seller: 'Blinkit', total: '₹40', cardItemId: card.id })
const b = await chromium.launch({ executablePath: '/usr/bin/chromium' })
const anon = await b.newPage({ viewport: { width: 1280, height: 860 } })
await anon.goto('http://localhost:3101/signin'); await anon.waitForTimeout(1200)
await anon.screenshot({ path: `${out}/s-signin.png` })
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } })
await ctx.addCookies([{ name: 'imp_s', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true }])
const p = await ctx.newPage()
const errors: string[] = []
p.on('pageerror', (e) => errors.push(String(e)))
await p.goto('http://localhost:3101/get-started'); await p.waitForTimeout(1000)
await p.screenshot({ path: `${out}/s-start.png` })
await p.goto('http://localhost:3101/settings'); await p.waitForTimeout(1500)
await p.screenshot({ path: `${out}/s-settings.png`, fullPage: true })
await p.getByText('Invites').click(); await p.waitForTimeout(800)
await p.screenshot({ path: `${out}/s-invites.png` })
await p.goto('http://localhost:3101/vault'); await p.waitForTimeout(1200)
await p.screenshot({ path: `${out}/s-vault.png`, fullPage: true })
await p.goto(buy.url.replace(/^https?:\/\/[^/]+/, 'http://localhost:3101')); await p.waitForTimeout(1200)
await p.screenshot({ path: `${out}/s-buy.png` })
const m = await b.newPage({ viewport: { width: 390, height: 800 }, isMobile: true })
await m.goto('http://localhost:3101/start'); await m.waitForTimeout(1000)
await m.screenshot({ path: `${out}/s-mobile.png` })
console.log('errors:', errors)
await b.close(); await closeDb()
