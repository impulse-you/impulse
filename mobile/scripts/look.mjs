// Looks at the app's screens without a phone: the app built for a browser, opened at a phone's size, with the
// server stood in for by made-up answers. It takes a picture of each screen, in light and in dark, so a screen can
// be compared with its reference while it is being built. It is not how the app is tested on a phone (that is Expo
// Go and the app's own build): a browser is not Android, and this shows layout, colours and words only.
//
//   cd mobile && npx expo export --platform web --output-dir dist-web && node scripts/look.mjs /tmp/impulse-look
//
// Every name, number and message below is made up.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, mkdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../package.json', import.meta.url))
const { chromium } = require('playwright-core')
const OUT = process.argv[2] ?? '/tmp/impulse-look'
const ONLY = process.argv[3]
const DIST = new URL('../dist-web/', import.meta.url).pathname
mkdirSync(OUT, { recursive: true })

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.ttf': 'font/ttf', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' }
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  const file = join(DIST, path)
  const real = existsSync(file) && extname(file) ? file : join(DIST, 'index.html')
  res.writeHead(200, { 'content-type': TYPES[extname(real)] ?? 'application/octet-stream' })
  res.end(await readFile(real))
})
await new Promise((r) => server.listen(0, r))
const base = `http://127.0.0.1:${server.address().port}`

const minutesAgo = (n) => new Date(Date.now() - n * 60_000).toISOString()
const ME = { user: { id: 'u1', phone: '+12025550142', name: 'Asha Rao', email: 'asha@example.com', status: 'active', agentEmail: 'asha@mail.impulse.you', timeZone: 'America/New_York', country: 'US', homeChannel: 'whatsapp', trainingOptIn: false, connectionsOn: true, autopayLimit: 0, currency: null, chatted: true, appInstalled: true }, channels: [{ channel: 'whatsapp', address: '+12025550142' }], numbers: { whatsapp: '+12025550100' } }
const TASKS = [
  { id: 't2-working', title: 'Prepare for your mentor chat', status: 'running', line: 'Your chat with Prateek is at 6 this evening.', at: minutesAgo(20), doc: { id: 'p3', title: 'Questions for your mentor chat' } },
  { id: 't3-waiting', title: 'Book a mentor slot before Friday', status: 'waiting_on_user', line: 'Which mentor slot should I book?', at: minutesAgo(40) },
  { id: 't1-suggested', title: 'Compare car insurance renewal options', status: 'suggested', line: 'Your policy renews on 24 December.', at: minutesAgo(60) },
]
const TASK = { ...TASKS[2], why: 'Your car insurance renews on 24 December, and last year it went up by a fifth when it renewed by itself.', noticedAt: minutesAgo(60 * 9), steps: [{ text: 'Find this year\u2019s renewal quote' }, { text: 'Compare three other insurers' }], offer: "Once you start it, I'll compare three quotes and report back.", updates: [{ text: 'Your insurer sent the renewal quote.', source: { label: 'Gmail, 9 Dec', kind: 'mail' }, at: minutesAgo(60 * 30) }], can: { start: true, hide: true, done: true, remind: true } }
const impulse = (id, min, text, more = {}) => ({ id, at: minutesAgo(min), from: 'impulse', channel: 'app', kind: 'text', text, ...more })
const CHAT = {
  more: false,
  busy: false,
  items: [
    impulse('m1', 9, 'Welcome to the app, Asha.'),
    impulse('m2', 9, 'It is the same Impulse you have been texting. From here on you can text me here too.'),
    impulse('m3', 8, 'I still remember everything, so pick up anything or ask whatever you need. We can keep going on the weekend plans whenever you are ready.'),
    impulse('m4', 8, 'Notifications are on now, so I can reach you even when the app is closed.'),
    { id: 'm5', cid: 'c5', at: minutesAgo(6), readAt: minutesAgo(6), from: 'me', channel: 'app', kind: 'text', text: 'Ok' },
    impulse('m6', 5, 'Here is the plan for *Saturday*:\n1. Brunch at 11\n2. The gallery at 2\n3. Dinner at 8'),
    { id: 'm7', cid: 'c7', at: minutesAgo(2), readAt: minutesAgo(2), from: 'me', channel: 'app', kind: 'text', text: 'What else can you do in the app?' },
    impulse('m8', 1, 'Same me, just in the app. Everything we did before still works, and I can reach you here when the app is closed.'),
  ],
}

