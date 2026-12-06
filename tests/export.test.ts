// The data export, as Instinct's: a zip of readable files the person asks for on /settings/export, is told about
// when it is ready, and downloads once after a fresh code. Read back with a zip reader of the test's own and with
// Info-ZIP's unzip, searched for anything that is never theirs to take (vault values, other people's words).
import { api, codesSent, fakeDist, hasDb, opts, person, reset, startServer, stopServer, stray, wa, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { closeDb, q } from '../src/db/pool.ts'
import { config } from '../src/config.ts'
import { identities, memory, schedules, type User } from '../src/db/repo.ts'
import { vault } from '../src/vault/vault.ts'
import { putObject } from '../src/storage/r2.ts'
import { runHandler } from '../src/runnow.ts'
import { decode } from '../src/db/changes.ts'
import { readyText } from '../src/export/flow.ts'
import { exportOf, shape, unzip } from './helpers/export.ts'

const saved = { template: config.whatsapp.signinTemplate, limits: process.env.IMPULSE_LIMITS, inline: process.env.IMPULSE_RUN_INLINE, worker: process.env.IMPULSE_WORKER }
before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  config.whatsapp.signinTemplate = 'impulse_signin'
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  config.whatsapp.signinTemplate = saved.template
  for (const [k, v] of [['IMPULSE_LIMITS', saved.limits], ['IMPULSE_RUN_INLINE', saved.inline], ['IMPULSE_WORKER', saved.worker]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  await stopServer()
  if (hasDb) await closeDb()
})

const said = (u: User, body: string, o: { dir?: 'in' | 'out'; kind?: string; meta?: unknown; at?: string; channel?: string } = {}) =>
  q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta, created_at) VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7)`, [u.id, o.channel ?? 'whatsapp', o.dir ?? 'in', o.kind ?? 'text', body, o.meta === undefined ? null : JSON.stringify(o.meta), o.at ?? new Date().toISOString()])

/** A stored file the conversation carries, as the app keeps it ("r2:" and its key). */
async function stored(u: User, name: string, data: Uint8Array, mime: string) {
  const key = `inbound/${u.id}/${name}`
  await putObject(key, data, mime)
  return { url: `r2:${key}`, mime, name }
}

/** Someone with a little of everything Impulse keeps, and values distinct enough to find anywhere. */
async function seed() {
  const sam = await person({ name: 'Sam Rao', timeZone: 'Asia/Kolkata' })
  const u = sam.u
  await q(`UPDATE users SET birth_date = '1990-04-14', gender = 'female', language = 'en', signup_place = 'Pune, Maharashtra, IN', training_opt_in = false WHERE id = $1`, [u.id])
  await identities.upsert(u.id, 'whatsapp', u.phone)
  await said(u, 'Hi Impulse, book me a table', { at: '2026-11-20T10:00:00Z' })
  await said(u, 'Done, a table for two at 8.', { dir: 'out', at: '2026-11-20T10:01:00Z' })
  await said(u, '# Not a heading\n---\n<script>alert(1)</script>\n=SUM(A1)', { at: '2026-11-21T10:00:00Z', channel: 'imessage' })
  const pic = await stored(u, 'pic.jpg', randomBytes(2000), 'image/jpeg')
  await said(u, '', { at: '2026-11-22T10:00:00Z', meta: { attachments: [pic] } })
  const voice = await stored(u, 'note.ogg', randomBytes(1500), 'audio/ogg')
  await said(u, 'What can you do for me?', { kind: 'voice_note', at: '2026-12-01T10:00:00Z', meta: { audio: voice } })
  await said(u, '482913 is your OTP for the payment of Rs 500 at a store. Do not share it.', { at: '2026-12-02T10:00:00Z' })
  // Their own words keep their own punctuation: the export rewrites nothing that was stored.
  await said(u, STORED_PUNCTUATION, { at: '2026-12-02T11:00:00Z' })
  await q(`INSERT INTO calls (id, user_id, medium, direction, peer, purpose, status, summary, started_at, ended_at) VALUES (gen_random_uuid()::text, $1, 'pstn', 'out', '+912222333444', $2, 'ended', 'They have a table at 8 for two.', '2026-11-20T10:00:30Z', '2026-11-20T10:03:30Z')`, [u.id, JSON.stringify({ purpose: 'Book a table for two' })])
  await memory.add(u.id, 'rule', 'Never book Ryanair')
  await memory.add(u.id, 'person', 'Allergic to peanuts', 'Priya (wife)', 'said')
  await memory.add(u.id, 'person', 'Works at Infosys and knows Rahul Mehta', 'priya', 'inferred')
  await memory.add(u.id, 'person', 'College friend', 'Rahul Mehta')
  // A common word in a note never makes a link: only a person's whole name does.
  await memory.add(u.id, 'fact', 'Lives in Pune', 'home')
  await memory.add(u.id, 'goal', 'Renewing the home insurance and calling Rahul about it', 'projects')
  await memory.add(u.id, 'preference', 'Prefers aisle seats', 'flights')
  await memory.add(u.id, 'observation', 'Flight 6E 204 on 12 Dec', 'google')
  await memory.add(u.id, 'howto', 'Log in with the OTP', 'swiggy.com')
  await memory.add(u.id, 'profile', 'Sam runs a bakery in Pune, in their words.')
  await memory.add(u.id, 'style', 'Checks the total before any payment', 'payments', 'inferred')
  await q(`INSERT INTO events (id, user_id, kind, payload, consumed_at) VALUES (gen_random_uuid()::text, $1, 'memory_forgotten', $2, now())`, [u.id, JSON.stringify({ kind: 'pattern', key: 'gym', text: 'Goes to the gym on Mondays' })])
  await q(`INSERT INTO events (id, user_id, kind, payload, consumed_at) VALUES (gen_random_uuid()::text, $1, 'consent', '{"setting":"trainingOptIn","value":false}', now())`, [u.id])
  await q(`INSERT INTO events (id, user_id, kind, payload, consumed_at) VALUES (gen_random_uuid()::text, $1, 'sign_in', $2, now())`, [u.id, JSON.stringify({ method: 'code', network: '203.0.113.9', agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', country: 'IN', city: 'Pune' })])
  await q(`INSERT INTO sessions (id, user_id, expires_at, method, network) VALUES ('sess-code-hash', $1, now() + interval '30 days', 'code', '203.0.113.9')`, [u.id])
  await q(`INSERT INTO days (user_id, day, text) VALUES ($1, '2026-11-20', '- 10:00 (WhatsApp) Booked a table for two.'), ($1, '2026-12-01', '- Asked what Impulse can do.')`, [u.id])
  await q(`INSERT INTO tasks (id, user_id, title, status, instructions, notes, result) VALUES ('task-sam', $1, 'Book a table', 'done', 'A table for two at 8', E'Called the restaurant\\n[paused at site] waiting for: nothing\\n[the person added] make it 8.30', 'Booked for 8.30')`, [u.id])
  await schedules.add({ userId: u.id, kind: 'cron', title: 'Market recap', cron: '15 19 * * 1-5', nextRunAt: new Date('2026-12-07T13:45:00Z'), instructions: 'Send a market recap' })
  const once = await schedules.add({ userId: u.id, kind: 'reminder', title: 'Call mum', cron: null, nextRunAt: new Date('2026-12-06T12:30:00Z'), instructions: 'Remind them to call mum' })
  await schedules.cancel(u.id, once)
  await q(`INSERT INTO pages (id, user_id, title, summary, is_public, r2_key) VALUES ('pg-trip', $1, 'Goa trip', 'Three days in Goa', false, 'pages/pg-trip.html')`, [u.id])
  await putObject('pages/pg-trip.html', '<p class="lede">Three days in Goa.</p>', 'text/html')
  await q(`INSERT INTO page_data (page_id, data) VALUES ('pg-trip', '{"e-1": {"what": "Boat", "amount": 40}}')`)
  await q(`INSERT INTO orders (id, user_id, item, seller, total, ordered_at, source) VALUES (gen_random_uuid()::text, $1, 'Masala wafers', 'QuickMart', '₹55', now(), 'task')`, [u.id])
  await q(`INSERT INTO invites (code, kind, owner_id, used) VALUES ('inv-sam', 'user', $1, 2)`, [u.id])
  await q(`INSERT INTO browser_sessions (id, user_id, title, started_at, ended_at) VALUES (gen_random_uuid()::text, $1, 'Order wafers', '2026-11-26T05:09:00Z', '2026-11-26T05:12:00Z')`, [u.id])
  await q(`INSERT INTO connectors (id, user_id, provider, account, sealed) VALUES (gen_random_uuid()::text, $1, 'github', 'samrao', '\\x00')`, [u.id])
  // indexed_at is set ahead of now for an account looked at daily: the export must not print it as a time it was read.
  const [conn] = await q<{ id: string }>(`INSERT INTO connectors (id, user_id, provider, account, indexed_at, scopes, sealed) VALUES (gen_random_uuid()::text, $1, 'google', 'sam@gmail.com', now() + interval '20 hours', ARRAY['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/calendar.readonly'], '\\x00') RETURNING id`, [u.id])
  await q(`INSERT INTO google_mail (connector_id, user_id, account, message_id, thread_id, at, sender, subject) VALUES ($1, $2, 'sam@gmail.com', 'm1', 't1', '2026-12-01T08:00:00Z', 'shop@example.com', '=HYPERLINK("http://evil"), "quoted"'), ($1, $2, 'sam@gmail.com', 'm2', 't2', '2026-12-02T08:00:00Z', 'a@example.com', 'Plain, with a comma')`, [conn!.id, u.id])
  await q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, all_day, title, status, updated) VALUES ($1, $2, 'sam@gmail.com', 'e1', '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z', true, '+cmd|calc', 'confirmed', now()), ($1, $2, 'sam@gmail.com', 'e2', '2026-12-12T09:00:00Z', '2026-12-12T10:00:00Z', false, '@mention -minus', 'tentative', now())`, [conn!.id, u.id])
  // Values that must never leave the vault.
  await vault.add(u.id, 'login', 'Blinkit', { username: 'sam.private.login', password: 'hunter2-correct-horse', totp_secret: 'JBSWY3DPEHPK3PXP' }, ['blinkit-secret-site.example'])
  await vault.add(u.id, 'card', 'Travel card', { name: 'SAM CARDHOLDER', number: '5555 5555 5555 4444', exp_month: '7', exp_year: '2031', zip: '560099' })

  // Someone else: their own things, a trusted link to Sam, and a group they share with Sam.
  const kim = await person({ name: 'Kim Lee' })
  await said(kim.u, 'kim-private-message-zebra')
  await memory.add(kim.u.id, 'person', 'kim-private-note-walrus', 'Kim friend')
  await q(`INSERT INTO connections (id, from_user_id, to_user_id, status, grant_text) VALUES (gen_random_uuid()::text, $1, $2, 'active', 'Free or busy only'), (gen_random_uuid()::text, $2, $1, 'active', 'Food preferences')`, [u.id, kim.u.id])
  await q(`INSERT INTO agent_messages (id, from_user_id, to_user_id, body) VALUES (gen_random_uuid()::text, $1, $2, 'Hi, this is the Impulse for Kim.')`, [kim.u.id, u.id])
  await q(`INSERT INTO groups (id, channel, external_id, name) VALUES ('grp-1', 'whatsapp', 'g1', 'Goa gang')`)
  await q(`INSERT INTO group_members (group_id, external_id, user_id) VALUES ('grp-1', $1, $2), ('grp-1', $3, $4)`, [u.phone, u.id, kim.u.phone, kim.u.id])
  await q(`INSERT INTO messages (id, group_id, channel, direction, kind, body, meta, created_at) VALUES (gen_random_uuid()::text, 'grp-1', 'whatsapp', 'in', 'text', 'sam-in-the-group', $1, '2026-12-03T10:00:00Z'), (gen_random_uuid()::text, 'grp-1', 'whatsapp', 'in', 'text', 'kim-in-the-group-giraffe', $2, '2026-12-03T10:01:00Z'), (gen_random_uuid()::text, 'grp-1', 'whatsapp', 'out', 'text', 'impulse-in-the-group', NULL, '2026-12-03T10:02:00Z')`, [JSON.stringify({ from: u.phone }), JSON.stringify({ from: kim.u.phone })])
  return { sam, kim }
}

