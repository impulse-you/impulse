// "What do you know about me" (memory/inventory.ts and the what_i_know tool): the groups Instinct answers in, with
// true counts from each connected account, inferences marked, what is not held, what trusted people get, and where
// to manage it. A vault value never appears. The agent is told to answer in the chat, never as a page.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { memory, users } from '../src/db/repo.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { mainTools } from '../src/agent/tools.ts'
import { MAIN_SYSTEM } from '../src/agent/prompts.ts'
import { TRUSTED_ACCESS } from '../src/people/people.ts'
import { inventory } from '../src/memory/inventory.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

/** Notes the read of the past year left behind under a source, as old accounts still hold until the cleanup. */
const sourced = (userId: string, source: string, notes: Array<{ kind: string; subject: string; text: string }>) =>
  q(`INSERT INTO memory_notes (id, user_id, kind, subject, text, source) SELECT gen_random_uuid()::text, $1, n.kind, n.subject, n.text, $2 FROM jsonb_to_recordset($3::jsonb) AS n(kind text, subject text, text text)`, [userId, source, JSON.stringify(notes)])

async function person(name: string) {
  const u = await users.create(`+3069000000${String(++n).padStart(2, '0')}`, { country: 'GR', timeZone: 'Europe/Athens', status: 'active', agentEmail: `inv${n}@mail.impulse.you` })
  await users.update(u.id, { name })
  return (await users.byId(u.id))!
}

