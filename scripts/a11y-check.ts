// Checks every screen of the workspace for accessibility faults, in a real browser, at a phone's size and a
// laptop's. It runs the axe rules (WCAG 2.2 A and AA, plus best practices) on each page and on each popup,
// and reports what it finds. Run against a local server:
//
//   npm run web:build && IMPULSE_DEV_CODES=1 IMPULSE_WORKER=0 PORT=3111 node src/server.ts > /tmp/app.log &
//   node scripts/a11y-check.ts http://localhost:3111 <phone of a local test user> /tmp/app.log
//
// Or with a session already made (scripts/chat-seed.ts prints one), which also checks Chat's screens:
//
//   IMPULSE_SESSION=<token> node scripts/a11y-check.ts http://localhost:3111
//
// Every page is checked in the light theme and the dark one (issue #242).
//
// Exits 1 if anything is found, so it can gate a change.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { chromium, type Page } from 'playwright-core'

const [base = 'http://localhost:3111', phone, logFile] = process.argv.slice(2)
const session = process.env.IMPULSE_SESSION
if (!session && (!phone || !logFile)) throw new Error('usage: a11y-check.ts <base url> <phone> <server log file>, or IMPULSE_SESSION=<token> a11y-check.ts <base url>')
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')

interface Found { where: string; rule: string; impact: string; help: string; nodes: string[] }
const found: Found[] = []

async function check(page: Page, where: string) {
  await page.evaluate(axeSource)
  const r = await page.evaluate(async () => {
    const res = await (window as unknown as { axe: { run(o: unknown): Promise<{ violations: Array<{ id: string; impact: string; help: string; nodes: Array<{ target: string[]; failureSummary: string }> }> }> } }).axe.run({
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
    })
    return res.violations.map((v) => ({ rule: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => `${n.target.join(' ')} :: ${n.failureSummary.split('\n').slice(1, 2).join(' ').trim().slice(0, 110)}`) }))
  })
  for (const v of r) found.push({ where, ...v })
  // Things axe does not judge: targets too small for a finger, and anything wider than the screen.
  const extra = await page.evaluate(() => {
    const out: string[] = []
    const small: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>('a[href], button, [role=button], [role=switch], [role=tab], [role=menuitem], input:not([type=hidden]), select, textarea')) {
      const b = el.getBoundingClientRect()
      // Not drawn, or a control hidden under its own label (the label is what is pressed).
      if (b.width <= 1 || b.height <= 1 || getComputedStyle(el).visibility === 'hidden') continue
      if (matchMedia('(pointer: coarse)').matches || innerWidth < 640) {
        if (b.height < 24 || b.width < 24) small.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 24)}" ${Math.round(b.width)}x${Math.round(b.height)}`)
      }
    }
    if (small.length) out.push(`targets under 24px: ${small.slice(0, 6).join('; ')}`)
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`page is wider than the screen (${document.documentElement.scrollWidth} > ${innerWidth})`)
    if (!document.title || document.title === 'Impulse') out.push(`page title does not say which page this is ("${document.title}")`)
    if (document.querySelectorAll('h1').length !== 1) out.push(`${document.querySelectorAll('h1').length} top-level headings`)
    if (!document.querySelector('main')) out.push('no main landmark')
    return out
  })
  for (const e of extra) found.push({ where, rule: 'extra', impact: 'moderate', help: e, nodes: [] })
}