/** A message of the person's own with the punctuation Impulse never writes itself, kept exactly as they wrote it. */
const STORED_PUNCTUATION = 'Note: bring the ID; thanks — Sam'
/** Stored values in the seed that hold such punctuation (a user agent has a semicolon), masked before the check. */
const STORED = [STORED_PUNCTUATION, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)']

/** Every file of a seeded person's export: prose as text, every list a table, a page in its folder. */
const LAYOUT = [
  'README.md', 'conversation.md', 'about-you.md', 'timeline/2026-11.md', 'timeline/2026-12.md', 'account.md',
  'memory.csv', 'tasks.csv', 'reminders.csv', 'orders.csv', 'sign-ins.csv', 'channels.csv', 'consents.csv', 'invites.csv', 'vault.csv',
  'trusted-people.csv', 'trusted-people-messages.csv', 'browser-sessions.csv', 'usage.csv', 'accounts.csv', 'pages.csv',
  'mail-index.csv', 'calendar-index.csv', 'pages/Goa trip/index.html', 'pages/Goa trip/entered.json',
]

test('the zip opens in unzip and holds every file of the layout for a person with a little of everything', opts, async () => {
  const { sam } = await seed()
  const x = await exportOf(sam.u.id)
  for (const f of LAYOUT) assert.ok(x.files.has(f), `${f} is in it`)
  const atts = [...x.files.keys()].filter((k) => k.startsWith('attachments/')).sort()
  assert.equal(atts.length, 3, `the picture, the voice note and its transcript: ${atts.join(', ')}`)
  assert.deepEqual([...x.files.keys()].filter((k) => !LAYOUT.includes(k) && !atts.includes(k)), [], 'nothing else')
  assert.match(atts.join(' '), /attachments\/2026-11\/image-[0-9a-f]{8}\.jpg/)
  const audio = atts.find((a) => a.endsWith('.ogg'))!
  assert.equal(x.text(audio.replace('.ogg', '.transcript.txt')), 'What can you do for me?\n')
  const dir = await mkdtemp(join(tmpdir(), 'impulse-export-test-'))
  try {
    await writeFile(join(dir, 'x.zip'), x.zip)
    assert.match(execFileSync('unzip', ['-t', join(dir, 'x.zip')], { encoding: 'utf8' }), /No errors detected/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  assert.equal(x.built.size, x.zip.length)
  const [row] = await q<{ status: string; size: number; r2_key: string; ok: boolean }>(`SELECT status, size::int AS size, r2_key, expires_at - ready_at = interval '7 days' AS ok FROM exports WHERE id = $1`, [x.exportId])
  assert.deepEqual(row, { status: 'ready', size: x.zip.length, r2_key: `exports/${sam.u.id}/${x.exportId}.zip`, ok: true })
  // Every table is UTF-8 with a byte order mark and CRLF line ends (what Excel, Numbers and Google Sheets open cleanly).
  for (const f of LAYOUT.filter((f) => f.endsWith('.csv'))) {
    const raw = x.files.get(f)!
    assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf], `${f} starts with the UTF-8 mark`)
    assert.ok(x.text(f).endsWith('\r\n'), `${f} ends its last row with CRLF`)
  }
})