/** The made-up server. `state` lets a screen change what it answers. */
function standIn(page, state) {
  return page.route('https://app.impulse.you/**', async (route) => {
    const req = route.request()
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'etag' }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const path = new URL(req.url()).pathname
    const json = (body, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (path === '/api/config') return json({ turnstileSiteKey: null, country: 'US', siteUrl: 'https://impulse.you', numbers: {} })
    if (path === '/api/auth/code') return json({ via: 'whatsapp' })
    if (path === '/api/auth/verify') return json({ token: 'tok-look', isNew: false, needsProfile: false, status: 'active' })
    if (path === '/api/me') return state.signedIn ? json(state.me ?? ME) : json({ error: 'Please sign in.' }, 401)
    if (path === '/api/chat') return json({ ...CHAT, ...(state.chat ?? {}) })
    if (path === '/api/connections') return json({ link: 'https://invite.impulse.you/j/tok_made_up', connectionsOn: true, contacts: [{ userId: 'u2', name: 'Meera Shah', phone: '+12025550111', status: 'active', connectionId: 'c1' }, ...(state.asking ? [{ userId: 'u3', name: 'Dev Mehta', phone: '+12025550112', status: 'pending_mine', connectionId: 'c2' }] : [])] })
    if (path === '/api/contacts') return json(state.book ? { connected: true, total: 214, people: [{ name: 'Kiran Bose', phone: '+12025550113', state: 'add' }, { name: 'Farah Khan', phone: '+12025550114', state: 'asked' }] } : { connected: false, total: 0, people: [] })
    if (path === '/api/contacts/list') return json({ more: true, next: 'x', items: [{ name: 'Bala', phone: '+12025550120' }, { name: 'Chitra Nair', phone: '+12025550121' }, { name: '+12025550122', phone: '+12025550122' }, { name: 'Dinesh', phone: '+12025550123' }, { name: 'Esha Roy', phone: '+12025550124' }] })
    if (path === '/api/connectors') return json({ connectors: [{ id: 'google', name: 'Google Workspace', connected: true, accounts: ['asha@example.com'], broken: [] }, { id: 'notion', name: 'Notion', connected: false, accounts: [], broken: [] }] })
    if (path === '/api/vault') return json({ items: [{ id: 'v1', section: 'login', label: 'Amazon', hint: null, sites: ['amazon.com'], fields: ['username', 'password'] }, { id: 'v2', section: 'card', label: 'Visa', hint: 'ending 4242', sites: [], fields: ['number'] }] })
    if (path === '/api/vault/v1') return json({ section: 'login', label: 'Amazon', sites: ['amazon.com'], fields: { username: 'asha' }, kept: ['password'] })
    if (path === '/api/me/exports') return json({ current: { id: 'e1', status: 'ready', createdAt: minutesAgo(90), readyAt: minutesAgo(60), expiresAt: minutesAgo(-60 * 24 * 6), size: 18400000, downloadedAt: null }, history: [] })
    if (path === '/api/pages') return json({ more: false, items: [{ id: 'p1', title: 'A weekend in the hills, two hotels compared', at: minutesAgo(60 * 24), kind: 'page', public: false, link: 'https://app.impulse.you/p/p1' }, { id: 'p2', title: 'A 7-day vegetarian meal plan', at: minutesAgo(60 * 24 * 10), kind: 'page', public: true, link: 'https://files.impulse.you/p2-meal-plan' }] })
    if (path === '/api/tasks') return json({ items: TASKS })
    if (path === '/api/tasks/t1-suggested') return json(TASK)
    if (path === '/api/questions/q1') return json({ id: 'q1', text: 'Which mentor slot should I book for you?', options: [{ label: 'Yogesh, Mon 8:20 PM', reason: 'Investor pitch mentor, two days before your call.' }, { label: 'Nrupul, Tue 8:00 PM', reason: 'Tech and finance mentor, one day before your call.' }], answered: false })
    if (path === '/api/chats') return json({ chats: [{ id: 'impulse', name: 'Impulse', isGroup: false, unread: 0 }, ...(state.groups ?? [])] })
    if (path === '/api/chat/search') return json({ items: [{ id: 's1', at: minutesAgo(60 * 30), from: 'impulse', text: 'Dinner is booked for 8 at the place by the lake.', thread: 'impulse', chat: 'Impulse' }, { id: 's2', at: minutesAgo(60 * 80), from: 'me', text: 'Can you move dinner to Saturday?', thread: 'g1', chat: 'Weekend trip' }] })
    if (path === '/api/chat/stream') return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: 'data: {"t":"ready"}\n\n' })
    return json({ ok: true })
  })
}

const browser = await chromium.launch()
const shots = []
async function look(name, { dark = false, signedIn = false, state = {}, act } = {}) {
  if (ONLY && !name.startsWith(ONLY)) return
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, colorScheme: dark ? 'dark' : 'light', hasTouch: true, isMobile: true })
  if (signedIn) await ctx.addInitScript(() => localStorage.setItem('secret:impulse.session', 'tok-look'))
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.log(`[${name}] page error: ${e.message}`))
  await standIn(page, { signedIn, ...state })
  await page.goto(base)
  await page.waitForTimeout(1200)
  if (act) await act(page)
  await page.waitForTimeout(500)
  const file = join(OUT, `${name}${dark ? '-dark' : ''}.png`)
  await page.screenshot({ path: file })
  shots.push(file)
  await ctx.close()
}

