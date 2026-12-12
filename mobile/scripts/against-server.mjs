// Drives the app against a real Impulse server, with no phone: the app built for a browser, at a phone's size,
// talking to a server started from this repository. Where scripts/look.mjs answers with made-up data to show the
// screens, this one checks that what the app asks for is what the server really gives: the session as a bearer
// token, the chat, a message sent and answered, the live stream, Settings, Trusted Network, the vault, a setting
// saved. It is still a browser, not Android.
//
// The page and the server must be one origin for a browser, so this serves the built app and passes /api, /m, /app
// and /p on to the server, on one port. Build the app pointing at that port, and start the server naming it as its
// public address, with the human check off (its key is tied to the production address):
//
//   # in the repository root: a database of its own, a person and a session made in it, then
//   PORT=3111 PUBLIC_URL=http://localhost:8123 TURNSTILE_SITE_KEY= TURNSTILE_SECRET_KEY= npm start
//
// To check signing in as well, start the server so that it sends no code and writes it to its log instead
// (TWILIO_ACCOUNT_SID= WHATSAPP_SIGNIN_TEMPLATE= IMPULSE_DEV_CODES=1, with its output kept in a file), and name
// that file here as SERVER_LOG. A made-up number then signs up, and no message leaves this machine.
//
//   # in mobile/
//   EXPO_PUBLIC_API_URL=http://localhost:8123 npx expo export --platform web --output-dir dist-web
//   node scripts/against-server.mjs <session token> [folder for pictures]
//
// A message is sent, so a real model answers: a few cents. Every name and number in it is made up.
import { createServer, request } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../package.json', import.meta.url))
const { chromium } = require('playwright-core')
const TOKEN = process.argv[2]
const OUT = process.argv[3] ?? '/tmp/impulse-against-server'
const SERVER = { host: '127.0.0.1', port: Number(process.env.SERVER_PORT ?? 3111) }
const PORT = Number(process.env.PORT ?? 8123)
const DIST = new URL('../dist-web/', import.meta.url).pathname
if (!TOKEN) throw new Error('usage: node scripts/against-server.mjs <session token> [folder]')
mkdirSync(OUT, { recursive: true })

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.ttf': 'font/ttf', '.json': 'application/json' }
/** Every call the app made to the server, with what came back. */
const calls = []
const front = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  if (/^\/(api|m|app|p)\//.test(path)) {
    const out = request({ ...SERVER, path: req.url, method: req.method, headers: req.headers }, (back) => {
      calls.push({ method: req.method, path, status: back.statusCode, app: req.headers['x-impulse-app'], bearer: /^Bearer /.test(req.headers.authorization ?? ''), cookie: !!req.headers.cookie })
      res.writeHead(back.statusCode ?? 502, back.headers)
      back.pipe(res)
    })
    out.on('error', () => res.writeHead(502).end())
    return void req.pipe(out)
  }
  const file = join(DIST, path)
  const real = existsSync(file) && extname(file) ? file : join(DIST, 'index.html')
  readFile(real).then((data) => res.writeHead(200, { 'content-type': TYPES[extname(real)] ?? 'application/octet-stream' }).end(data))
})
await new Promise((r) => front.listen(PORT, r))
const base = `http://localhost:${PORT}`