test("nothing of another person's, no vault value and no bank code is anywhere in it", opts, async () => {
  const { sam, kim } = await seed()
  const x = await exportOf(sam.u.id)
  for (const secret of ['sam.private.login', 'hunter2', 'JBSWY3DPEHPK3PXP', 'SAM CARDHOLDER', '5555 5555', '560099', 'blinkit-secret-site', 'sealed', '482913', 'kim-private-message-zebra', 'kim-private-note-walrus', 'kim-in-the-group-giraffe', kim.u.phone, `tok-${sam.u.id}`, 'sess-code-hash']) {
    assert.ok(!x.all.includes(secret), `the export never holds "${secret}"`)
  }
  // Kim's name is Sam's to see (a trusted person), and what the two assistants wrote; Kim's number is not.
  assert.deepEqual(x.table('trusted-people.csv').rows.map((r) => [r.Name, r.Status, r['What your Impulse may share'], r['What theirs may share']]), [['Kim Lee', 'Connected', 'Free or busy only', 'Food preferences']])
  assert.deepEqual(x.table('trusted-people-messages.csv').rows.map((r) => [r.With, r.From, r.Message]), [['Kim Lee', 'Kim Lee’s Impulse', 'Hi, this is the Impulse for Kim.']])
  const history = x.text('conversation.md')
  const group = history.slice(history.indexOf('## Goa gang'))
  assert.ok(group.includes('sam-in-the-group') && group.includes('impulse-in-the-group'), 'their own words in the group, and Impulse\'s')
  // And Kim's export has nothing of Sam's.
  const theirs = await exportOf(kim.u.id)
  for (const mine of ['Ryanair', 'Market recap', 'Goa trip', 'Travel card', 'Book a table', 'sam-in-the-group', sam.u.phone]) assert.ok(!theirs.all.includes(mine), `Kim's export has no "${mine}"`)
})

/**
 * Every kind of personal data Impulse keeps lands somewhere in the export (AGENTS.md "People's data"), in plain
 * words. A kind added later without a place here is a gap: add it to the export and to this list together.
 */
