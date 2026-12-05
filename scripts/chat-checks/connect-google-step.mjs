// The first-run Connect Google step (R1.13) on iPhone (WebKit), Android (Chromium) and a computer. A person whose
// profile was just completed lands on it; it lists Gmail, Calendar, Contacts and Drive and fits the screen with no
// scrolling; "Continue with Google" goes through /api/connect/google, with the step as its `back`, to Google's own
// screen; Google's answer shows on the step. "Not now" and a connection both go on to Say hi to Impulse at the top of
// Settings (the app they message comes first, the in-app chat second), unless they were following a link (a group's
// join link is kept, the in-app chat is not). Someone with Google connected already goes straight on without seeing
// it, and Say hi no longer points them to connect Google.
//
// It needs two people from scripts/connect-google-seed.ts, run against the same preview database as the server:
//
//   eval "$(DATABASE_URL=<.../impulse_chat_preview> node --env-file-if-exists=.env scripts/connect-google-seed.ts)"
//   CHAT_BASE=http://localhost:3112 STEP_NEW=$STEP_NEW STEP_GOOGLE=$STEP_GOOGLE node scripts/chat-checks/connect-google-step.mjs
//
// STEP_NEW has just signed up (no profile yet), so the first part works once per seeding. Run with the rest of the
// checks (scripts/chat-checks.ts passes its environment on), it is skipped, and says so, unless the two are set.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const base = process.env.CHAT_BASE ?? 'http://localhost:3110'
const { STEP_NEW, STEP_GOOGLE } = process.env
if (!STEP_NEW || !STEP_GOOGLE) {
  console.log('skipped, as STEP_NEW and STEP_GOOGLE are not set (seed them with scripts/connect-google-seed.ts)')
  process.exit(0)
}

const HEADING = 'Make Impulse yours'
const SERVICES = ['Gmail', 'Calendar', 'Contacts', 'Drive']
const DEVICES = [
  ['iPhone', webkit, devices['iPhone 15'], () => Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' })],
  ['Android', chromium, devices['Pixel 7'], () => Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })],
  ['Computer', chromium, { viewport: { width: 1440, height: 900 } }, () => {}],
]
async function open(engine, device, init, token) {
  const browser = await engine.launch()
  const ctx = await browser.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(init)
  // Whether the step's heading was ever drawn in this tab, kept across the pages it moves through.
  await ctx.addInitScript((heading) => {
    new MutationObserver(() => {
      if ([...document.querySelectorAll('h1')].some((h) => h.textContent === heading)) sessionStorage.setItem('saw-step', '1')
    }).observe(document, { childList: true, subtree: true, characterData: true })
  }, HEADING)
  return { browser, ctx, p: await ctx.newPage() }
}
const at = (p) => new URL(p.url()).pathname + new URL(p.url()).search
/** Settings with the Say hi card at its top, and whether that card still points to connecting Google. */
async function sayHi(p) {
  await p.getByRole('heading', { name: 'Say hi to Impulse' }).waitFor({ timeout: 8000 }).catch(() => {})
  const card = p.locator('section[aria-labelledby="say-hi"]')
  return { shown: new URL(p.url()).pathname === '/settings' && (await card.count()) === 1, pointsToGoogle: (await card.getByText('Then connect Google').count()) === 1 }
}

// A new account: the profile, then the step.
{
  const [name, engine, device, init] = DEVICES[0]
  const { browser, p } = await open(engine, device, init, STEP_NEW)
  await p.goto(base + '/profile', { waitUntil: 'networkidle' })
  await p.getByLabel('Name').fill('Lena Park')
  await p.getByLabel('Email').fill('lena@example.com')
  await p.getByLabel('Date of birth').fill('1992-04-18')
  await p.getByLabel('Gender').selectOption('female')
  await p.getByRole('button', { name: 'Continue', exact: true }).click()
  await p.waitForURL((u) => u.pathname === '/connect-google', { timeout: 10_000 }).catch(() => {})
  await p.getByRole('heading', { name: HEADING }).waitFor({ timeout: 5000 }).catch(() => {})
  console.log(`${name}: a profile just completed lands on the step (${at(p)}):`, at(p) === '/connect-google' && (await p.getByRole('heading', { name: HEADING }).count()) === 1)
  await browser.close()
}