let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `\n        ${String(detail).replace(/\s+/g, ' ').slice(0, 300)}` : ''}`)
}
const called = (method, path) => calls.filter((c) => c.method === method && (path instanceof RegExp ? path.test(c.path) : c.path === path))

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
await ctx.addInitScript((t) => localStorage.setItem('secret:impulse.session', t), TOKEN)
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const shot = (name) => page.screenshot({ path: join(OUT, `${name}.png`) })
const back = async () => {
  await page.goBack()
  await page.waitForTimeout(700)
}

try {
  // ---- Signed in by the bearer token, and the chat loads --------------------------------------------------
  await page.goto(base)
  await page.getByLabel('Message', { exact: true }).waitFor({ timeout: 20_000 })
  const me = called('GET', '/api/me')
  check('the server knows the app by its bearer token alone', me.length > 0 && me.every((c) => c.status === 200 && c.bearer && !c.cookie && /^android\//.test(c.app ?? '')), JSON.stringify(me[0]))
  check('the chat is asked for and answered', called('GET', '/api/chat').some((c) => c.status === 200))
  await page.waitForTimeout(1500)
  check('the live stream opens, saying a conversation is on screen', called('GET', '/api/chat/stream').some((c) => c.status === 200))
  check('the server says which build it still serves', called('GET', '/api/version').some((c) => c.status === 200))

  // ---- The first opening is told to the server, and Impulse welcomes them -----------------------------------
  await page.waitForFunction(() => document.body.innerText.includes('Asha'), undefined, { timeout: 90_000 }).catch(() => undefined)
  check('opening the app is told to the server once', called('POST', '/api/me/app-opened').some((c) => c.status === 200))
  const welcome = await page.evaluate(() => document.body.innerText)
  check('Impulse welcomes them in the app, by name', /Asha/.test(welcome), welcome.slice(0, 260))
  await page.getByText('Contacts', { exact: true }).first().waitFor({ timeout: 60_000 }).catch(() => undefined)
  check('the contacts card arrives as a card, with its button', (await page.getByText('On this phone').count()) > 0 && (await page.getByText('Connect', { exact: true }).count()) > 0)
  await shot('1-welcome-in-chat')

  // ---- A message sent, read and answered ------------------------------------------------------------------
  // NO_MESSAGE=1 leaves this part out, for a machine with no model key: nothing is sent and nothing is spent.
  if (!process.env.NO_MESSAGE) {
    // A word no earlier run used, so what is waited for is this run's answer and nothing older.
    const word = `zq${Date.now().toString(36)}`
    const said = `Reply with exactly this one word and nothing else: ${word}`
    await page.getByLabel('Message', { exact: true }).fill(said)
    await page.getByLabel('Send', { exact: true }).click()
    await page.getByText(said).waitFor({ timeout: 10_000 })
    const shownAtOnce = (await page.getByText(said).count()) > 0
    for (let i = 0; i < 50 && !called('POST', '/api/chat/send').length; i++) await page.waitForTimeout(200)
    check('a message is shown at once and taken by the server', shownAtOnce && called('POST', '/api/chat/send').some((c) => c.status === 200))
    await page.getByText(word, { exact: true }).waitFor({ timeout: 90_000 }).catch(() => undefined)
    const after = await page.evaluate(() => document.body.innerText)
    check('Impulse answers through the stream, with no reload', (await page.getByText(word, { exact: true }).count()) > 0, after.slice(0, 300))
    check('the line under the message says Read, with the time the server kept', /Read \d{1,2}:\d{2}/.test(after), after.slice(0, 300))
    await shot('2-sent-and-answered')

    // ---- Search finds it ----------------------------------------------------------------------------------------
    await page.getByLabel('Search', { exact: true }).click()
    await page.getByLabel('Search conversations').fill(word)
    await page.waitForTimeout(1500)
    check('search asks the server and shows what was said', called('GET', '/api/chat/search').some((c) => c.status === 200) && (await page.getByText(new RegExp(word)).count()) > 0)
    await shot('3-search')
    await page.getByLabel('Close search').click()
    await page.waitForTimeout(600)
  }

  // ---- Settings and the pages behind it -------------------------------------------------------------------------
  await page.getByLabel(/^Settings/).click()
  await page.getByText('Your account', { exact: true }).waitFor({ timeout: 10_000 })
  check('Settings shows the lines Impulse answers on, from the server', (await page.getByText('WhatsApp', { exact: true }).count()) > 0)
  check('the connectors and the files are asked for', called('GET', '/api/connectors').some((c) => c.status === 200) && called('GET', '/api/pages').some((c) => c.status === 200))
  await shot('4-settings')

  await page.getByText('Privacy', { exact: true }).click()
  await page.getByLabel('Improve Impulse for everyone').waitFor({ timeout: 10_000 })
  const before = await page.getByLabel('Improve Impulse for everyone').getAttribute('aria-checked')
  await page.getByLabel('Improve Impulse for everyone').click()
  await page.waitForTimeout(1500)
  const now = await page.getByLabel('Improve Impulse for everyone').getAttribute('aria-checked')
  check('a privacy choice is saved on the server and shown as saved', called('POST', '/api/me').some((c) => c.status === 200) && before !== now, `${before} -> ${now}`)
  await page.getByLabel('Improve Impulse for everyone').click()
  await page.waitForTimeout(800)
  await back()

  await page.getByText('Vault', { exact: true }).click()
  await page.getByText('Logins', { exact: true }).waitFor({ timeout: 10_000 })
  check('the vault lists what is saved, by section', called('GET', '/api/vault').some((c) => c.status === 200) && (await page.getByText('No logins saved').count()) > 0)
  await back()

  await page.getByText('Connectors', { exact: true }).click()
  await page.getByText(/Connect an account and Impulse/).waitFor({ timeout: 10_000 })
  check('the connectors screen lists the services the server offers', (await page.getByText('Connect', { exact: true }).count()) > 0)
  await shot('5-connectors')
  await back()

  // ---- Trusted Network, from its row in Settings ---------------------------------------------------------------
  await page.getByText('Trusted Network', { exact: true }).click()
  await page.getByText('Find the people you know on Impulse').waitFor({ timeout: 10_000 })
  check('Trusted Network asks for the network and the contacts, and offers to connect them', called('GET', '/api/connections').some((c) => c.status === 200) && called('GET', '/api/contacts').some((c) => c.status === 200))
  await shot('6-people')
  await back()
  await back()

  // ---- Signing in from nothing, as a new person ------------------------------------------------------------------
  if (process.env.SERVER_LOG) {
    const fresh = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
    const p = await fresh.newPage()
    p.on('pageerror', (e) => errors.push(e.message))
    // A number from the range kept for made-up ones, new at each run.
    const local = `20255501${String(Date.now() % 100).padStart(2, '0')}`
    await p.goto(base)
    await p.getByLabel('Get started').click()
    await p.getByLabel('Phone number').fill(local)
    // The server refuses a code to a device it first saw a moment ago, which is how a script behaves. A person
    // takes longer than that to type a number, so the check waits as a person would.
    await p.waitForTimeout(Number(process.env.CODE_AFTER_MS ?? 4000))
    await p.getByText('Send code', { exact: true }).click()
    await p.getByLabel('Six digit code').waitFor({ timeout: 15_000 }).catch(() => undefined)
    const sent = called('POST', '/api/auth/code').at(-1)
    check('a code is asked for with no session', sent?.status === 200 && !sent.bearer && !sent.cookie, `${JSON.stringify(sent)} ${await p.evaluate(() => document.body.innerText)}`)
    const code = new RegExp(`DEV sign-in code for \\+1${local}: (\\d{6})`).exec(readFileSync(process.env.SERVER_LOG, 'utf8'))?.[1]
    check('the server made a code for that number', !!code)
    await p.getByLabel('Six digit code').fill(code ?? '')
    // The sixth digit sends it. A new person lands on the profile form, or the waitlist when Impulse is full.
    await p.getByText(/^(Continue|Sign out)$/).first().waitFor({ timeout: 15_000 }).catch(() => undefined)
    const verified = called('POST', '/api/auth/verify').at(-1)
    check('the code is taken and the session comes back for the app to keep', verified?.status === 200 && (await p.evaluate(() => (localStorage.getItem('secret:impulse.session') ?? '').length)) >= 20)
    const mine = called('GET', '/api/me').at(-1)
    check('the new session is used as a bearer token at once', mine?.status === 200 && mine.bearer && !mine.cookie)
    await p.screenshot({ path: join(OUT, '7-after-sign-in.png') })
    await p.getByText('Sign out', { exact: true }).last().click()
    await p.getByLabel('Get started').waitFor({ timeout: 10_000 }).catch(() => undefined)
    check('signing out ends the session on the server and forgets it on the phone', called('POST', '/api/auth/signout').some((c) => c.status === 200) && (await p.evaluate(() => localStorage.getItem('secret:impulse.session'))) === null)
    await fresh.close()
  }

  // ---- Nothing the app asked for was refused ---------------------------------------------------------------------
  const refused = calls.filter((c) => c.status >= 400)
  check('no call the app made was refused or failed', refused.length === 0, JSON.stringify(refused.slice(0, 5)))
  check('every call named the app and carried the bearer token, and none a cookie', calls.every((c) => /^android\//.test(c.app ?? '') && !c.cookie) && calls.filter((c) => !['/api/version', '/api/config', '/api/auth/code', '/api/auth/verify'].includes(c.path)).every((c) => c.bearer))
  check('the page raised no error', errors.length === 0, errors.join(' | '))
} finally {
  await browser.close()
  front.close()
  front.closeAllConnections()
}
console.log(`\n${calls.length} calls to the server. ${failed ? `${failed} check(s) failed` : 'all checks passed'}`)
// The stream the app held open keeps a socket alive, so the end is said outright.
process.exit(failed ? 1 : 0)