test('every kind of personal data Impulse keeps has its place, in plain words', opts, async () => {
  const { sam } = await seed()
  const x = await exportOf(sam.u.id)
  const rows = (f: string) => x.table(f).rows
  const has = (f: string, want: Record<string, string | RegExp>) => rows(f).some((r) => Object.entries(want).every(([k, v]) => (typeof v === 'string' ? r[k] === v : v.test(r[k] ?? ''))))
  const account = x.text('account.md')
  const places: Array<[string, boolean]> = [
    ['profile', ['- **Name** Sam Rao', `- **Phone number** ${sam.u.phone}`, `- **Email** ${sam.u.email}`, `- **Impulse email address** ${sam.u.agentEmail}`, '- **Time zone** Asia/Kolkata', '- **Language** en', '- **Birthday** 1990-04-14', '- **Gender** female', '- **Where you signed up** Pune, Maharashtra, IN', '- **Status** Active'].every((l) => account.includes(l))],
    ['settings', ['- **Help improve Impulse** No', '- **Trusted people can reach your Impulse** Yes', '- **Spend without asking** Always asks first', '- **Age check** Birthday 1990-04-14, minimum age 18'].every((l) => account.includes(l))],
    ['channels', has('channels.csv', { Channel: 'Phone sign-in', Address: sam.u.phone }) && has('channels.csv', { Channel: 'WhatsApp', 'Last message from you': '2026-12-02 16:30' })],
    ['sign-ins', has('sign-ins.csv', { 'What happened': 'Signed up', Place: 'Pune, Maharashtra, IN' }) && has('sign-ins.csv', { 'What happened': 'Signed in with a phone code', Network: '203.0.113.9', Place: 'Pune, IN', Browser: /^Mozilla\/5\.0 \(iPhone/ }) && has('sign-ins.csv', { 'What happened': 'Still signed in, with a phone code', 'Signed in until': /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/ })],
    ['consents', has('consents.csv', { Setting: 'Help improve Impulse', Choice: 'Turned off' })],
    ['invites', has('invites.csv', { Link: 'Your own link', 'People who joined': '2' })],
    ['vault, by name only', has('vault.csv', { Name: 'Blinkit', Kind: 'Login' }) && has('vault.csv', { Name: 'Travel card', Kind: 'Card' })],
    ['messages, calls and groups', /\*\*Nov 20, 2026, 3:30 PM\*\* · \*\*You\*\*\n\nHi Impulse, book me a table/.test(x.text('conversation.md')) && /\*Impulse called \+912222333444 for you by phone, for 3 minutes\.\*/.test(x.text('conversation.md')) && x.text('conversation.md').includes('## Goa gang')],
    ['files from the conversation', [...x.files.keys()].some((k) => /^attachments\/2026-11\/image-[0-9a-f]{8}\.jpg$/.test(k))],
    ['the profile and what trusted people can ask for', /## Your life\n\nSam runs a bakery in Pune, in their words\.\n\n## What trusted people can ask for\n\n- Kim Lee · Free or busy only\n/.test(x.text('about-you.md'))],
    ['the timeline', /## Friday, Nov 20, 2026\n\n- 10:00 \(WhatsApp\) Booked a table for two\./.test(x.text('timeline/2026-11.md'))],
    ['notes about people, with how they are known', has('memory.csv', { Kind: 'Person', About: 'Priya (wife)', Note: 'Allergic to peanuts', 'How Impulse knows it': 'You told Impulse' }) && has('memory.csv', { Kind: 'Person', Note: 'Works at Infosys and knows Rahul Mehta', 'How Impulse knows it': 'Impulse inferred it' })],
    ['house rules', has('memory.csv', { Kind: 'House rule', Note: 'Never book Ryanair', 'How Impulse knows it': 'From your chats with Impulse' })],
    ['preferences', has('memory.csv', { Kind: 'Preference', About: 'Flights', Note: 'Prefers aisle seats' })],
    ['how they deal with Impulse', has('memory.csv', { Kind: 'How you deal with Impulse', About: 'Payments', 'How Impulse knows it': 'Impulse inferred it' })],
    ['how Impulse uses a website', has('memory.csv', { Kind: 'How Impulse uses a website', About: 'Swiggy.com', Note: 'Log in with the OTP' })],
    ['what was noticed in mail and calendar', has('memory.csv', { Kind: 'Noticed in your mail or calendar', About: '', Note: 'Flight 6E 204 on 12 Dec', 'How Impulse knows it': 'Noticed in your Google account' })],
    ['habits they had Impulse forget', has('memory.csv', { Kind: 'Habit you asked Impulse to forget', Note: 'Goes to the gym on Mondays' })],
    ['goals and facts', has('memory.csv', { Kind: 'Goal', About: 'Projects' }) && has('memory.csv', { Kind: 'About you', About: 'Home', Note: 'Lives in Pune' })],
    ['tasks', has('tasks.csv', { Task: 'Book a table', 'What was asked': 'A table for two at 8', Progress: 'Called the restaurant\nYou added this. Make it 8.30', Result: 'Booked for 8.30', Status: 'Done' })],
    ['reminders and routines', has('reminders.csv', { Reminder: 'Market recap', Kind: 'Routine', 'What it does': 'Send a market recap', 'Goes off': 'Every Monday, Tuesday, Wednesday, Thursday and Friday at 7:15 PM', Status: 'Running' }) && has('reminders.csv', { Reminder: 'Call mum', Kind: 'Reminder', Status: 'Stopped' })],
    ['orders', has('orders.csv', { Item: 'Masala wafers', Seller: 'QuickMart', Total: '₹55', Status: 'Placed', 'How Impulse knows it': 'Impulse placed it for you' })],
    ['trusted people and their messages', has('trusted-people.csv', { Name: 'Kim Lee' }) && has('trusted-people-messages.csv', { With: 'Kim Lee' })],
    ['browser sessions', has('browser-sessions.csv', { Started: '2026-11-26 10:39', Ended: '2026-11-26 10:42', 'For the task': 'Order wafers' })],
    ['usage each month', has('usage.csv', { Month: '2026-11', What: 'Browser sessions', Amount: '1', 'Counted in': 'Sessions', 'Days active': '1' }) && has('usage.csv', { Month: '2026-11', What: 'Time on calls', Amount: '180', 'Counted in': 'Seconds' }) && has('usage.csv', { Month: '2026-11', What: 'Messages on WhatsApp', Amount: '3', 'Days active': '2' })],
    ['pages and what was entered on them', has('pages.csv', { Title: 'Goa trip', About: 'Three days in Goa', File: 'pages/Goa trip/index.html', 'Who can open it': 'Only you', 'What people entered': 'pages/Goa trip/entered.json' }) && JSON.parse(x.text('pages/Goa trip/entered.json'))['e-1'].what === 'Boat'],
    ['connected accounts', has('accounts.csv', { Service: 'GitHub', Account: 'samrao', Working: 'Yes' }) && has('accounts.csv', { Service: 'Google Workspace', Account: 'sam@gmail.com', 'What Impulse may use': 'Gmail and Calendar' })],
    ['the mail index', has('mail-index.csv', { Date: '2026-12-01 13:30', Account: 'sam@gmail.com' })],
    ['the calendar index', has('calendar-index.csv', { Starts: '2026-12-10', Ends: '2026-12-11', 'All day': 'Yes', Status: 'Confirmed' }) && has('calendar-index.csv', { Starts: '2026-12-12 14:30', 'All day': 'No', Status: 'Tentative' })],
  ]
  assert.deepEqual(places.filter(([, ok]) => !ok).map(([what]) => what), [], 'every kind has its place')
  assert.ok(!x.text('tasks.csv').includes('[paused'), "a task's own bookkeeping lines are left out")
  assert.ok(!x.all.includes('Sam runs a bakery') || !x.text('memory.csv').includes('Sam runs a bakery'), 'the profile is about-you.md, not a note')
  const projects = rows('memory.csv').find((r) => r.About === 'Projects')!
  assert.equal(projects.Note, 'Renewing the home insurance and calling Rahul about it')
  assert.ok(!/last read/i.test(x.text('accounts.csv')), 'no time it was last read: Impulse reads nothing of the past')
})

test('what someone wrote cannot change the structure of a file, and CSV cells never run as formulas', opts, async () => {
  const { sam } = await seed()
  const x = await exportOf(sam.u.id)
  const history = x.text('conversation.md')
  assert.ok(history.includes('\\# Not a heading\n\\---\n\\<script\\>alert(1)\\</script\\>\n=SUM(A1)'), 'a heading, a rule and HTML are escaped')
  assert.ok(!/^# Not a heading/m.test(history) && !/^---\n<script>/m.test(history))
  assert.match(history, /---\n\*\*Nov 20, 2026, 3:30 PM\*\* · \*\*Impulse\*\*\n\n\*Impulse called \+912222333444 for you by phone, for 3 minutes\.\*\n\nBook a table for two\n\n> Transcript · They have a table at 8 for two\.\n/, 'a call, with what was said on it, in its place')
  // text() reads UTF-8 as a decoder does, the byte order mark set aside (the first test checks the mark itself).
  assert.equal(x.text('mail-index.csv'), 'Date,Subject,Account\r\n2026-12-01 13:30,"\'=HYPERLINK(""http://evil""), ""quoted""",sam@gmail.com\r\n2026-12-02 13:30,"Plain, with a comma",sam@gmail.com\r\n')
  assert.equal(x.text('calendar-index.csv'), "Starts,Ends,All day,Title,Status\r\n2026-12-10,2026-12-11,Yes,'+cmd|calc,Confirmed\r\n2026-12-12 14:30,2026-12-12 15:30,No,'@mention -minus,Tentative\r\n")
  const { csvCell } = await import('../src/export/md.ts')
  assert.deepEqual(['-1+2', '@x', '\tx', 'ok', 'a\nb', null, undefined, '+12025550100', '-5', '+1 202 555', '+1)x'].map(csvCell), ["'-1+2", "'@x", "'\tx", 'ok', '"a\nb"', '', '', '+12025550100', '-5', '+1 202 555', "'+1)x"])
})

test('past the size limit the oldest files are left out, and the README and the conversation say so', opts, async () => {
  const sam = await person({ timeZone: 'UTC' })
  for (const [i, day] of ['2026-09-01', '2026-10-01', '2026-11-01'].entries()) {
    const f = await stored(sam.u, `big-${i}.jpg`, randomBytes(20_000), 'image/jpeg')
    await said(sam.u, `photo ${i}`, { at: `${day}T10:00:00Z`, meta: { attachments: [f] } })
  }
  const gone = { url: `r2:inbound/${sam.u.id}/never-stored.jpg`, mime: 'image/jpeg' }
  await said(sam.u, 'a lost photo', { at: '2026-11-02T10:00:00Z', meta: { attachments: [gone] } })
  const whole = await exportOf(sam.u.id, { room: 4096 })
  assert.equal([...whole.files.keys()].filter((k) => k.endsWith('.jpg')).length, 3)
  const x = await exportOf(sam.u.id, { room: 4096, caps: { maxBytes: whole.built.size - 10_000 } })
  const jpgs = [...x.files.keys()].filter((k) => k.endsWith('.jpg')).sort()
  assert.deepEqual(jpgs.map((k) => k.split('/')[1]), ['2026-10', '2026-11'], 'the two newest went in')
  assert.ok(x.built.size <= whole.built.size - 10_000)
  assert.deepEqual([x.built.left, x.built.gone], [1, 1])
  assert.match(x.text('README.md'), /1 older file was left out, because the export reached its size limit of 2 GB\./)
  assert.match(x.text('README.md'), /1 file is no longer kept, so could not be added\./)
  const history = x.text('conversation.md')
  assert.match(history, /photo 0\n\n- image-[0-9a-f]{8}\.jpg \*\(left out of this export for its size\)\*/)
  assert.match(history, /photo 2\n\n- \[image-[0-9a-f]{8}\.jpg\]\(<attachments\/2026-11\//)
  assert.match(history, /a lost photo\n\n- image-[0-9a-f]{8}\.jpg \*\(no longer kept\)\*/)
})

test('a person with nothing yet gets every file, each table with its header, and a README that says the timeline starts later', opts, async () => {
  const sam = await person()
  const x = await exportOf(sam.u.id)
  for (const f of LAYOUT.filter((f) => !f.includes('timeline') && !f.includes('Goa'))) assert.ok(x.files.has(f), f)
  for (const f of LAYOUT.filter((f) => f.endsWith('.csv'))) assert.ok(x.table(f).header.length >= 3, `${f} has its header even when empty`)
  assert.deepEqual(x.table('memory.csv').rows, [])
  assert.match(x.text('README.md'), /Your timeline starts once Impulse has written down a day with you\./)
  assert.equal(x.text('about-you.md'), '# What Impulse knows about you\n\n## Your life\n\nImpulse has not written a profile of you yet. It writes one after you have used it for a day or so.\n\n## What trusted people can ask for\n\nNo trusted people are connected yet.\n')
  assert.match(x.text('conversation.md'), /No messages yet\./)
})

// ---- Asking for it, being told, and downloading it ---------------------------------------------------------

/** Someone who wrote on WhatsApp a minute ago, so Impulse can write back there. */
async function reachable() {
  const sam = await person({ timeZone: 'Asia/Kolkata' })
  await identities.upsert(sam.u.id, 'whatsapp', sam.u.phone)
  await said(sam.u, 'hello', { at: new Date(Date.now() - 60_000).toISOString() })
  return sam
}
const told = () => wa.sent.filter((m) => JSON.stringify(m).includes('data export is ready'))

test('asking makes one export and queues its job; asking again while it is prepared gives the same one', opts, async () => {
  const sam = await reachable()
  assert.equal((await api('/api/me/exports', { body: {} })).status, 401)
  const a = await api('/api/me/exports', { cookie: sam.cookie, body: {} })
  assert.equal(a.status, 200)
  assert.equal(a.data.export.status, 'preparing')
  const b = await api('/api/me/exports', { cookie: sam.cookie, body: {} })
  assert.equal(b.data.export.id, a.data.export.id, 'tapping twice makes one export')
  const jobs = await q<{ id: string; payload: { exportId: string } }>(`SELECT id, payload FROM jobs WHERE kind = 'export' AND user_id = $1`, [sam.u.id])
  assert.deepEqual(jobs, [{ id: `export:${a.data.export.id}`, payload: { exportId: a.data.export.id } }])
  const list = await api('/api/me/exports', { cookie: sam.cookie })
  assert.equal(list.data.current.id, a.data.export.id)
  assert.equal(list.data.history.length, 1)
})

test('five exports a day per person, then a plain sentence; another person is not held back', opts, async () => {
  delete process.env.IMPULSE_LIMITS
  const sam = await person()
  const kim = await person()
  for (let i = 0; i < 5; i++) {
    assert.equal((await api('/api/me/exports', { cookie: sam.cookie, body: {} })).status, 200)
    await q(`UPDATE exports SET status = 'failed' WHERE user_id = $1`, [sam.u.id])
  }
  const sixth = await api('/api/me/exports', { cookie: sam.cookie, body: {} })
  assert.equal(sixth.status, 429)
  assert.equal(sixth.data.error, 'You can ask for your data 5 times a day. Try again tomorrow.')
  assert.equal((await api('/api/me/exports', { cookie: kim.cookie, body: {} })).status, 200)
})

test('when it is ready the person is told once on their own app, however often the job runs', opts, async () => {
  const sam = await reachable()
  const id = (await api('/api/me/exports', { cookie: sam.cookie, body: {} })).data.export.id as string
  await runHandler('export', sam.u.id, { exportId: id })
  assert.equal(told().length, 1, JSON.stringify(wa.sent))
  assert.ok(JSON.stringify(told()[0]).includes(JSON.stringify(readyText()).slice(1, -1)))
  assert.doesNotMatch(readyText(), /[;:—](?!\/\/)/, 'no colons, semicolons or em dashes, the link aside')
  await runHandler('export', sam.u.id, { exportId: id })
  assert.equal(told().length, 1, 'a rebuild or a retry sends nothing more')
  const v = (await api('/api/me/exports', { cookie: sam.cookie })).data.current
  assert.equal(v.status, 'ready')
  assert.ok(v.size > 0 && v.expiresAt)
})

test('a failed build is marked failed and tells nobody; one prepared too long is shown as failed', opts, async () => {
  const sam = await reachable()
  const id = (await api('/api/me/exports', { cookie: sam.cookie, body: {} })).data.export.id as string
  // The page Impulse made is in storage no more and its stored body cannot be read: a build that cannot finish.
  await q(`INSERT INTO pages (id, user_id, title, kind, r2_key) VALUES ('pg-bad', $1, 'Bad guide', 'guide', 'pages/pg-bad.json')`, [sam.u.id])
  await putObject('pages/pg-bad.json', 'not json', 'application/json')
  await q(`UPDATE exports SET status = 'preparing' WHERE id = $1`, [id])
  await runHandler('export', sam.u.id, { exportId: id })
  // A guide that cannot be drawn is written as stored, so that much still works.
  assert.equal((await q<{ status: string }>(`SELECT status FROM exports WHERE id = $1`, [id]))[0]!.status, 'ready')
  const second = (await api('/api/me/exports', { cookie: sam.cookie, body: {} })).data.export.id as string
  await q(`UPDATE users SET status = 'deleted' WHERE id = $1`, [sam.u.id])
  wa.sent.length = 0
  await runHandler('export', sam.u.id, { exportId: second })
  const [row] = await q<{ status: string; error: string }>(`SELECT status, error FROM exports WHERE id = $1`, [second])
  assert.equal(row!.status, 'failed')
  assert.match(row!.error, /account is gone/)
  assert.equal(told().length, 0)
  await q(`UPDATE users SET status = 'active' WHERE id = $1`, [sam.u.id])
  const [old] = await q<{ id: string }>(`INSERT INTO exports (id, user_id, created_at) VALUES (gen_random_uuid()::text, $1, now() + interval '1 minute' - interval '3 hours') RETURNING id`, [sam.u.id])
  await q(`DELETE FROM exports WHERE id <> $1`, [old!.id])
  assert.equal((await api('/api/me/exports', { cookie: sam.cookie })).data.current.status, 'failed', 'its job is gone, so it says so')
})

test('downloading takes a fresh code; the right one gives a link that downloads once and then never again', opts, async () => {
  const sam = await reachable()
  const kim = await person()
  const id = (await api('/api/me/exports', { cookie: sam.cookie, body: {} })).data.export.id as string
  assert.equal((await api(`/api/me/exports/${id}/code`, { cookie: sam.cookie, body: {} })).status, 409, 'not before it is ready')
  await runHandler('export', sam.u.id, { exportId: id })
  assert.equal((await api(`/api/me/exports/${id}/code`, { cookie: kim.cookie, body: {} })).status, 404, "another person's export is not theirs to ask for")
  const sent = await api(`/api/me/exports/${id}/code`, { cookie: sam.cookie, body: {} })
  assert.deepEqual([sent.status, sent.data], [200, { via: 'sms' }], 'a number in North America gets a text first, as for sign-in')
  const code = codesSent.at(-1)!.code
  const wrong = await api(`/api/me/exports/${id}/download`, { cookie: sam.cookie, body: { code: code === '000000' ? '111111' : '000000' } })
  assert.deepEqual([wrong.status, wrong.data.error], [400, "That code isn't right."])
  assert.equal((await api(`/api/me/exports/${id}/download`, { cookie: kim.cookie, body: { code } })).status, 404)
  const ok = await api(`/api/me/exports/${id}/download`, { cookie: sam.cookie, body: { code } })
  assert.equal(ok.status, 200)
  const url = new URL(ok.data.url as string)
  assert.equal(url.pathname, '/api/exports/download')
  assert.equal((await api(`/api/me/exports/${id}/download`, { cookie: sam.cookie, body: { code } })).status, 400, 'the code is used up')
  // The link opens without a sign-in (an iPhone's Home Screen app and Safari share no cookies).
  const got = await fetch(`${(await import('./helpers/acct-standins.ts')).base}${url.pathname}${url.search}`)
  assert.equal(got.status, 200)
  assert.equal(got.headers.get('content-type'), 'application/zip')
  assert.match(got.headers.get('content-disposition') ?? '', /^attachment; filename="impulse-data-\d{4}-\d{2}-\d{2}\.zip"$/)
  assert.equal(got.headers.get('cache-control'), 'no-store')
  const files = unzip(new Uint8Array(await got.arrayBuffer()))
  assert.ok(files.has('README.md') && files.has('account.md'))
  const again = await fetch(`${(await import('./helpers/acct-standins.ts')).base}${url.pathname}${url.search}`)
  assert.equal(again.status, 410, 'once only')
  await again.text()
  // A link made for anything else is no download, and the download link is no secure-link page.
  const bad = await fetch(`${(await import('./helpers/acct-standins.ts')).base}/api/exports/download?t=nonsense`)
  assert.equal(bad.status, 404)
  await bad.text()
  const { createLink } = await import('../src/agent/links.ts')
  const other = await createLink(sam.u.id, 'card', { exportId: id })
  assert.equal((await fetch(`${(await import('./helpers/acct-standins.ts')).base}/api/exports/download?t=${other.token}`).then(async (r) => (await r.text(), r.status))), 404)
  const link = await createLink(sam.u.id, 'export', { exportId: id }, { ttlMs: 60_000 })
  assert.equal((await api(`/api/links/${link.token}`, { cookie: sam.cookie })).status, 410)
  // Expired: no code, no download.
  await q(`UPDATE exports SET expires_at = now() - interval '1 minute' WHERE id = $1`, [id])
  assert.equal((await api(`/api/me/exports/${id}/code`, { cookie: sam.cookie, body: {} })).status, 410)
  const late = await fetch(`${(await import('./helpers/acct-standins.ts')).base}/api/exports/download?t=${link.token}`)
  assert.equal(late.status, 410)
  await late.text()
})

test('on a copy that runs new jobs in place, asking builds the export straight after, with nothing in the jobs table', { ...opts, timeout: 30_000 }, async () => {
  process.env.IMPULSE_RUN_INLINE = '1'
  process.env.IMPULSE_WORKER = '0'
  try {
    const sam = await reachable()
    // In place, the build runs after the request's transaction commits and the answer does not wait for it. The
    // ready message is the last thing the job does, so the test waits for that message to be sent, not a time.
    const sent = new Promise<void>((resolve) => {
      const send = wa.send.bind(wa)
      wa.send = async (thread, message) => {
        const r = await send(thread, message)
        if (JSON.stringify(message).includes('data export is ready')) resolve()
        return r
      }
    })
    try {
      const r = await api('/api/me/exports', { cookie: sam.cookie, body: {} })
      assert.equal(r.status, 200)
      await sent
    } finally {
      delete (wa as { send?: unknown }).send
    }
    assert.equal((await api('/api/me/exports', { cookie: sam.cookie })).data.current.status, 'ready')
    assert.deepEqual(await q(`SELECT 1 FROM jobs WHERE kind = 'export'`), [])
    assert.equal(told().length, 1)
  } finally {
    delete process.env.IMPULSE_RUN_INLINE
    delete process.env.IMPULSE_WORKER
  }
})

test('the old one-file JSON download is gone, and the page hears of a change to its exports', opts, async () => {
  const sam = await person()
  assert.equal((await api('/api/me/export', { cookie: sam.cookie, body: {} })).status, 404)
  assert.deepEqual(decode(`e|u|${sam.u.id}|`), { what: 'e', scope: 'u', id: sam.u.id })
})



// ---- The format, file by file --------------------------------------------------------------------------------

/**
 * Every text file of a seeded person's export, its shape held in tests/fixtures/export-shape/. A change that
 * drifts from the format fails here, line by line. UPDATE_SHAPES=1 writes the copies again after a change to the
 * format that was meant.
 */
test('every file keeps the format: headings, headers, labels and line patterns, file by file', opts, async () => {
  const { sam } = await seed()
  // Notes written a millisecond apart would swap places from run to run: one time for all, so they go by kind.
  await q(`UPDATE memory_notes SET updated_at = '2026-12-05T10:00:00Z' WHERE user_id = $1`, [sam.u.id])
  const x = await exportOf(sam.u.id)
  const { mkdir, readFile } = await import('node:fs/promises')
  const { dirname } = await import('node:path')
  const dir = new URL('./fixtures/export-shape/', import.meta.url).pathname
  const mask = { [sam.u.phone]: '<phone>', [sam.u.email!]: '<email>', [sam.u.agentEmail!]: '<impulse-email>', ...Object.fromEntries(STORED.map((v) => [v, '<stored>'])) }
  assert.ok(x.text('conversation.md').includes(`\n${STORED_PUNCTUATION}\n`), 'their own words, as they wrote them')
  const texts = [...x.files.keys()].filter((k) => /\.(md|csv|txt|json)$/.test(k)).sort()
  assert.deepEqual(texts.map((k) => shape(k)), [...LAYOUT.filter((f) => !f.endsWith('.html')), 'attachments/2026-12/audio-<id>.transcript.txt'].sort())
  for (const k of texts) {
    const got = shape(x.text(k), mask)
    const file = dir + shape(k).replace(/[<>]/g, '_') + '.shape'
    if (process.env.UPDATE_SHAPES === '1') {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, got)
      continue
    }
    assert.equal(got, await readFile(file, 'utf8'), `${k} keeps its format`)
  }
})

/**
 * What Impulse writes in the export follows its own rule: no colon before a space, no semicolon and no long dash,
 * in any line or table header it composes. Read from the shapes, where stored data that has them is masked. A colon
 * in a time or a URL is not one ("2:09 AM", "https://"), and what people entered on a page is their own data.
 */
test('no line or header Impulse composes in the export has a colon before a space, a semicolon or a long dash', async () => {
  const { readdir, readFile } = await import('node:fs/promises')
  const dir = new URL('./fixtures/export-shape/', import.meta.url).pathname
  const files = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith('.shape') && !f.endsWith('entered.json.shape'))
  assert.ok(files.length >= 24, `the shapes are there (${files.length})`)
  const bad: string[] = []
  for (const f of files) {
    for (const [i, line] of (await readFile(dir + f, 'utf8')).split(/\r?\n/).entries()) if (/: |;|—|–/.test(line)) bad.push(`${f}:${i + 1} ${line}`)
  }
  assert.deepEqual(bad, [])
})

/**
 * The export gives no hint of how Impulse stores things: no file name or table header is a table's or a column's
 * name (from src/db/schema.ts), none has an underscore or a word run together in camelCase, and no cell holds an
 * internal id.
 */
test('no file name, header or cell shows the database: no column names, no underscores, no ids', opts, async () => {
  const { sam } = await seed()
  const x = await exportOf(sam.u.id)
  const { readFile } = await import('node:fs/promises')
  const schema = await readFile(new URL('../src/db/schema.ts', import.meta.url), 'utf8')
  // Every name the schema gives a table or column, as stored ("user_id") and as the code knows it ("userId").
  const names = new Set([...schema.matchAll(/(?:pgTable|text|integer|smallint|bigint|boolean|timestamp|jsonb|date|doublePrecision|bytea|varchar)\(\s*"([^"]+)"/g), ...schema.matchAll(/^\s+(\w+):\s*(?:text|integer|smallint|bigint|boolean|timestamp|jsonb|date|doublePrecision|bytea|varchar)\(/gm)].map((m) => m[1]!))
  assert.ok(names.has('user_id') && names.has('createdAt') && names.has('code_hash'), 'the schema was read')
  const bad: string[] = []
  // A header is checked against every name. A file name against the names a person would never use (with an
  // underscore or run together): the owner chose plain words such as tasks.csv and orders.csv, which a table shares.
  const plain = (what: string, s: string, all = true) => {
    if (s.includes('_') || /[a-z][A-Z]/.test(s) || (all ? names.has(s) : names.has(s) && /_|[a-z][A-Z]/.test(s))) bad.push(`${what} ${JSON.stringify(s)}`)
  }
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
  for (const path of x.files.keys()) {
    // Names chosen by the person (a page's title) are theirs: only the names Impulse gives are checked.
    for (const part of path.split('/').filter((p) => p !== 'Goa trip')) plain('file', part.replace(/\.[a-z]+$/, ''), false)
    if (!path.endsWith('.csv')) continue
    const t = x.table(path)
    for (const h of t.header) plain(`${path} header`, h)
    for (const r of t.rows) for (const [h, v] of Object.entries(r)) if (uuid.test(v)) bad.push(`${path} ${h} holds an id`)
  }
  assert.ok(!uuid.test(x.all), 'no id anywhere in the text files either')
  assert.deepEqual(bad, [])
})