test('what_i_know gives each group, with true counts, inferences marked, and never a vault value', opts, async () => {
  const u = await person('Eleni Pappas')
  const friend = await person('Nikos Kara')
  await memory.add(u.id, 'goal', 'Wants to open a second café', 'work', 'said')
  await memory.add(u.id, 'fact', 'Runs a café in Athens', 'work')
  await memory.add(u.id, 'person', 'Dimitri (brother) lives in Crete', 'Dimitri (brother)', 'said')
  await memory.add(u.id, 'rule', 'Always ask before booking anything')
  await memory.add(u.id, 'fact', 'Works early mornings', 'work', 'inferred')
  await memory.add(u.id, 'style', 'Wants the total before any payment.', 'before paying', 'inferred')
  await memory.add(u.id, 'profile', 'Eleni runs a café in Athens (in their words).')
  await saveTokens(u.id, 'google', { access_token: 't' }, 'eleni@gmail.com')
  await saveTokens(u.id, 'slack', { access_token: 's' })
  // Two older notes the read of the past year left, until the cleanup removes them, and a habit learned since.
  await sourced(u.id, 'google:mail:eleni@gmail.com', [{ kind: 'observation', subject: 'history', text: 'Flew to Crete on 3 Nov' }, { kind: 'fact', subject: 'travel', text: 'Flies Aegean' }])
  await memory.add(u.id, 'pattern', 'Yoga on Tuesdays at 19:00', 'yoga')
  // What the regular look noticed, one not clearly about them.
  await memory.add(u.id, 'observation', 'A mail said the Puddle app passed review', 'google', 'unconfirmed')
  const [c] = await q<{ id: string }>(`SELECT id FROM connectors WHERE user_id = $1 AND provider = 'google'`, [u.id])
  for (const i of [1, 2, 3]) await q(`INSERT INTO google_mail (connector_id, user_id, account, message_id, thread_id, at, sender, subject) VALUES ($1, $2, 'eleni@gmail.com', $3, $3, now(), 'a@b.example', 'Hello')`, [c!.id, u.id, `m${i}`])
  for (const i of [1, 2]) await q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, title, status, updated) VALUES ($1, $2, 'eleni@gmail.com', $3, now(), now(), 'Meeting', 'confirmed', now())`, [c!.id, u.id, `e${i}`])
  await memory.add(u.id, 'observation', 'Their dentist moved the appointment to Friday', 'google')
  await memory.add(u.id, 'observation', 'Flight to Crete booked for 20 Dec', 'google')
  await q(`INSERT INTO orders (id, user_id, item, ordered_at, source) VALUES ('o1', $1, 'Coffee beans', now(), 'mail')`, [u.id])
  await q(`INSERT INTO vault_items (id, user_id, section, label, hint, sealed) VALUES ('v1', $1, 'card', 'Visa for the café', 'ends 4242', $2)`, [u.id, Buffer.from('S3cret-Value')])
  await q(`INSERT INTO days (user_id, day, text) VALUES ($1, '2026-12-04', '- 09:00. They asked for a plumber.'), ($1, '2026-12-05', '- 10:00. They asked for a cab.')`, [u.id])
  await q(`INSERT INTO connections (id, from_user_id, to_user_id, status, grant_text) VALUES ('c1', $1, $2, 'active', $3), ('c2', $2, $1, 'active', $3)`, [u.id, friend.id, TRUSTED_ACCESS.text])

  const tools = mainTools(u, { ended: false, sent: 0, origin: 'reply' })
  const tool = tools.find((t) => t.name === 'what_i_know')!
  const out = String(await tool.run({}))
  assert.match(out, /^Your profile of them[^\n]*\nEleni runs a café in Athens \(in their words\)\./)
  assert.match(out, /1\. What they told you \(4 notes\):\n  What they want to get done \(1\):\n   - work: Wants to open a second café\n  About them \(1\):\n   - work: Runs a café in Athens\n  People in their life \(1\):\n   - Dimitri \(brother\) lives in Crete\n  House rules they set \(1\):\n   - Always ask before booking anything/)
  assert.match(out, /2\. From their connected accounts:\n  Google \(eleni@gmail\.com\): 3 things noticed in its recent mail and calendar\. Held: 3 recent emails \(sender, subject and date, kept 90 days\) and 2 calendar events \(two weeks back to a month ahead\)\. Also 2 older notes read from this account earlier\.\n/)
  assert.doesNotMatch(out, /a year|opening line|from their calendar|receipts/)
  assert.match(out, /  Slack: connected\. You use it only when they ask, and keep nothing copied from it\./)
  assert.match(out, /Orders read from their mail, for "my usual": 1\./)
  assert.match(out, /3\. What you inferred or have not confirmed \(4 notes; say "correct me if wrong" on these\):/)
  for (const re of [/work: Works early mornings \(inferred\)/, /before paying: Wants the total before any payment\. \(inferred\)/, /A mail said the Puddle app passed review \(not confirmed\)/, /yoga: Yoga on Tuesdays at 19:00 \(inferred\)/]) assert.match(out, re)
  assert.match(out, /a short diary of their days with you: 2 days so far/)
  assert.match(out, /4\. What you do not hold:\n   - Their vault \(1 item: Visa for the café \(card\)\) is sealed\. You can never read what is in it\./)
  assert.match(out, /5\. What trusted people's Impulses can get:\n   - Nikos Kara: Only while the two of them are coordinating/)
  assert.match(out, /6\. Where they manage it: To see everything, they can ask you, or download the complete copy in Settings, Data and privacy, Download my data \(https?:\/\/[^)]+\/settings\/export\)\. To forget anything, they ask you\. Settings, Connectors disconnects an account\. Settings, Account management, External data removes everything taken from their accounts\./)
  assert.doesNotMatch(out, /What Impulse knows/, 'that page is gone')
  assert.doesNotMatch(out, /S3cret|ends 4242/, 'never a vault value or hint')
  assert.doesNotMatch(out, /Flew to Crete/, 'observations are counted, not listed, in the short answer')
})

test('with nothing known or connected, each group still says so', opts, async () => {
  const u = await person('Kostas Lee')
  const out = await inventory(u)
  assert.match(out, /^1\. What they told you \(0 notes\): nothing yet\.\n2\. From their connected accounts: none connected\.\n3\. What you inferred or have not confirmed \(0 notes; say "correct me if wrong" on these\): nothing\./)
  assert.match(out, /4\. What you do not hold:\n   - Their vault \(0 items\) is sealed/)
  assert.match(out, /5\. What trusted people's Impulses can get: no one is connected yet\./)
})

test('asked for every detail, each group lists all it holds, notes read from accounts included', opts, async () => {
  const u = await person('Maria Dos')
  for (let i = 0; i < 40; i++) await memory.add(u.id, 'fact', `Fact number ${i} that they told Impulse about their week`, undefined, 'said')
  await saveTokens(u.id, 'google', { access_token: 't' }, 'maria@gmail.com')
  await sourced(u.id, 'google:contacts:maria@gmail.com', [{ kind: 'person', subject: 'Ana', text: 'Ana is a close friend' }])
  const short = await inventory(u)
  const full = await inventory(u, { full: true })
  assert.match(short, /\(and \d+ more\)/)
  assert.equal((full.match(/Fact number/g) ?? []).length, 40)
  assert.match(full, /maria@gmail\.com\): nothing noticed yet in its recent mail and calendar\.[^\n]*Also 1 older note read from this account earlier\.\n   - Ana is a close friend/)
})

test('the tool sits at a fixed place among the tools everyone has, and the prompt answers in chat, never as a page', opts, async () => {
  const a = await person('One')
  const names = mainTools(a, { ended: false, sent: 0, origin: 'reply' }).map((t) => t.name)
  assert.equal(names[names.indexOf('recall') + 1], 'what_i_know')
  assert.match(MAIN_SYSTEM, /When they ask what you know about them[^\n]*call what_i_know and answer in the chat, never as a page\. This is the one exception to the Pages rule/)
  assert.match(MAIN_SYSTEM, /what you inferred or have not confirmed \(each with "correct me if wrong"\)/)
  assert.match(MAIN_SYSTEM, /End by offering to forget anything or disconnect an account, and say they can ask you to forget anything at any time, and get the complete copy in Settings under Data and privacy, Download my data\./)
  assert.doesNotMatch(MAIN_SYSTEM, /What Impulse knows/, 'that page is gone')
  assert.match(MAIN_SYSTEM, /If they ask for every detail, call what_i_know with full and still answer in chat[^\n]*mention the download/)
  assert.match(MAIN_SYSTEM, /Pages: anything long or structured goes on a page \(make_page\), not in the chat \(the one exception is what you know about them, below\)/)
})

test('with two Google accounts, what was noticed is said once for both, since it is kept per person', opts, async () => {
  const u = await person('Ana Two')
  await saveTokens(u.id, 'google', { access_token: 'a' }, 'ana@gmail.com')
  await saveTokens(u.id, 'google', { access_token: 'b' }, 'ana@work.example')
  await memory.add(u.id, 'observation', 'Dentist on Friday at 10:00', 'google')
  const out = await inventory(u)
  assert.match(out, /  Google \(ana@gmail\.com\): Held: 0 recent emails[^\n]*\n  Google \(ana@work\.example\): Held: 0 recent emails[^\n]*\n  Noticed in the recent mail and calendar of their Google accounts: 1 thing\./)
})

test('asked to delete their data, the agent points to pages that exist: account management, for the account and for imported data', opts, async () => {
  const u = await person('Del Ete')
  const out = String(await mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'account_deletion')!.run({}))
  assert.match(out, /To delete the account: https?:\/\/\S+\/settings\/account-management /)
  assert.match(out, /To delete only imported data: https?:\/\/\S+\/settings\/account-management \(External data, Delete\)\./)
  assert.doesNotMatch(out, /settings\/memory/)
})