const toSignIn = async (page) => {
  await page.getByText('Tap anywhere to get started').click()
  await page.waitForTimeout(600)
}
const typeNumber = async (page) => {
  await toSignIn(page)
  await page.getByLabel('Phone number').fill('202 555 0142')
}
const toCode = async (page) => {
  await typeNumber(page)
  await page.getByText('Send code').click()
  await page.waitForTimeout(600)
}

for (const dark of [false, true]) {
  await look('1-welcome', { dark })
  await look('2-signin', { dark, act: typeNumber })
  await look('3-code', { dark, act: toCode })
  await look('4-home', { dark, signedIn: true })
  await look('5-home-working', { dark, signedIn: true, state: { chat: { busy: true, items: CHAT.items.slice(0, 7) } } })
  await look('8-settings', { dark, signedIn: true, act: async (page) => { await page.getByLabel('Settings').click(); await page.waitForTimeout(900) } })
  await look('9-search', { dark, signedIn: true, act: async (page) => { await page.getByLabel('Search', { exact: true }).click(); await page.waitForTimeout(900) } })
  await look('10-search-groups', { dark, signedIn: true, state: { groups: [{ id: 'g1', name: 'Weekend trip', isGroup: true, unread: 2, last: { text: 'Asha: I can drive', at: minutesAgo(30) } }] }, act: async (page) => { await page.getByLabel('Search', { exact: true }).click(); await page.waitForTimeout(900) } })
  await look('11-search-found', { dark, signedIn: true, act: async (page) => { await page.getByLabel('Search', { exact: true }).click(); await page.waitForTimeout(700); await page.getByLabel('Search conversations').fill('dinner'); await page.waitForTimeout(900) } })
  const toPeople = async (page) => { await page.getByLabel('Trusted people').click(); await page.waitForTimeout(1000) }
  await look('12-people-first', { dark, signedIn: true, act: toPeople })
  await look('13-people', { dark, signedIn: true, state: { book: true, asking: true }, act: toPeople })
  await look('14-contacts', { dark, signedIn: true, state: { book: true }, act: async (page) => { await toPeople(page); await page.getByText('See all 214 contacts').click(); await page.waitForTimeout(900) } })
  const withCards = [
    impulse('k1', 6, 'The app can find the people you know who are already on Impulse, so your Impulse and theirs can work together directly.'),
    impulse('k2', 6, 'Find the people you know on Impulse.', { card: { kind: 'contacts' } }),
    impulse('k3', 5, 'Turn on notifications for the Impulse app.', { card: { kind: 'notifications' } }),
    impulse('k4', 4, 'Connect Google in the Impulse app.', { card: { kind: 'connect', provider: 'google', name: 'Google Workspace' } }),
    impulse('k5', 3, 'A weekend in the hills', { card: { kind: 'file', page: 'p1', title: 'A weekend in the hills, two hotels compared', link: 'https://app.impulse.you/p/p1' } }),
  ]
  await look('15-cards', { dark, signedIn: true, state: { chat: { items: withCards } } })
  await look('24-choice-task', { dark, signedIn: true, state: { chat: { items: [impulse('c1', 5, 'Compare car insurance renewal options', { card: { kind: 'task', task: 't1-suggested' } }), impulse('c2', 4, 'Which mentor slot should I book for you?', { card: { kind: 'choice', question: 'q1' } })] } } })
  const toSettings = async (page) => { await page.getByLabel('Settings').click(); await page.waitForTimeout(900) }
  const row = (name) => async (page) => { await toSettings(page); await page.getByText(name, { exact: true }).click(); await page.waitForTimeout(1000) }
  await look('16-account', { dark, signedIn: true, act: row('Your account') })
  await look('17-privacy', { dark, signedIn: true, state: { book: true }, act: row('Privacy') })
  await look('18-connectors', { dark, signedIn: true, act: row('Connectors') })
  await look('19-vault', { dark, signedIn: true, act: row('Vault') })
  await look('22-tasks', { dark, signedIn: true, act: row('Tasks') })
  await look('23-task', { dark, signedIn: true, act: async (page) => { await row('Tasks')(page); await page.getByText('Compare car insurance renewal options', { exact: true }).last().click({ force: true }); await page.waitForTimeout(1000) } })
  await look('20-vault-item', { dark, signedIn: true, act: async (page) => { await row('Vault')(page); await page.getByText('Amazon', { exact: true }).last().click({ force: true }); await page.waitForTimeout(1000) } })
  await look('21-export', { dark, signedIn: true, act: async (page) => { await row('Privacy')(page); await page.getByText('Download my data', { exact: true }).last().click({ force: true }); await page.waitForTimeout(1000) } })
  await look('6-profile', { dark, signedIn: true, state: { me: { ...ME, user: { ...ME.user, name: null, email: null } } } })
  await look('7-waitlist', { dark, signedIn: true, state: { me: { ...ME, user: { ...ME.user, status: 'waitlist' } } } })
}

await browser.close()
server.close()
console.log(shots.join('\n'))