const browser = await chromium.launch({ ...(process.env.CHROME === '' ? {} : { executablePath: process.env.CHROME ?? '/usr/bin/chromium' }), headless: true })
for (const theme of ['light', 'dark'] as const)
for (const base0 of [{ name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, { name: 'laptop', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false }]) {
  const size = { ...base0, name: `${base0.name} ${theme}`, colorScheme: theme }
  // Signed out.
  const anon = await browser.newContext({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch, colorScheme: size.colorScheme })
  const a = await anon.newPage()
  for (const path of ['/signin', '/start', '/shortcut', '/connect/whatsapp', '/invite/not-a-real-code', '/no-such-page']) {
    await a.goto(base + path, { waitUntil: 'networkidle' })
    await check(a, `${size.name} ${path} (signed out)`)
  }
  await anon.close()
  // Signed in.
  const ctx = await browser.newContext({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch, colorScheme: size.colorScheme })
  if (session) await ctx.addCookies([{ name: 'imp_s', value: session, url: base, httpOnly: true, sameSite: 'Lax' }])
  else {
    if (!(await ctx.request.post(base + '/api/auth/code', { data: { phone } })).ok()) throw new Error('could not ask for a code')
    await new Promise((r) => setTimeout(r, 400))
    const code = [...readFileSync(logFile!, 'utf8').matchAll(/\b(\d{6})\b/g)].pop()?.[1]
    if (!(await ctx.request.post(base + '/api/auth/verify', { data: { phone, code } })).ok()) throw new Error('could not sign in')
  }
  await ctx.addInitScript(() => { try { localStorage.setItem('impulse:push-asked', '1') } catch { /* private mode */ } })
  const page = await ctx.newPage()
  // Settings and each of its own pages (routes/settings-pages.tsx).
  const settingsPages = ['reminders', 'general', 'privacy', 'export', 'account-management'].map((p) => `/settings/${p}`)
  for (const path of ['/settings', ...settingsPages, '/vault', '/connections', '/profile', '/get-started', '/admin']) {
    await page.goto(base + path, { waitUntil: 'networkidle' })
    await check(page, `${size.name} ${path}`)
  }
  // Popups and forms, opened.
  const open = async (path: string, label: string, click: () => Promise<void>) => {
    await page.goto(base + path, { waitUntil: 'networkidle' })
    try {
      await click()
      await page.waitForTimeout(350)
      await check(page, `${size.name} ${path} + ${label}`)
    } catch (err) {
      found.push({ where: `${size.name} ${path} + ${label}`, rule: 'could-not-open', impact: 'serious', help: String(err).slice(0, 140), nodes: [] })
    }
  }
  await open('/settings', 'invites popup', () => page.getByRole('button', { name: /invites/i }).first().click())
  await open('/settings', 'account menu', () => page.getByRole('button', { name: /account menu/i }).click())
  await open('/settings', 'change name', () => page.getByRole('button', { name: /change/i }).first().click())
  await open('/settings/export', 'download code popup', () => page.getByRole('button', { name: /^download$/i }).click())
  await open('/settings/privacy', 'delete imported data popup', () => page.getByRole('button', { name: /delete imported data/i }).click())
  await open('/settings/account-management', 'delete account popup', () => page.getByRole('button', { name: /delete account/i }).click())
  await open('/vault', 'add a login', () => page.getByRole('button', { name: /add/i }).first().click())
  // Chat (issue #242): the list, the Impulse chat and a group, and what opens in them.
  const chats = await ctx.request.get(base + '/api/chats').then((r) => (r.ok() ? r.json() : { chats: [] })).catch(() => ({ chats: [] })) as { chats: Array<{ id: string; isGroup: boolean }> }
  const group = chats.chats.find((c) => c.isGroup)?.id
  for (const path of ['/chats', '/chat', ...(group ? [`/chat/${group}`] : [])]) {
    await page.goto(base + path, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)
    await check(page, `${size.name} ${path}`)
  }
  const last = () => page.locator('[data-bubble]').last()
  await open('/chat', 'message actions', () => last().click({ button: 'right' }))
  await open('/chat', 'attach', () => page.getByRole('button', { name: 'Attach' }).click())
  await open('/chat', 'emoji', () => page.getByRole('button', { name: 'Emoji' }).click())
  await open('/chat', 'info', () => page.getByRole('button', { name: /open info/ }).click())
  if (size.name.startsWith('laptop')) await open('/chat', 'search', () => page.getByRole('button', { name: 'Search', exact: true }).click())
  await open('/chat', 'more options', () => page.getByRole('button', { name: 'More options' }).first().click())
  await ctx.close()
}
await browser.close()

if (!found.length) {
  console.log('No accessibility faults found.')
  process.exit(0)
}
const byRule = new Map<string, Found[]>()
for (const f of found) byRule.set(`${f.rule} | ${f.help}`, [...(byRule.get(`${f.rule} | ${f.help}`) ?? []), f])
console.log(`${found.length} finding(s), ${byRule.size} distinct:\n`)
for (const [k, list] of [...byRule].sort((x, y) => y[1].length - x[1].length)) {
  console.log(`[${list[0]!.impact}] ${k}`)
  console.log(`   on: ${[...new Set(list.map((f) => f.where))].slice(0, 8).join(', ')}${list.length > 8 ? ', …' : ''}`)
  for (const n of [...new Set(list.flatMap((f) => f.nodes))].slice(0, 4)) console.log(`   - ${n}`)
}
process.exit(1)
