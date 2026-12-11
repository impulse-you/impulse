// Where a new account goes once its profile is saved (R1.13), on iPhone (WebKit), Android (Chromium) and a computer:
// straight on to Say hi to Impulse at the top of Settings (the app they message comes first, the in-app chat second),
// with nothing offered on the way. The step that offered Google there is gone, and Say hi points to Connectors
// instead until Google is connected. A link they were following (a group's join link) is kept, the in-app chat is
// not. The old step's address still leads on, for a page loaded before it was removed.
//
// It needs the people from scripts/after-profile-seed.ts, run against the same preview database as the server:
//
//   eval "$(DATABASE_URL=<.../impulse_chat_preview> node --env-file-if-exists=.env scripts/after-profile-seed.ts)"
//   CHAT_BASE=http://localhost:3112 PROFILE_NEW=$PROFILE_NEW PROFILE_DONE=$PROFILE_DONE PROFILE_GOOGLE=$PROFILE_GOOGLE node scripts/chat-checks/after-profile.mjs
//
// The five in PROFILE_NEW have just signed up (no profile yet) and each saves a profile here, so the check works
// once per seeding. Run with the rest of the checks (scripts/chat-checks.ts passes its environment on), it is
// skipped, and says so, unless the three are set.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const base = process.env.CHAT_BASE ?? 'http://localhost:3110'
const { PROFILE_DONE, PROFILE_GOOGLE } = process.env
const fresh = (process.env.PROFILE_NEW ?? '').split(',').filter(Boolean)
if (fresh.length < 5 || !PROFILE_DONE || !PROFILE_GOOGLE) {
  console.log('skipped, as PROFILE_NEW, PROFILE_DONE and PROFILE_GOOGLE are not set (seed them with scripts/after-profile-seed.ts)')
  process.exit(0)
}

