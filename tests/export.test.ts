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
import { seal } from '../src/vault/kms.ts'
import { mediaUrl } from '../src/storage/media.ts'
import { trustedLink } from '../src/web/hosts.ts'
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
  await q(`UPDATE users SET birth_date = '1990-04-14', language = 'en', signup_place = 'Pune, Maharashtra, IN', training_opt_in = false, home_channel = 'whatsapp', app_installed_at = '2026-11-23T10:00:00Z', app_seen_at = '2026-12-04T10:00:00Z', country = 'IN', gender = 'non_binary', proactive = '{"off":["follow_ups"]}' WHERE id = $1`, [u.id])
  await identities.upsert(u.id, 'whatsapp', u.phone)
  await said(u, 'Hi Impulse, book me a table', { at: '2026-11-20T10:00:00Z' })
  await said(u, 'Done, a table for two at 8.', { dir: 'out', at: '2026-11-20T10:01:00Z' })
  // A file Impulse made on a task and sent as a link to its signed address, which stops working: the export links
  // the file itself. A link to someone else's file stays as it was.
  await said(u, `Here is your boarding pass, at ${mediaUrl(`files/${u.id}/task-sam/boarding-pass.pdf`)} and ${mediaUrl('files/someone-else/x.pdf')}`, { dir: 'out', at: '2026-11-20T10:02:00Z' })
  await said(u, '# Not a heading\n---\n<script>alert(1)</script>\n=SUM(A1)', { at: '2026-11-21T10:00:00Z', channel: 'imessage' })
  const pic = await stored(u, 'pic.jpg', randomBytes(2000), 'image/jpeg')
  await said(u, '', { at: '2026-11-22T10:00:00Z', meta: { attachments: [pic], forwarded: true } })
  await q(`INSERT INTO message_state (user_id, message_id, starred_at) SELECT $1, id, now() FROM messages WHERE user_id = $1 AND body = 'Done, a table for two at 8.'`, [u.id])
  // A message they removed from their own chat is still kept, so it is theirs to get back, marked as removed.
  await q(`INSERT INTO message_state (user_id, message_id, hidden) SELECT $1, id, true FROM messages WHERE user_id = $1 AND body LIKE '# Not a heading%'`, [u.id])
  const voice = await stored(u, 'note.ogg', randomBytes(1500), 'audio/ogg')
  await said(u, 'What can you do for me?', { kind: 'voice_note', at: '2026-12-01T10:00:00Z', meta: { audio: voice } })
  await said(u, '482913 is your OTP for the payment of Rs 500 at a store. Do not share it.', { at: '2026-12-02T10:00:00Z' })
  // Their own words keep their own punctuation: the export rewrites nothing that was stored.
  await said(u, STORED_PUNCTUATION, { at: '2026-12-02T11:00:00Z' })
  await q(`INSERT INTO calls (id, user_id, medium, direction, peer, purpose, status, summary, started_at, ended_at) VALUES (gen_random_uuid()::text, $1, 'pstn', 'out', '+912222333444', $2, 'ended', 'They have a table at 8 for two.', '2026-11-20T10:00:30Z', '2026-11-20T10:03:30Z'), (gen_random_uuid()::text, $1, 'pstn', 'out', '+912222555666', $3, 'failed', NULL, '2026-11-20T11:00:00Z', '2026-11-20T11:00:40Z')`, [u.id, JSON.stringify({ purpose: 'Book a table for two' }), JSON.stringify({ purpose: 'Ask about a cake' })])
  // An email to their Impulse address: the message keeps 4,000 characters, what woke Impulse keeps more.
  const letter = `${'Dear Sam, '.repeat(450)}END-OF-THE-LONG-LETTER`
  await said(u, `From shop@example.com: Your receipt\n${letter.slice(0, 4000)}`, { kind: 'email', channel: 'email', at: '2026-11-24T10:00:00Z', meta: { messageId: '<receipt-1@example.com>', from: 'shop@example.com' } })
  await q(`INSERT INTO events (id, user_id, kind, payload, consumed_at) VALUES (gen_random_uuid()::text, $1, 'email', $2, now())`, [u.id, JSON.stringify({ from: 'shop@example.com', subject: 'Your receipt', text: letter, messageId: '<receipt-1@example.com>', attachments: [] })])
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
  await memory.add(u.id, 'howto', 'Use browser_click on #login, then browser_read the cart', 'blinkit.com')
  await memory.add(u.id, 'profile', 'Sam runs a bakery in Pune, in their words.')
  await memory.add(u.id, 'style', 'Checks the total before any payment', 'payments', 'inferred')
  await q(`INSERT INTO events (id, user_id, kind, payload, consumed_at) VALUES (gen_random_uuid()::text, $1, 'memory_forgotten', $2, now())`, [u.id, JSON.stringify({ kind: 'pattern', key: 'gym', text: 'Goes to the gym on Mondays' })])
  await q(`INSERT INTO events (id, user_id, kind, payload, consumed_at) VALUES (gen_random_uuid()::text, $1, 'consent', '{"setting":"trainingOptIn","value":false}', now())`, [u.id])
  await q(`INSERT INTO events (id, user_id, kind, payload, consumed_at) VALUES (gen_random_uuid()::text, $1, 'sign_in', $2, now())`, [u.id, JSON.stringify({ method: 'code', network: '203.0.113.9', agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', country: 'IN', city: 'Pune' })])
  // What Impulse waits on them for, outside a task, and how they keep their chat with Impulse in the app.
  await q(`INSERT INTO open_loops (id, user_id, about, need, channel, opened_at, nudged_at) VALUES ('loop-1', $1, 'the wafers order', 'the delivery address', 'whatsapp', '2026-11-26T04:30:00Z', '2026-11-26T08:30:00Z')`, [u.id])
  await q(`INSERT INTO chat_state (user_id, thread, pinned_at, muted) VALUES ($1, 'impulse', '2026-11-27T04:30:00Z', true)`, [u.id])
  await q(`INSERT INTO sessions (id, user_id, expires_at, method, network) VALUES ('sess-code-hash', $1, now() + interval '30 days', 'code', '203.0.113.9')`, [u.id])
  await q(`INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth) VALUES (gen_random_uuid()::text, $1, 'sess-code-hash', 'https://push.example/endpoint-otter', 'key-otter', 'auth-otter')`, [u.id])
  await q(`INSERT INTO questions (id, user_id, message_id, thread_key, text, kind, answer, answered_at, created_at) VALUES (gen_random_uuid()::text, $1, '', '', 'Pay ₹55 to QuickMart for masala wafers', 'purchase', true, '2026-11-25T10:05:00Z', '2026-11-25T10:00:00Z')`, [u.id])
  await q(`INSERT INTO days (user_id, day, text) VALUES ($1, '2026-11-20', '- 10:00 (WhatsApp) Booked a table for two.'), ($1, '2026-12-01', '- Asked what Impulse can do.')`, [u.id])
  await q(`INSERT INTO tasks (id, user_id, channel, title, status, instructions, notes, result) VALUES ('task-sam', $1, 'whatsapp', 'Book a table', 'done', 'A table for two at 8', E'Called the restaurant\\n[paused at site] waiting for: nothing\\n[the person added] make it 8.30', 'Booked for 8.30')`, [u.id])
  await schedules.add({ userId: u.id, kind: 'cron', title: 'Market recap', cron: '15 19 * * 1-5', nextRunAt: new Date('2026-12-07T13:45:00Z'), instructions: 'Send a market recap' })
  const once = await schedules.add({ userId: u.id, kind: 'reminder', title: 'Call mum', cron: null, nextRunAt: new Date('2026-12-06T12:30:00Z'), instructions: 'Remind them to call mum' })
  await schedules.cancel(u.id, once)
  // Instructions Impulse wrote for itself name its tools; a task's notes name stored files, ids and tools.
  await schedules.add({ userId: u.id, kind: 'watch', title: 'Flight 6E 204', cron: '0 6 * * *', nextRunAt: new Date('2026-12-08T00:30:00Z'), instructions: 'Check the flight (web_search) and if it is late call them (call_person), or start_task to rebook.' })
  await putObject(`files/${u.id}/task-notes/summary.pdf`, 'the summary', 'application/pdf')
  await q(`INSERT INTO tasks (id, user_id, title, status, notes, result) VALUES ('task-notes', $1, 'Watch the video', 'done', $2, $3)`, [u.id, `Opened ${voice.url} with watch_video\nTook shots/${u.id}/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d.png after browser_type\nAsked (ask_person) about 0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f`, `Saved as files/${u.id}/task-notes/summary.pdf, see https://example.com/a_b/0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f`])
  await q(`INSERT INTO events (id, user_id, kind, payload, created_at) VALUES (gen_random_uuid()::text, $1, 'mail_reply', $2, '2026-12-03T04:30:00Z')`, [u.id, JSON.stringify({ scheduleId: 'sched-x', about: 'the refund from the bank', account: 'sam@gmail.com', mail: [{ id: 'r1', from: 'refunds@bank.example', subject: 'Your refund is on its way', snippet: 'We have sent the money back' }] })])
  await q(`INSERT INTO schedules (id, user_id, kind, title, payload) VALUES (gen_random_uuid()::text, $1, 'place', 'Home', $2), (gen_random_uuid()::text, $1, 'mail', 'The refund from the bank', $3)`, [u.id, JSON.stringify({ lat: 18.52, lon: 73.85, radius: 200, on: 'arrive', instructions: 'Remind me to water the plants' }), JSON.stringify({ instructions: 'The refund from the bank', mail: { about: 'the refund from the bank', from: 'refunds@bank.example', thread: 'thread-otter', seen: [], since: 0, checkedAt: 0, until: Date.parse('2026-12-20T06:30:00Z') } })])
  await q(`INSERT INTO pages (id, user_id, title, summary, is_public, r2_key, made_for, image_key) VALUES ($2, $1, 'Goa trip', 'Three days in Goa', false, $3, 'Priya', $4)`, [u.id, PAGE_ID, `pages/${PAGE_ID}.html`, `pages/${PAGE_ID}-made-ab12cd34.jpg`])
  await putObject(`pages/${PAGE_ID}-made-ab12cd34.jpg`, PICTURE, 'image/jpeg')
  // Files Impulse made or saved for them that no message carries.
  await putObject(`files/${u.id}/task-sam/boarding-pass.pdf`, 'the boarding pass', 'application/pdf')
  await putObject(`files/${u.id}/0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f`, 'the invoice', 'application/pdf', { name: 'invoice.pdf' })
  await putObject(`images/${u.id}/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d.png`, 'a picture Impulse made', 'image/png')
  await putObject(`shots/${u.id}/never-sent.png`, 'a screenshot while working', 'image/png')
  await putObject(`pages/${PAGE_ID}.html`, '<p class="lede">Three days in Goa.</p>', 'text/html')
  await q(`INSERT INTO page_data (page_id, data) VALUES ($1, '{"e-1": {"what": "Boat", "amount": 40}}')`, [PAGE_ID])
  await q(`INSERT INTO orders (id, user_id, item, seller, total, ordered_at, source) VALUES (gen_random_uuid()::text, $1, 'Masala wafers', 'QuickMart', '₹55', now(), 'task')`, [u.id])
  await q(`INSERT INTO invites (code, kind, owner_id, used) VALUES ('inv-sam', 'user', $1, 2)`, [u.id])
  await q(`INSERT INTO connect_links (token, user_id) VALUES ('_ab-_cd_', $1), ('link-sam-old', $1)`, [u.id])
  await q(`UPDATE connect_links SET revoked_at = now() WHERE token = 'link-sam-old'`)
  await q(`INSERT INTO browser_sessions (id, user_id, title, started_at, ended_at) VALUES (gen_random_uuid()::text, $1, 'Order wafers', '2026-11-26T05:09:00Z', '2026-11-26T05:12:00Z')`, [u.id])
  await q(`INSERT INTO connectors (id, user_id, provider, account, scopes, sealed) VALUES (gen_random_uuid()::text, $1, 'github', 'samrao', ARRAY['repo','read:user'], '\\x00')`, [u.id])
  // indexed_at is set ahead of now for an account looked at daily: the export must not print it as a time it was read.
  const [conn] = await q<{ id: string }>(`INSERT INTO connectors (id, user_id, provider, account, indexed_at, scopes, sealed) VALUES (gen_random_uuid()::text, $1, 'google', 'sam@gmail.com', now() + interval '20 hours', ARRAY['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/calendar.readonly'], '\\x00') RETURNING id`, [u.id])
  await q(`INSERT INTO google_mail (connector_id, user_id, account, message_id, thread_id, at, sender, subject, snippet, labels) VALUES ($1, $2, 'sam@gmail.com', 'm1', 't1', '2026-12-01T08:00:00Z', 'shop@example.com', '=HYPERLINK("http://evil"), "quoted"', NULL, '{INBOX,STARRED,UNREAD,Label_otter}'), ($1, $2, 'sam@gmail.com', 'm2', 't2', '2026-12-02T08:00:00Z', 'a@example.com', 'Plain, with a comma', NULL, '{}')`, [conn!.id, u.id])
  await q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, all_day, title, location, status, updated) VALUES ($1, $2, 'sam@gmail.com', 'e1', '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z', true, '+cmd|calc', NULL, 'confirmed', now()), ($1, $2, 'sam@gmail.com', 'e2', '2026-12-12T09:00:00Z', '2026-12-12T10:00:00Z', false, '@mention -minus', 'Cafe Mondegar, Mumbai', 'tentative', now())`, [conn!.id, u.id])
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
  await q(`UPDATE group_members SET trusted = true, joined_at = '2026-12-03T04:00:00Z' WHERE user_id = $1`, [u.id])
  // A request to someone not on Impulse yet, and a file Kim's Impulse sent, sealed for the two of them.
  await q(`INSERT INTO connections (id, from_user_id, to_user_id, to_phone, status, grant_text, created_at) VALUES (gen_random_uuid()::text, $1, NULL, '+447700900123', 'pending', 'Free or busy only', '2026-11-28T04:30:00Z')`, [u.id])
  const sharedKey = `shared/${kim.u.id}/${u.id}/2b3c4d5e-6f70-4182-93a4-b5c6d7e8f901`
  await putObject(sharedKey, await seal({ data: Buffer.from('the menu').toString('base64'), type: 'application/pdf', name: 'menu.pdf' }, `share:${kim.u.id}:${u.id}`), 'application/octet-stream')
  await q(`INSERT INTO agent_messages (id, from_user_id, to_user_id, body, file_key, created_at) VALUES (gen_random_uuid()::text, $1, $2, 'The menu (shared with Kim permission)', $3, '2026-12-04T04:30:00Z')`, [kim.u.id, u.id, sharedKey])
  return { sam, kim }
}

/** A page's picture, a few bytes standing in for a JPEG. */
const PICTURE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])

/** The seed's page id, shaped as production's are (a UUID), so the hiding check sees what a real export holds. */
const PAGE_ID = '3f2a9c1e-7b4d-4e8a-9c2f-5d6e7f8a9b0c'

/** A message of the person's own with the punctuation Impulse never writes itself, kept exactly as they wrote it. */
const STORED_PUNCTUATION = 'Note: bring the ID; thanks — Sam'
/** Stored values in the seed that hold such punctuation (a user agent has a semicolon), masked before the check. */
const STORED = [STORED_PUNCTUATION, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', 'From shop@example.com: Your receipt']

/** Every file of a seeded person's export: prose as text, every list a table, a page in its folder. */
const LAYOUT = [
  'README.md', 'to-read/conversation.md', 'to-read/about-you.md', 'to-read/timeline/2026-11.md', 'to-read/timeline/2026-12.md', 'to-read/account.md',
  'lists/what-impulse-remembers.csv', 'lists/things-impulse-did-for-you.csv', 'lists/reminders-and-routines.csv', 'lists/your-decisions.csv', 'lists/purchases-and-bookings.csv',
  'lists/sign-ins.csv', 'lists/your-choices.csv', 'lists/trusted-people.csv', 'lists/browser-use.csv', 'lists/monthly-summary.csv',
  'lists/your-pages.csv', 'lists/mail-and-calendar-index.csv', 'files/your-pages/Goa trip/index.html', 'files/your-pages/Goa trip/entered.json', 'files/your-pages/Goa trip/picture-1.jpg',
]

test('the zip opens in unzip and holds every file of the layout for a person with a little of everything', opts, async () => {
  const { sam } = await seed()
  const x = await exportOf(sam.u.id)
  for (const f of LAYOUT) assert.ok(x.files.has(f), `${f} is in it`)
  const atts = [...x.files.keys()].filter((k) => k.startsWith('files/from-your-conversation/')).sort()
  assert.equal(atts.length, 5, `the picture, the voice note, its transcript, the boarding pass sent as a link and the file from Kim: ${atts.join(', ')}`)
  const saved = [...x.files.keys()].filter((k) => k.startsWith('files/saved-for-you/'))
  assert.equal(saved.length, 3, `the invoice, the picture and the task's summary: ${saved.join(', ')}`)
  assert.deepEqual([...x.files.keys()].filter((k) => !LAYOUT.includes(k) && !atts.includes(k) && !saved.includes(k)), [], 'nothing else')
  assert.match(atts.join(' '), /files\/from-your-conversation\/2026-11\/image-[0-9a-f]{8}\.jpg/)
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
  for (const secret of ['sam.private.login', 'hunter2', 'JBSWY3DPEHPK3PXP', 'SAM CARDHOLDER', '5555 5555', '560099', 'blinkit-secret-site', 'sealed', '482913', 'kim-private-message-zebra', 'kim-private-note-walrus', 'kim-in-the-group-giraffe', `tok-${sam.u.id}`, 'sess-code-hash', 'otter']) {
    assert.ok(!x.all.includes(secret), `the export never holds "${secret}"`)
  }
  // Kim's name and number are Sam's to see (a trusted person Sam gave Impulse), and what the two assistants wrote.
  // The number is there only: never beside what Kim wrote in the group.
  assert.deepEqual(x.table('lists/trusted-people.csv').rows.filter((r) => r.Name === 'Kim Lee').map((r) => [r.Name, r['Their number'], r['Where things stand'], r['What your Impulse may share'], r['What theirs may share']]), [['Kim Lee', kim.u.phone, 'Connected', 'Free or busy only', 'Food preferences']])
  for (const [f] of x.files) if (f !== 'lists/trusted-people.csv' && !f.startsWith('files/from-')) assert.ok(!x.text(f).includes(kim.u.phone), `Kim's number is only in the trusted people list, not in ${f}`)
  const history = x.text('to-read/conversation.md')
  const group = history.slice(history.indexOf('## Goa gang'))
  assert.ok(group.includes('sam-in-the-group') && group.includes('impulse-in-the-group'), 'their own words in the group, and Impulse\'s')
  // And Kim's export has nothing of Sam's.
  const theirs = await exportOf(kim.u.id)
  for (const mine of ['Ryanair', 'Market recap', 'Goa trip', 'Travel card', 'Book a table', 'sam-in-the-group', 'refunds@bank.example', 'Cafe Mondegar']) assert.ok(!theirs.all.includes(mine), `Kim's export has no "${mine}"`)
  assert.deepEqual(theirs.table('lists/trusted-people.csv').rows.map((r) => [r.Name, r['Their number']]), [['Sam Rao', sam.u.phone]], 'Sam is Kim\'s trusted person, by name and number, and nothing of Sam\'s request to someone else')
  assert.ok(theirs.text('to-read/conversation.md').includes('The menu (shared with Kim permission)'), 'what Kim\'s Impulse sent is in Kim\'s export too')
  assert.ok(!theirs.all.includes('+447700900123'), 'the number Sam asked to connect is Sam\'s')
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
  const account = x.text('to-read/account.md')
  const history = x.text('to-read/conversation.md')
  const keys = [...x.files.keys()]
  const places: Array<[string, boolean]> = [
    ['profile, with codes in words', ['- **Name** Sam Rao', `- **Phone number** ${sam.u.phone}`, `- **Email** ${sam.u.email}`, `- **Impulse email address** ${sam.u.agentEmail}`, '- **Time zone** Asia/Kolkata', '- **Country** India', '- **Language** English', '- **Birthday** 1990-04-14', '- **Gender** Non-binary', '- **Where you signed up** Pune, Maharashtra, India', '- **Status** Using Impulse'].every((l) => account.includes(l))],
    ['settings', ['- **Help improve Impulse** No', '- **Trusted people can reach your Impulse** Yes', '- **Spend without asking** Always asks first', '- **Unasked messages turned off** follow-ups', '- **Age check** Birthday 1990-04-14, minimum age 18'].every((l) => account.includes(l))],
    ['the app on their phone and its notifications', ['- **First app you chose to message Impulse on** WhatsApp', '- **First opened the Impulse app on a phone** ', '- **Last opened the Impulse app** Dec 4, 2026 at 3:30 PM', '- **Notifications from the Impulse app** On for 1 device'].every((l) => account.includes(l))],
    ['ways they reach Impulse, as sentences', account.includes(`## Ways you reach Impulse\n\n- You sign in with your phone number ${sam.u.phone}, since `) && new RegExp(`- WhatsApp, as \\${sam.u.phone}, linked on [^.]+\\. Your last message there was on Dec 2, 2026 at 4:30 PM\\.`).test(account)],
    ['invite links, as sentences', /## Your links\n\n- Your own invite link, with no limit, at <https?:\/\/\S+\/invite\/inv-sam>\. Made on [^.]+\. 2 people joined with it\./.test(account)],
    ['their link for people to connect with them, the one that works, exactly', account.includes(`- Your link for people to connect with you as trusted people, at <${trustedLink('_ab-_cd_')}>. Made on `) && !account.includes('link-sam-old')],
    ['vault, by name only, as sentences', account.includes('- Blinkit, a login, added on ') && account.includes('- Travel card, a card, added on ')],
    ['connected accounts, permissions in words', /- GitHub, samrao, connected on [^.]+\. It allowed Impulse to use 2 more permissions\. It works\./.test(account) && /- Google Workspace, sam@gmail\.com, connected on [^.]+\. Impulse may use Gmail and Calendar\. It allowed Impulse to read your mail and read your calendars\. It works\./.test(account)],
    ['sign-ins', has('lists/sign-ins.csv', { 'What happened': 'Signed up', Place: 'Pune, Maharashtra, India' }) && has('lists/sign-ins.csv', { 'What happened': 'Signed in with a phone code', 'Connected from': '203.0.113.9', Place: 'Pune, India', Browser: /^Mozilla\/5\.0 \(iPhone/ }) && has('lists/sign-ins.csv', { 'What happened': 'Still signed in, with a phone code', 'Signed in until': /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/ })],
    ['privacy choices, now and every change', has('lists/your-choices.csv', { When: 'Now', 'What you chose': 'Help improve Impulse is off' }) && has('lists/your-choices.csv', { 'What you chose': 'Turned off Help improve Impulse', When: /^\d{4}-/ })],
    ['their choice for each group chat', has('lists/your-choices.csv', { When: '2026-12-03 09:30', 'What you chose': 'Joined Goa gang, and let it reach your Impulse' })],
    ['how they keep each chat in the app', has('lists/your-choices.csv', { When: '2026-11-27 10:00', 'What you chose': 'Pinned your chat with Impulse in the app' }) && has('lists/your-choices.csv', { When: 'Now', 'What you chose': 'Your chat with Impulse is muted in the app' })],
    ['each time they asked for their data', has('lists/your-choices.csv', { 'What you chose': /^Asked for a copy of your data, and it was being prepared$/ })],
    ['messages, calls and groups, each with its app', /\*\*Nov 20, 2026, 3:30 PM\*\* · \*\*You\*\* · WhatsApp\n\nHi Impulse, book me a table/.test(history) && /\*\*Nov 21, 2026, 3:30 PM\*\* · \*\*You\*\* · iMessage\n/.test(history) && /\*Impulse called \+912222333444 for you by phone, for 3 minutes\.\*/.test(history) && history.includes('## Goa gang')],
    ['a call that did not connect, and with whom', history.includes('*Impulse tried to call +912222555666 for you by phone, and the call did not connect.*')],
    ['an email to their Impulse address in full', history.includes('END-OF-THE-LONG-LETTER') && /\*\*You\*\* · Email\n\nFrom shop@example\.com: Your receipt\nDear Sam/.test(history)],
    ['stars and forwards on their messages', /\*\*You\*\* · WhatsApp\n\n\*Forwarded\*/.test(history) && /\*\*Impulse\*\* · WhatsApp\n\n\*You starred this\*\n\nDone, a table for two at 8\./.test(history) && /\*\*You\*\* · iMessage\n\n\*You removed this from your chat\*\n\n\\# Not a heading/.test(history)],
    ['what the two Impulses wrote, a section for each person', history.includes('## Between your Impulse and Kim Lee’s\n\n---\n') && /---\n\*\*[^*]+\*\* · \*\*Kim Lee’s Impulse\*\*\n\nHi, this is the Impulse for Kim\./.test(history.slice(history.indexOf('## Between')))],
    ['the file a trusted person’s Impulse sent, opened', /The menu \(shared with Kim permission\)\n\n- \[menu\.pdf\]\(<\.\.\/files\/from-your-conversation\/2026-12\/menu\.pdf>\)/.test(history) && x.text('files/from-your-conversation/2026-12/menu.pdf') === 'the menu'],
    ['files from the conversation', keys.some((k) => /^files\/from-your-conversation\/2026-11\/image-[0-9a-f]{8}\.jpg$/.test(k))],
    ['a file sent as a link, linked in the export', history.includes('Here is your boarding pass, at [boarding-pass.pdf](<../files/from-your-conversation/2026-11/boarding-pass.pdf>) and ') && x.text('files/from-your-conversation/2026-11/boarding-pass.pdf') === 'the boarding pass' && history.includes('/m/files/someone-else/x.pdf')],
    ['files Impulse made or saved for them, never sent', ['invoice.pdf'].every((n) => keys.some((k) => new RegExp(`^files/saved-for-you/\\d{4}-\\d{2}/${n}$`).test(k))) && keys.some((k) => /^files\/saved-for-you\/\d{4}-\d{2}\/[0-9a-f]{8}\.png$/.test(k)) && x.text(keys.find((k) => k.endsWith('/invoice.pdf'))!) === 'the invoice'],
    ['the profile and what trusted people can ask for', /## Your life\n\nSam runs a bakery in Pune, in their words\.\n\n## What trusted people can ask for\n\n- Kim Lee · Free or busy only\n/.test(x.text('to-read/about-you.md'))],
    ['the timeline', /## Friday, Nov 20, 2026\n\n- 10:00 \(WhatsApp\) Booked a table for two\./.test(x.text('to-read/timeline/2026-11.md'))],
    ['notes about people, with how they are known', has('lists/what-impulse-remembers.csv', { About: 'Priya (wife), a person in your life', 'What Impulse remembers': 'Allergic to peanuts', 'How Impulse knows it': 'You told Impulse' }) && has('lists/what-impulse-remembers.csv', { 'What Impulse remembers': 'Works at Infosys and knows Rahul Mehta', 'How Impulse knows it': 'Impulse inferred it' })],
    ['house rules', has('lists/what-impulse-remembers.csv', { About: 'A house rule', 'What Impulse remembers': 'Never book Ryanair', 'How Impulse knows it': 'From your chats with Impulse' })],
    ['preferences', has('lists/what-impulse-remembers.csv', { About: 'Flights, a preference', 'What Impulse remembers': 'Prefers aisle seats' })],
    ['how they deal with Impulse', has('lists/what-impulse-remembers.csv', { About: 'Payments, how you deal with Impulse', 'How Impulse knows it': 'Impulse inferred it' })],
    ['not Impulse’s own notes on how websites work', !x.text('lists/what-impulse-remembers.csv').includes('Log in with the OTP') && !x.text('lists/what-impulse-remembers.csv').includes('#login') && x.text('README.md').includes('Impulse’s own notes on how websites work')],
    ['a task’s working notes, in words, with the file named as in the export', has('lists/things-impulse-did-for-you.csv', { 'What you asked for': 'Watch the video.', 'How it went': /^Opened audio-[0-9a-f]{8}\.ogg with watching a video\nTook a screenshot after typing on the website\nAsked about$/, 'How it ended': 'Finished. Saved as summary.pdf, see https://example.com/a_b/0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f' })],
    ['a reminder’s instructions, with no tool named', has('lists/reminders-and-routines.csv', { Reminder: 'Flight 6E 204', 'What Impulse does': 'Check the flight and if it is late call them, or a task to rebook.', 'When it goes off': /^Impulse keeps an eye on it, every day at 6 AM$/ })],
    ['what was noticed in mail and calendar', has('lists/what-impulse-remembers.csv', { About: 'Noticed in your mail or calendar', 'What Impulse remembers': 'Flight 6E 204 on 12 Dec', 'How Impulse knows it': 'Noticed in your Google account' })],
    ['habits they had Impulse forget', has('lists/what-impulse-remembers.csv', { About: 'A habit you asked Impulse to forget', 'What Impulse remembers': 'Goes to the gym on Mondays' })],
    ['goals and facts', has('lists/what-impulse-remembers.csv', { About: 'Projects, a goal of yours', 'What Impulse remembers': 'Renewing the home insurance and calling Rahul about it' }) && has('lists/what-impulse-remembers.csv', { About: 'Home, about you', 'What Impulse remembers': 'Lives in Pune' })],
    ['what Impulse did for them', has('lists/things-impulse-did-for-you.csv', { 'Asked through': 'WhatsApp', 'What you asked for': 'Book a table. A table for two at 8', 'How it went': 'Called the restaurant\nYou added this. Make it 8.30', 'How it ended': 'Finished. Booked for 8.30' })],
    ['reminders and routines, the kind in words', has('lists/reminders-and-routines.csv', { Reminder: 'Market recap', 'Set up on': /^\d{4}-/, 'What Impulse does': 'Send a market recap', 'When it goes off': 'Every Monday, Tuesday, Wednesday, Thursday and Friday at 7:15 PM', 'Where it stands': /^Running, next on \d{4}-/, 'Times it went off': '0' }) && has('lists/reminders-and-routines.csv', { Reminder: 'Call mum', 'When it goes off': /^Once, on \d{4}-/, 'Where it stands': 'Stopped' })],
    ['a place reminder, with the place they gave', has('lists/reminders-and-routines.csv', { Reminder: 'Home', 'What Impulse does': 'Remind me to water the plants', 'When it goes off': 'Each time you arrive at this place, within 200 metres of 18.52, 73.85', 'Where it stands': 'Running' })],
    ['a wait for an email, with who it is from', has('lists/reminders-and-routines.csv', { Reminder: 'The refund from the bank', 'When it goes off': 'While waiting for an email from refunds@bank.example, until 2026-12-20 12:00' })],
    ['every yes or no they were asked, and their answer', has('lists/your-decisions.csv', { 'Asked on': '2026-11-25 15:30', 'What Impulse asked you': 'Your yes to pay. Pay ₹55 to QuickMart for masala wafers', 'Your answer': 'Yes, on 2026-11-25 15:35' })],
    ['what Impulse is waiting on them for', has('lists/your-decisions.csv', { 'Asked on': '2026-11-26 10:00', 'Where Impulse asked': 'WhatsApp', 'What Impulse asked you': 'Impulse needed the delivery address, for the wafers order.', 'Your answer': 'Still waiting for you. Impulse reminded you on 2026-11-26 14:00' })],
    ['purchases and bookings', has('lists/purchases-and-bookings.csv', { What: 'Masala wafers', From: 'QuickMart', 'Price paid': '₹55', 'Where it stands': 'Ordered', 'How Impulse knows it': 'Impulse placed it for you' })],
    ['trusted people, by name and number', has('lists/trusted-people.csv', { Name: 'Kim Lee', 'Their number': /^\+\d+$/, 'Where things stand': 'Connected' })],
    ['a request to someone not on Impulse yet', has('lists/trusted-people.csv', { Name: 'Someone not on Impulse yet', 'Their number': '+447700900123', 'Where things stand': 'Asked to connect, and they have not joined yet', Since: '2026-11-28 10:00', 'What your Impulse may share': 'Free or busy only' })],
    ['browser use', has('lists/browser-use.csv', { When: '2026-11-26 10:39 to 2026-11-26 10:42', 'How long': '3 minutes', For: 'Order wafers' })],
    ['use each month', has('lists/monthly-summary.csv', { Month: '2026-11', What: 'Times Impulse used your browser', Amount: '1', 'Counted in': 'Times', 'Days active': '1' }) && has('lists/monthly-summary.csv', { Month: '2026-11', What: 'Time on calls', Amount: '180', 'Counted in': 'Seconds' }) && has('lists/monthly-summary.csv', { Month: '2026-11', What: 'Messages on WhatsApp', Amount: '4', 'Days active': '2' })],
    ['pages and what was entered on them', has('lists/your-pages.csv', { Page: 'Goa trip. Three days in Goa. Made for Priya', 'Open it': 'files/your-pages/Goa trip/index.html', 'Who can open it': /^Only you, at http/, 'What people entered': 'files/your-pages/Goa trip/entered.json' }) && JSON.parse(x.text('files/your-pages/Goa trip/entered.json'))['e-1'].what === 'Boat'],
    ['a page’s picture, in its folder', Buffer.from(x.files.get('files/your-pages/Goa trip/picture-1.jpg') ?? []).equals(Buffer.from(PICTURE)) && x.text('files/your-pages/Goa trip/index.html').includes('<img src="picture-1.jpg"') && !x.text('files/your-pages/Goa trip/index.html').includes('/m/')],
    ['the copies of mail, with Gmail’s marks in words', has('lists/mail-and-calendar-index.csv', { When: '2026-12-01 13:30', Until: '', What: '\'=HYPERLINK("http://evil"), "quoted"', 'From or at': 'shop@example.com', 'What it is': 'An email, starred, not read yet', 'In your account': 'sam@gmail.com' })],
    ['the copies of the calendar: start, end, title, place, state, account', has('lists/mail-and-calendar-index.csv', { When: '2026-12-10', Until: '2026-12-10', What: '\'+cmd|calc', 'What it is': 'An all-day event', 'In your account': 'sam@gmail.com' }) && has('lists/mail-and-calendar-index.csv', { When: '2026-12-12 14:30', Until: '2026-12-12 15:30', 'From or at': 'Cafe Mondegar, Mumbai', 'What it is': 'An event, not yet confirmed' })],
    ['mail that arrived while Impulse waited for it', has('lists/mail-and-calendar-index.csv', { When: '2026-12-03 10:00', What: 'Your refund is on its way', 'From or at': 'refunds@bank.example', 'What it is': 'An email Impulse was waiting for, about the refund from the bank', 'Words Impulse kept': 'We have sent the money back', 'In your account': 'sam@gmail.com' })],
  ]
  assert.deepEqual(places.filter(([, ok]) => !ok).map(([what]) => what), [], 'every kind has its place')
  assert.ok(!x.text('lists/things-impulse-did-for-you.csv').includes('[paused'), "a task's own bookkeeping lines are left out")
  assert.ok(!x.text('lists/what-impulse-remembers.csv').includes('Sam runs a bakery'), 'the profile is about-you.md, not a note')
  assert.ok(!/last read/i.test(account), 'no time it was last read: Impulse reads nothing of the past')
  assert.ok(!keys.some((k) => k.includes('never-sent') || /screenshot/.test(k)), 'screenshots never sent are left out, as the README says')
})

test('what someone wrote cannot change the structure of a file, and CSV cells never run as formulas', opts, async () => {
  const { sam } = await seed()
  const x = await exportOf(sam.u.id)
  const history = x.text('to-read/conversation.md')
  assert.ok(history.includes('\\# Not a heading\n\\---\n\\<script\\>alert(1)\\</script\\>\n=SUM(A1)'), 'a heading, a rule and HTML are escaped')
  assert.ok(!/^# Not a heading/m.test(history) && !/^---\n<script>/m.test(history))
  assert.match(history, /---\n\*\*Nov 20, 2026, 3:30 PM\*\* · \*\*Impulse\*\* · Phone call\n\n\*Impulse called \+912222333444 for you by phone, for 3 minutes\.\*\n\nBook a table for two\n\n> Transcript · They have a table at 8 for two\.\n/, 'a call, with what was said on it, in its place')
  // text() reads UTF-8 as a decoder does, the byte order mark set aside (the first test checks the mark itself).
  assert.equal(x.text('lists/mail-and-calendar-index.csv'), [
    'When,Until,What,From or at,What it is,Words Impulse kept,In your account',
    '2026-12-01 13:30,,"\'=HYPERLINK(""http://evil""), ""quoted""",shop@example.com,"An email, starred, not read yet",,sam@gmail.com',
    '2026-12-02 13:30,,"Plain, with a comma",a@example.com,An email,,sam@gmail.com',
    '2026-12-03 10:00,,Your refund is on its way,refunds@bank.example,"An email Impulse was waiting for, about the refund from the bank",We have sent the money back,sam@gmail.com',
    "2026-12-10,2026-12-10,'+cmd|calc,,An all-day event,,sam@gmail.com",
    "2026-12-12 14:30,2026-12-12 15:30,'@mention -minus,\"Cafe Mondegar, Mumbai\",\"An event, not yet confirmed\",,sam@gmail.com",
    '',
  ].join('\r\n'))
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
  assert.deepEqual(jpgs.map((k) => k.split('/')[2]), ['2026-10', '2026-11'], 'the two newest went in')
  assert.ok(x.built.size <= whole.built.size - 10_000)
  assert.deepEqual([x.built.left, x.built.gone], [1, 1])
  assert.match(x.text('README.md'), /1 older file was left out, because the export reached its size limit of 2 GB\./)
  assert.match(x.text('README.md'), /1 file is no longer kept, so could not be added\./)
  const history = x.text('to-read/conversation.md')
  assert.match(history, /photo 0\n\n- image-[0-9a-f]{8}\.jpg \*\(left out of this export for its size\)\*/)
  assert.match(history, /photo 2\n\n- \[image-[0-9a-f]{8}\.jpg\]\(<..\/files\/from-your-conversation\/2026-11\//)
  assert.match(history, /a lost photo\n\n- image-[0-9a-f]{8}\.jpg \*\(no longer kept\)\*/)
})

test('a person with nothing yet gets every file, each table with its header, and a README that says the timeline starts later', opts, async () => {
  const sam = await person()
  const x = await exportOf(sam.u.id)
  for (const f of LAYOUT.filter((f) => !f.includes('timeline') && !f.includes('Goa'))) assert.ok(x.files.has(f), f)
  for (const f of LAYOUT.filter((f) => f.endsWith('.csv'))) assert.ok(x.table(f).header.length >= 2, `${f} has its header even when empty`)
  assert.deepEqual(x.table('lists/what-impulse-remembers.csv').rows, [])
  assert.match(x.text('README.md'), /Your timeline starts once Impulse has written down a day with you\./)
  assert.equal(x.text('to-read/about-you.md'), '# What Impulse knows about you\n\n## Your life\n\nImpulse has not written a profile of you yet. It writes one after you have used it for a day or so.\n\n## What trusted people can ask for\n\nNo trusted people are connected yet.\n')
  assert.match(x.text('to-read/conversation.md'), /No messages yet\./)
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
  assert.ok(files.has('README.md') && files.has('to-read/account.md'))
  // As in Instinct's export history, the download is shown with when, on what and from where.
  const listed = (await api('/api/me/exports', { cookie: sam.cookie })).data.history.find((h: { id: string }) => h.id === id)
  assert.ok(listed.downloadedAt && Date.now() - Date.parse(listed.downloadedAt) < 60_000, 'when')
  assert.equal(listed.downloadedOn, null, 'a fetch from a test names no browser')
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
  const { sam, kim } = await seed()
  // Notes written a millisecond apart would swap places from run to run: one time for all, so they go by kind.
  await q(`UPDATE memory_notes SET updated_at = '2026-12-05T10:00:00Z' WHERE user_id = $1`, [sam.u.id])
  const x = await exportOf(sam.u.id)
  const { mkdir, readFile } = await import('node:fs/promises')
  const { dirname } = await import('node:path')
  const dir = new URL('./fixtures/export-shape/', import.meta.url).pathname
  const mask = { [sam.u.phone]: '<phone>', [kim.u.phone]: '<their-phone>', [sam.u.email!]: '<email>', [sam.u.agentEmail!]: '<impulse-email>', ...Object.fromEntries(STORED.map((v) => [v, '<stored>'])) }
  assert.ok(x.text('to-read/conversation.md').includes(`\n${STORED_PUNCTUATION}\n`), 'their own words, as they wrote them')
  const texts = [...x.files.keys()].filter((k) => /\.(md|csv|txt|json)$/.test(k)).sort()
  assert.deepEqual(texts.map((k) => shape(k)), [...LAYOUT.filter((f) => !/\.(html|jpg)$/.test(f)), 'files/from-your-conversation/2026-12/audio-<id>.transcript.txt'].sort())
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
  assert.ok(files.length >= 18, `the shapes are there (${files.length})`)
  const bad: string[] = []
  for (const f of files) {
    for (const [i, line] of (await readFile(dir + f, 'utf8')).split(/\r?\n/).entries()) if (/: |;|—|–/.test(line)) bad.push(`${f}:${i + 1} ${line}`)
  }
  assert.deepEqual(bad, [])
})

// ---- Nothing in the export shows how Impulse stores things -----------------------------------------------------

/** Every table of src/db/schema.ts with its columns as stored ("user_id"), read from the file itself. */
async function schemaTables(): Promise<Map<string, Set<string>>> {
  const { readFile } = await import('node:fs/promises')
  const src = await readFile(new URL('../src/db/schema.ts', import.meta.url), 'utf8')
  const out = new Map<string, Set<string>>()
  const snake = (s: string) => s.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)
  for (const m of src.matchAll(/pgTable\("([^"]+)",\s*\{([\s\S]*?)\n\}/g)) {
    const cols = new Set<string>()
    for (const c of m[2]!.matchAll(/^\s+(\w+):\s*\w+\(\s*(?:"([^"]+)")?/gm)) cols.add(c[2] ?? snake(c[1]!))
    out.set(m[1]!, cols)
  }
  return out
}

/**
 * Where each column of each list is drawn from, as stored ("table.column"). It is what the hiding checks below are
 * measured against, and it must name every header the export writes (a new column without its sources fails).
 * A computed column (a count, a fixed word) has none.
 */
const SOURCES: Record<string, Record<string, string[]>> = {
  'lists/what-impulse-remembers.csv': {
    About: ['memory_notes.kind', 'memory_notes.subject'],
    'What Impulse remembers': ['memory_notes.text', 'events.payload'],
    'How Impulse knows it': ['memory_notes.basis', 'memory_notes.source', 'memory_notes.kind'],
    'Last changed': ['memory_notes.updated_at', 'events.created_at'],
  },
  'lists/things-impulse-did-for-you.csv': {
    'Asked on': ['tasks.created_at'],
    'Asked through': ['tasks.channel'],
    'What you asked for': ['tasks.title', 'tasks.instructions'],
    'How it went': ['tasks.notes', 'tasks.waiting_for', 'tasks.nudged_at'],
    'How it ended': ['tasks.status', 'tasks.result'],
    'Last changed': ['tasks.updated_at'],
  },
  'lists/reminders-and-routines.csv': {
    Reminder: ['schedules.title'],
    'Set up on': ['schedules.created_at'],
    'What Impulse does': ['schedules.payload'],
    'When it goes off': ['schedules.cron', 'schedules.kind', 'schedules.next_run_at', 'schedules.payload'],
    'Where it stands': ['schedules.active', 'schedules.cron', 'schedules.last_run_at', 'schedules.next_run_at'],
    'Last went off': ['schedules.last_run_at'],
    'Times it went off': ['events.payload'],
  },
  'lists/your-decisions.csv': {
    'Asked on': ['questions.created_at', 'open_loops.opened_at'],
    'Where Impulse asked': ['open_loops.channel'],
    'What Impulse asked you': ['questions.kind', 'questions.text', 'open_loops.need', 'open_loops.about'],
    'Your answer': ['questions.answer', 'questions.answered_at', 'open_loops.closed_at', 'open_loops.outcome', 'open_loops.nudged_at'],
  },
  'lists/purchases-and-bookings.csv': {
    'Ordered on': ['orders.ordered_at'],
    What: ['orders.item', 'orders.quantity', 'orders.variant'],
    From: ['orders.seller', 'orders.reference'],
    'Price paid': ['orders.total'],
    'Where it stands': ['orders.status', 'orders.refund', 'orders.refund_by', 'orders.offered_at', 'orders.chased_at'],
    'Return or cancel by': ['orders.return_by', 'orders.cancel_by'],
    'How Impulse knows it': ['orders.source'],
  },
  'lists/sign-ins.csv': {
    When: ['sessions.created_at', 'events.created_at', 'users.created_at'],
    'What happened': ['events.payload', 'sessions.method'],
    'Connected from': ['sessions.network', 'events.payload'],
    Place: ['sessions.city', 'sessions.country', 'events.payload', 'users.signup_place'],
    Browser: ['sessions.agent', 'events.payload'],
    'Signed in until': ['sessions.expires_at'],
  },
  'lists/your-choices.csv': {
    When: ['events.created_at', 'group_members.joined_at', 'chat_state.pinned_at', 'exports.created_at'],
    'What you chose': ['events.payload', 'users.training_opt_in', 'users.connections_on', 'groups.name', 'group_members.trusted', 'group_members.declined', 'chat_state.thread', 'chat_state.muted', 'chat_state.archived', 'chat_state.marked_unread', 'exports.status'],
  },
  'lists/trusted-people.csv': {
    Name: ['users.name'],
    'Their number': ['users.phone', 'connections.to_phone'],
    'Where things stand': ['connections.status', 'connections.to_user_id'],
    Since: ['connections.created_at'],
    'Last message': ['agent_messages.created_at'],
    'What your Impulse may share': ['connections.grant_text'],
    'What theirs may share': ['connections.grant_text'],
  },
  'lists/browser-use.csv': {
    When: ['browser_sessions.started_at', 'browser_sessions.ended_at'],
    'How long': ['browser_sessions.started_at', 'browser_sessions.ended_at'],
    For: ['browser_sessions.title'],
  },
  'lists/monthly-summary.csv': {
    Month: ['messages.created_at', 'calls.started_at', 'tasks.created_at', 'events.created_at', 'browser_sessions.started_at', 'agent_messages.created_at'],
    What: ['messages.channel', 'messages.group_id'],
    Amount: ['messages.id', 'calls.ended_at', 'tasks.id', 'events.id', 'browser_sessions.ended_at', 'agent_messages.id'],
    'Counted in': [],
    'Days active': ['messages.created_at', 'calls.started_at', 'tasks.created_at', 'events.created_at', 'browser_sessions.started_at', 'agent_messages.created_at'],
  },
  'lists/your-pages.csv': {
    Page: ['pages.title', 'pages.summary', 'pages.kind', 'pages.made_for'],
    'Open it': ['pages.title'],
    'Who can open it': ['pages.is_public', 'pages.public_until', 'pages.data_locked', 'pages.id', 'pages.title'],
    'Made on': ['pages.created_at'],
    'Last changed': ['pages.updated_at'],
    'What people entered': ['page_data.data', 'pages.title'],
  },
  'lists/mail-and-calendar-index.csv': {
    When: ['google_mail.at', 'google_events.starts', 'google_events.all_day', 'events.created_at'],
    Until: ['google_events.ends', 'google_events.all_day'],
    What: ['google_mail.subject', 'google_events.title', 'events.payload'],
    'From or at': ['google_mail.sender', 'google_events.location', 'events.payload'],
    'What it is': ['google_mail.labels', 'google_events.all_day', 'google_events.status', 'events.payload'],
    'Words Impulse kept': ['events.payload'],
    'In your account': ['google_mail.account', 'google_events.account', 'events.payload'],
  },
}

/**
 * Everyday words a header may share with a stored column, each because no plainer word exists:
 * - "name": a trusted person's name is called their name by everyone; "Person" or "Who" would read worse.
 */
const EVERYDAY = new Set(['name'])

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/** Words that speak of storage, never used to a person: they get "files", "lists" and "entries" instead. */
const STORAGE_WORDS = /\b(tables?|rows?|records?|fields?|columns?|database|schema)\b/i

/**
 * The owner's rule for the export: it must not reveal how Impulse stores things, and the structure should be hard
 * to guess from it. Files are what a person thinks of, columns are what they would ask about, nothing system-only
 * is written, and no stored code shows.
 */
test('the export does not show or let one guess how Impulse stores things', opts, async () => {
  const { sam } = await seed()
  const x = await exportOf(sam.u.id)
  const tables = await schemaTables()
  assert.ok(tables.get('memory_notes')?.has('user_id') && tables.get('users')?.has('training_opt_in') && tables.size > 40, 'the schema was read')
  const lists = [...x.files.keys()].filter((k) => k.endsWith('.csv')).sort()
  assert.deepEqual(lists, Object.keys(SOURCES).sort(), 'every list has its sources named')
  const bad: string[] = []
  // (a) No file or folder is named after a table, singular or plural, dashes and underscores alike.
  const tableNames = new Set([...tables.keys()].flatMap((n) => [n, n.replace(/s$/, ''), `${n}s`]))
  for (const path of x.files.keys()) {
    for (const part of path.split('/').filter((p) => p !== 'Goa trip')) {
      const n = part.replace(/\.[a-z]+$/, '').toLowerCase().replace(/-/g, '_')
      if (tableNames.has(n) || tableNames.has(n.replace(/s$/, ''))) bad.push(`(a) ${path} is named like a table`)
    }
  }
  for (const f of lists) {
    const { header } = x.table(f)
    assert.deepEqual(header, Object.keys(SOURCES[f]!), `${f}: its sources name every header, in order`)
    const from = new Set(Object.values(SOURCES[f]!).flat().map((s) => s.split('.')[0]!))
    for (const h of header) {
      // (b) A header is not a column of the tables its list is drawn from (an everyday word excepted).
      const key = h.toLowerCase().replace(/ /g, '_')
      if (!EVERYDAY.has(key) && [...from].some((tbl) => tables.get(tbl)?.has(key))) bad.push(`(b) ${f} header "${h}" is a column name`)
      // (e) and no header speaks of storage.
      if (STORAGE_WORDS.test(h)) bad.push(`(e) ${f} header "${h}" speaks of storage`)
    }
    // (c) No more than half of a list's headers come one to one from the columns of a single table.
    for (const tbl of from) {
      const used = Object.values(SOURCES[f]!).flat()
      const oneToOne = header.filter((h) => {
        const src = SOURCES[f]![h]!
        return src.length === 1 && src[0]!.startsWith(`${tbl}.`) && used.filter((s) => s === src[0]).length === 1
      })
      if (oneToOne.length * 2 > header.length) bad.push(`(c) ${f} has ${oneToOne.length} of ${header.length} headers one to one from ${tbl}`)
    }
    // (d) No cell is an id, a code (snake_case or camelCase) or a key such as "google:mail:".
    for (const r of x.table(f).rows) {
      for (const [h, v] of Object.entries(r)) {
        // A web address keeps what is in it (a page's own link carries its id, a link the person was sent is theirs).
        if (UUID.test(v.replace(/https?:\/\/\S+/g, ''))) bad.push(`(d) ${f} ${h} holds an id`)
        if (/^[a-z]+(?:_[a-z0-9]+)+$/.test(v) || /^[a-z]+[A-Z][A-Za-z0-9]*$/.test(v)) bad.push(`(d) ${f} ${h} holds a code "${v}"`)
        if (/\b[a-z]+:[a-z]+:/.test(v)) bad.push(`(d) ${f} ${h} holds a key "${v}"`)
      }
    }
  }
  // (e) The README speaks of files, lists and entries, never of storage.
  if (STORAGE_WORDS.test(x.text('README.md'))) bad.push(`(e) the README speaks of storage: ${x.text('README.md').match(STORAGE_WORDS)![0]}`)
  // Working text Impulse wrote for itself is scrubbed before it is written: no list and no text file outside the
  // conversation (the person's own words, and Impulse's to them) holds a storage key, their id or a tool's name.
  // The tool names come from the tool sets themselves, so a tool added later is covered.
  const { allMainTools } = await import('../src/agent/turn.ts')
  const { browserTools } = await import('../src/agent/browser.ts')
  const toolNames = [...(await allMainTools(sam.u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' } as never)), ...browserTools({} as never, { userId: sam.u.id })].map((t) => t.name)
  assert.ok(toolNames.length > 30 && toolNames.includes('start_task') && toolNames.includes('browser_type'), 'the tool sets were read')
  for (const n of toolNames) assert.match(n, /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/, `${n}: every tool's name is a word or snake_case, which the scrub reads as a tool`)
  const snakeTools = toolNames.filter((n) => n.includes('_'))
  const outside = [...x.files.keys()].filter((k) => /\.(md|csv|txt|json)$/.test(k) && k !== 'to-read/conversation.md')
  for (const f of outside) {
    const text = x.text(f)
    if (text.includes(sam.u.id)) bad.push(`(f) ${f} holds the person's id`)
    if (/\b(?:r2:)?(?:shots|inbound|images|voice|shared|previews|exports)\/|\br2:|\bfiles\/(?!from-your-conversation\/|saved-for-you\/|your-pages\/)/.test(text)) bad.push(`(f) ${f} holds a storage key`)
    for (const n of snakeTools) if (new RegExp(`\\b${n}\\b`).test(text)) bad.push(`(f) ${f} names the tool ${n}`)
  }
  assert.ok(x.text('lists/your-pages.csv').includes(`/${PAGE_ID}`), 'the page id is in its link')
  assert.ok(!UUID.test(x.all.replace(/https?:\/\/[^\s"'<>)]+/g, '')), 'no id anywhere in the text files either, outside a web address')
  assert.deepEqual(bad, [])
})

/**
 * A fixed value is kept as a short code ("IN", "en", "non_binary", a schedule's kind, an order's state, a Google
 * permission's address). Shown as kept, a code tells how Impulse stores things: every one is written in words.
 */
test('no stored code is written as it is kept, in any file', opts, async () => {
  const { sam } = await seed()
  await q(`INSERT INTO orders (id, user_id, item, seller, total, ordered_at, source, status) VALUES (gen_random_uuid()::text, $1, 'Headphones', 'A shop', '₹900', now(), 'mail', 'refund_promised')`, [sam.u.id])
  await q(`INSERT INTO tasks (id, user_id, title, status, waiting_for, nudged_at) VALUES ('task-wait', $1, 'Find a plumber', 'waiting_on_user', 'the address', '2026-11-29T10:00:00Z')`, [sam.u.id])
  await q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, all_day, title, status, updated) SELECT id, $1, 'sam@gmail.com', 'e3', '2026-12-14T09:00:00Z', '2026-12-14T10:00:00Z', false, 'Dentist', 'cancelled', now() FROM connectors WHERE user_id = $1 AND provider = 'google'`, [sam.u.id])
  const x = await exportOf(sam.u.id)
  const bad: string[] = []
  const texts = [...x.files.keys()].filter((k) => /\.(md|csv|txt)$/.test(k))
  // A code with an underscore, a kind in brackets after a title, or a permission's address: never, anywhere.
  for (const f of texts) {
    const text = x.text(f)
    for (const code of ['non_binary', 'follow_ups', 'waiting_on_user', 'refund_promised', 'let_go', 'Label_otter']) if (text.includes(code)) bad.push(`${f} holds "${code}"`)
    if (/\((place|reminder|routine|watch|cron|mail|waiting for an email)\)/i.test(text)) bad.push(`${f} tags a title with its kind`)
    if (/googleapis\.com\/auth|\bgmail\.readonly\b/.test(text)) bad.push(`${f} prints a permission's address`)
    if (text.includes(`/m/files/${sam.u.id}/`) || text.includes(`/m/images/${sam.u.id}/`)) bad.push(`${f} links one of their files at its signed address`)
  }
  // No list cell and no account field is a stored code, in any case.
  const codes = new Set(['in', 'en', 'active', 'placed', 'done', 'tentative', 'cancelled', 'confirmed', 'failed', 'pstn', 'starred', 'unread'])
  const values = [
    ...[...x.files.keys()].filter((k) => k.endsWith('.csv')).flatMap((f) => x.table(f).rows.flatMap((r) => Object.values(r).map((v) => [f, v] as const))),
    ...[...x.text('to-read/account.md').matchAll(/^- \*\*[^*]+\*\* (.+)$/gm)].map((m) => ['to-read/account.md', m[1]!] as const),
  ]
  for (const [f, v] of values) {
    if (codes.has(v.trim().toLowerCase())) bad.push(`${f} has the stored code "${v}"`)
    if (/(^|, )[A-Z]{2}$/.test(v)) bad.push(`${f} ends a place with a country code: "${v}"`)
  }
  // A page opens whole from the zip: no picture at the app's signed address.
  for (const f of [...x.files.keys()].filter((k) => k.endsWith('.html'))) if (x.text(f).includes('/m/')) bad.push(`${f} points at a signed address`)
  assert.deepEqual(bad, [])
  const rows = (f: string) => x.table(f).rows
  assert.ok(rows('lists/purchases-and-bookings.csv').some((r) => r['Where it stands'] === 'A refund was promised'))
  assert.ok(rows('lists/things-impulse-did-for-you.csv').some((r) => r['How it ended'] === 'Waiting for you.' && r['How it went'] === 'Waiting on you for the address\nImpulse reminded you about it on 2026-11-29 15:30'))
  assert.ok(rows('lists/mail-and-calendar-index.csv').some((r) => r.What === 'Dentist' && r['What it is'] === 'An event, called off'))
})

test('every sign-in is in the list, however many, read a page at a time', opts, async () => {
  const sam = await person({ timeZone: 'UTC' })
  await q(`INSERT INTO events (id, user_id, kind, payload, created_at) SELECT gen_random_uuid()::text, $1, 'sign_in', jsonb_build_object('method', 'code', 'network', '198.51.100.' || (n % 250)), timestamp '2026-01-01' + n * interval '1 minute' FROM generate_series(1, 2001) n`, [sam.u.id])
  const rows = (await exportOf(sam.u.id)).table('lists/sign-ins.csv').rows.filter((r) => r['What happened'] === 'Signed in with a phone code')
  assert.equal(rows.length, 2001)
  assert.deepEqual([rows[0]!.When, rows.at(-1)!.When], ['2026-01-01 00:01', '2026-01-02 09:21'], 'oldest first, the last page included')
})

test('an account deleted, or an export removed, while it is built leaves nothing in storage', opts, async () => {
  const { buildExport } = await import('../src/export/build.ts')
  const { listKeys } = await import('../src/storage/r2.ts')
  const sam = await person()
  await said(sam.u, 'hello')
  const fresh = async () => (await q<{ id: string }>(`INSERT INTO exports (id, user_id) VALUES (gen_random_uuid()::text, $1) RETURNING id`, [sam.u.id]))[0]!.id
  // The erase runs between the start of the build and its upload: it has cleared the folder already.
  const during = (step: () => Promise<unknown>) => {
    let done = false
    return async () => {
      if (!done) {
        done = true
        await step()
      }
    }
  }
  await assert.rejects(buildExport(sam.u.id, await fresh(), new Date(), { beat: during(() => q(`UPDATE users SET status = 'deleted' WHERE id = $1`, [sam.u.id])) }), /the account is gone/)
  assert.deepEqual(await listKeys(`exports/${sam.u.id}/`), [], 'no zip is left with nothing pointing at it')
  await q(`UPDATE users SET status = 'active' WHERE id = $1`, [sam.u.id])
  const id = await fresh()
  await assert.rejects(buildExport(sam.u.id, id, new Date(), { beat: during(() => q(`DELETE FROM exports WHERE id = $1`, [id])) }), /removed while it was built/)
  assert.deepEqual(await listKeys(`exports/${sam.u.id}/`), [])
})

test('a storage fault leaves the download link for another try, and two at once still download once', opts, async () => {
  const { base, r2 } = await import('./helpers/acct-standins.ts')
  const sam = await reachable()
  const id = (await api('/api/me/exports', { cookie: sam.cookie, body: {} })).data.export.id as string
  await runHandler('export', sam.u.id, { exportId: id })
  const link = async () => {
    await api(`/api/me/exports/${id}/code`, { cookie: sam.cookie, body: {} })
    const ok = await api(`/api/me/exports/${id}/download`, { cookie: sam.cookie, body: { code: codesSent.at(-1)!.code } })
    const u = new URL(ok.data.url as string)
    return `${base}${u.pathname}${u.search}`
  }
  const status = async (url: string) => {
    const r = await fetch(url)
    await r.arrayBuffer()
    return r.status
  }
  const url = await link()
  const key = (await q<{ r2_key: string }>(`SELECT r2_key FROM exports WHERE id = $1`, [id]))[0]!.r2_key
  const kept = r2.get(key)!
  r2.delete(key)
  assert.equal(await status(url), 503, 'storage could not give the file')
  r2.set(key, kept)
  assert.equal(await status(url), 200, 'the same link still works')
  assert.equal(await status(url), 410, 'and then once only')
  const again = await link()
  assert.deepEqual((await Promise.all([status(again), status(again)])).sort(), [200, 410], 'two at once: one download')
})

test('a download names the browser and the device in words, as Instinct does, or nothing it cannot tell', async () => {
  const { deviceWords } = await import('../src/export/flow.ts')
  const cases: Array<[string, string | null]> = [
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 'Safari on iPhone'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1', 'Chrome on iPhone'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36', 'Chrome on Android'],
    ['Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36', 'Samsung Internet on Android'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 'Safari on Mac'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0', 'Edge on Windows'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'Firefox on Linux'],
    ['node', null],
    ['', null],
  ]
  for (const [agent, words] of cases) assert.equal(deviceWords(agent), words, agent)
})