for (const [name, engine, device, init] of DEVICES) {
  const { browser, ctx, p } = await open(engine, device, init, STEP_NEW)
  await p.goto(base + '/connect-google', { waitUntil: 'networkidle' })
  await p.getByRole('heading', { name: HEADING }).waitFor({ timeout: 5000 }).catch(() => {})
  const listed = (await p.locator('ul[aria-label="What Impulse does with Google"] li').allTextContents()).map((t) => SERVICES.find((s) => t.startsWith(s)))
  console.log(`${name}: the step lists ${listed.join(', ')}:`, listed.join() === SERVICES.join())
  const size = await p.evaluate(() => ({ page: document.documentElement.scrollHeight, screen: innerHeight }))
  console.log(`${name}: it fits the screen with no scrolling (${size.page} of ${size.screen} px):`, size.page <= size.screen)

  // Continue with Google: the server's connect route, with the step to come back to; it sends Google's screen.
  const href = await p.getByRole('link', { name: 'Continue with Google' }).getAttribute('href')
  const asked = new URL(href, base)
  console.log(`${name}: Continue with Google goes to /api/connect/google with back=${asked.searchParams.get('back')}:`, asked.pathname === '/api/connect/google' && asked.searchParams.get('back') === '/connect-google')
  const r = await ctx.request.get(asked.toString(), { maxRedirects: 0 })
  const google = r.headers().location ? new URL(r.headers().location) : undefined
  console.log(`${name}: and from there to Google's own screen (${r.status()} to ${google?.host}):`, r.status() === 302 && google?.host === 'accounts.google.com')

  // Not now: on to Say hi, at the top of Settings, with its pointer to Google (not connected).
  await p.getByRole('button', { name: 'Not now' }).click()
  await p.waitForURL((u) => u.pathname !== '/connect-google', { timeout: 10_000 }).catch(() => {})
  const notNow = await sayHi(p)
  console.log(`${name}: Not now goes on to Say hi in Settings (${at(p)}), which still points to Google:`, notNow.shown && notNow.pointsToGoogle)

  // Following a chat address, they still go to Say hi, not into the in-app chat.
  await p.goto(base + '/connect-google?next=%2Fchat', { waitUntil: 'networkidle' })
  await p.getByRole('button', { name: 'Not now' }).click()
  await p.waitForURL((u) => u.pathname !== '/connect-google', { timeout: 10_000 }).catch(() => {})
  console.log(`${name}: with next=/chat, Not now still goes to Say hi (${at(p)}):`, (await sayHi(p)).shown)

  // Google said no: a kind word, both choices again, and a link they were following (a group's join link) is kept.
  await p.goto(base + '/connect-google?next=%2Fchat%2Fjoin%2Fabc&error=access_denied', { waitUntil: 'networkidle' })
  const said = await p.getByRole('status').filter({ hasText: 'Google' }).first().textContent().catch(() => '')
  const both = (await p.getByRole('link', { name: 'Continue with Google' }).count()) === 1 && (await p.getByRole('button', { name: 'Not now' }).count()) === 1
  console.log(`${name}: a refusal stays on the step with a kind word ("${said}") and both choices:`, /wasn't connected/.test(said) && both)
  const back = new URL(await p.getByRole('link', { name: 'Continue with Google' }).getAttribute('href'), base).searchParams.get('back')
  console.log(`${name}: trying again still comes back with where they were going (${back}):`, back === '/connect-google?next=%2Fchat%2Fjoin%2Fabc')
  await p.getByRole('button', { name: 'Not now' }).click()
  await p.waitForURL((u) => u.pathname !== '/connect-google', { timeout: 10_000 }).catch(() => {})
  console.log(`${name}: and Not now then goes to the join link they were following (${at(p)}):`, new URL(p.url()).pathname === '/chat/join/abc')

  // Back from Google connected: a moment to say so, then on by itself to Say hi.
  await p.goto(base + '/connect-google?connected=google', { waitUntil: 'networkidle' })
  const moment = (await p.getByRole('heading', { name: 'Google is connected' }).count()) === 1
  await p.waitForURL((u) => u.pathname === '/settings', { timeout: 6000 }).catch(() => {})
  console.log(`${name}: once connected it says so, then goes on to Say hi in Settings (${at(p)}):`, moment && (await sayHi(p)).shown)
  await browser.close()
}

// Opened from the home screen, where the start of the app is the in-app chat: Not now still goes to Say hi.
{
  const installed = () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }
  const { browser, p } = await open(webkit, devices['iPhone 15'], installed, STEP_NEW)
  await p.goto(base + '/connect-google', { waitUntil: 'networkidle' })
  await p.getByRole('button', { name: 'Not now' }).click()
  await p.waitForURL((u) => u.pathname !== '/connect-google', { timeout: 10_000 }).catch(() => {})
  console.log(`iPhone, installed app: Not now goes to Say hi in Settings, not the in-app chat (${at(p)}):`, (await sayHi(p)).shown)
  await browser.close()
}

// Smaller and larger phones in their browsers, the browser's own bars taking their share: still no scrolling.
for (const [engine, sizes] of [[webkit, [[375, 629], [390, 664], [430, 740]]], [chromium, [[360, 640], [360, 732]]]]) {
  const { browser, p } = await open(engine, { hasTouch: true }, () => {}, STEP_NEW)
  for (const [width, height] of sizes) {
    await p.setViewportSize({ width, height })
    await p.goto(base + '/connect-google', { waitUntil: 'networkidle' })
    const size = await p.evaluate(() => ({ page: document.documentElement.scrollHeight, screen: innerHeight }))
    console.log(`${width}x${height} (${engine.name()}): the step fits with no scrolling (${size.page} of ${size.screen} px):`, size.page <= size.screen)
  }
  await browser.close()
}

// Google connected already: straight on, the step never drawn.
for (const [name, engine, device, init] of [DEVICES[0], DEVICES[2]]) {
  const { browser, p } = await open(engine, device, init, STEP_GOOGLE)
  await p.goto(base + '/connect-google', { waitUntil: 'networkidle' })
  await p.waitForURL((u) => u.pathname !== '/connect-google', { timeout: 10_000 }).catch(() => {})
  const saw = await p.evaluate(() => sessionStorage.getItem('saw-step'))
  const card = await sayHi(p)
  console.log(`${name}: someone with Google connected skips the step to Say hi (${at(p)}, never shown):`, card.shown && !saw)
  console.log(`${name}: and Say hi no longer points them to connect Google:`, card.shown && !card.pointsToGoogle)
  await browser.close()
}