const OLD_STEP = '/connect-google'
const OLD_HEADING = 'Make Impulse yours'
const iPhone = () => Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' })
const installed = () => { Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' }); Object.defineProperty(navigator, 'standalone', { get: () => true }) }
const DEVICES = [
  ['iPhone', webkit, devices['iPhone 15'], iPhone],
  ['Android', chromium, devices['Pixel 7'], () => Object.defineProperty(navigator, 'platform', { get: () => 'Linux armv8l' })],
  ['Computer', chromium, { viewport: { width: 1440, height: 900 } }, () => {}],
]
async function open(engine, device, init, token) {
  const browser = await engine.launch()
  const ctx = await browser.newContext({ ...device })
  await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript(init)
  // Whether the old step's heading was ever drawn in this tab, kept across the pages it moves through.
  await ctx.addInitScript((heading) => {
    new MutationObserver(() => {
      if ([...document.querySelectorAll('h1')].some((h) => h.textContent === heading)) sessionStorage.setItem('saw-step', '1')
    }).observe(document, { childList: true, subtree: true, characterData: true })
  }, OLD_HEADING)
  const p = await ctx.newPage()
  // Every address the tab was shown, so a stop at the old step on the way is seen.
  const shown = []
  p.on('framenavigated', (f) => { if (f === p.mainFrame()) shown.push(new URL(f.url()).pathname) })
  return { browser, p, shown }
}
const at = (p) => new URL(p.url()).pathname + new URL(p.url()).search
/** Settings with the Say hi card at its top, and whether that card points to connecting Google under Connectors. */
async function sayHi(p) {
  await p.getByRole('heading', { name: 'Say hi to Impulse' }).waitFor({ timeout: 8000 }).catch(() => {})
  const card = p.locator('section[aria-labelledby="say-hi"]')
  return { shown: new URL(p.url()).pathname === '/settings' && (await card.count()) === 1, pointsToGoogle: (await card.getByText('Then connect Google').count()) === 1 }
}
/** Fills the profile a new account is asked for and saves it. Each has an email of their own, as an account's must be. */
async function saveProfile(p, from, n) {
  await p.goto(base + from, { waitUntil: 'networkidle' })
  await p.getByLabel('Name').fill('Lena Park')
  await p.getByLabel('Email').fill(`lena.${n}@example.com`)
  await p.getByLabel('Date of birth').fill('1992-04-18')
  await p.getByLabel('Gender').selectOption('female')
  await p.getByRole('button', { name: 'Continue', exact: true }).click()
  await p.waitForURL((u) => u.pathname !== '/profile', { timeout: 10_000 }).catch(() => {})
}
const neverOffered = async (p, shown) => !shown.includes(OLD_STEP) && !(await p.evaluate(() => sessionStorage.getItem('saw-step')))

// A new account on each: the profile, then Say hi in Settings, with Google never offered on the way.
for (const [i, [name, engine, device, init]] of DEVICES.entries()) {
  const { browser, p, shown } = await open(engine, device, init, fresh[i])
  await saveProfile(p, '/profile', i)
  const card = await sayHi(p)
  console.log(`${name}: a profile just saved goes on to Say hi in Settings (${at(p)}):`, card.shown)
  console.log(`${name}: Google was not offered on the way (passed ${[...new Set(shown)].join(', ')}):`, await neverOffered(p, shown))
  console.log(`${name}: Say hi points to connecting Google under Connectors:`, card.pointsToGoogle && (await p.locator('#connectors').count()) === 1)
  await browser.close()
}

// Following a group's join link, the link is kept.
{
  const { browser, p, shown } = await open(webkit, devices['iPhone 15'], iPhone, fresh[3])
  await saveProfile(p, '/profile?next=%2Fchat%2Fjoin%2Fabc', 3)
  await p.waitForURL((u) => u.pathname === '/chat/join/abc', { timeout: 10_000 }).catch(() => {})
  console.log(`iPhone: a profile saved while following a join link goes on to it (${at(p)}):`, new URL(p.url()).pathname === '/chat/join/abc' && (await neverOffered(p, shown)))
  await browser.close()
}

// Opened from the home screen, where the start of the app is the in-app chat: still Say hi.
{
  const { browser, p, shown } = await open(webkit, devices['iPhone 15'], installed, fresh[4])
  await saveProfile(p, '/profile?next=%2Fchat', 4)
  console.log(`iPhone, installed app: a profile saved on the way to the chat goes to Say hi in Settings, not the in-app chat (${at(p)}):`, (await sayHi(p)).shown && (await neverOffered(p, shown)))
  await browser.close()
}

// The old step's address, from a page loaded before it was removed: on to where the step went, never drawn.
for (const [name, engine, device, init] of DEVICES) {
  const { browser, p } = await open(engine, device, init, PROFILE_DONE)
  await p.goto(base + OLD_STEP, { waitUntil: 'networkidle' })
  const plain = await sayHi(p)
  console.log(`${name}: the old step's address leads to Say hi in Settings (${at(p)}):`, plain.shown && at(p) === '/settings')
  await p.goto(base + OLD_STEP + '?next=%2Fchat%2Fjoin%2Fabc&error=access_denied', { waitUntil: 'networkidle' })
  console.log(`${name}: with a link they were following, it leads to the link (${at(p)}):`, at(p) === '/chat/join/abc')
  await p.goto(base + OLD_STEP + '?next=%2Fchat&connected=google', { waitUntil: 'networkidle' })
  const chat = await sayHi(p)
  console.log(`${name}: and never into the in-app chat (${at(p)}), the old step never drawn:`, chat.shown && !(await p.evaluate(() => sessionStorage.getItem('saw-step'))))
  await browser.close()
}

// Google connected from Settings: Say hi no longer points to it.
for (const [name, engine, device, init] of [DEVICES[0], DEVICES[2]]) {
  const { browser, p } = await open(engine, device, init, PROFILE_GOOGLE)
  await p.goto(base + '/settings', { waitUntil: 'networkidle' })
  const card = await sayHi(p)
  console.log(`${name}: with Google connected, Say hi no longer points to it:`, card.shown && !card.pointsToGoogle)
  await browser.close()
}
