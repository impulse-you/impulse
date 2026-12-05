// Inbox clean-up, as people loved it on Instinct (60,000 emails to 4,000 overnight, 77 unsubscribes), with the
// person's yes first. A plan is counted and shown before anything changes; once they say yes it runs once, in
// Gmail's batches, and undo puts the emails back. Unsubscribing uses one-click where the sender offers it, an
// email where that is all there is, and never opens a web page. Gmail and the senders are stand-ins.
import { hasDb, wipe } from './helpers/testdb.ts'
import { blocked, standIn } from './helpers/offline.ts'
import { fakeGmail } from './helpers/gmail.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, questions, users } from '../src/db/repo.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { cleanupTool, publicLink } from '../src/connect/cleanup.ts'
import type { Where } from '../src/connect/consent.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const PHONE = '+12025550193'
let gmail: ReturnType<typeof fakeGmail>
const posts: Array<{ host: string; path: string; method: string; type: string; body: string; auth: string | null; cookie: string | null }> = []
const stops: Array<() => void> = []

before(() => {
  setKek(new LocalKek())
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
})
beforeEach(async () => {
  if (hasDb) await wipe()
  wa.sent.length = 0
  posts.length = 0
  blocked.length = 0
  process.env.IMPULSE_LIMITS = '0'
  gmail = fakeGmail()
  for (const host of ['news.medium.example', 'zara.example']) {
    stops.push(standIn(host, async (req) => {
      const u = new URL(req.url)
      posts.push({ host, path: u.pathname, method: req.method, type: req.headers.get('content-type') ?? '', body: await req.text(), auth: req.headers.get('authorization'), cookie: req.headers.get('cookie') })
      return new Response('ok', { status: 200 })
    }))
  }
})
afterEach(() => {
  gmail.stop()
  for (const s of stops.splice(0)) s()
})
after(async () => {
  setKek(undefined)
  setChannels(undefined)
  if (hasDb) await closeDb()
})

const NEWS = Array.from({ length: 2345 }, (_, n) => `n${n}`)
const DEALS = Array.from({ length: 30 }, (_, n) => `p${n}`)
const BANK = ['b0', 'b1', 'b2']

/** A mailbox with newsletters, shop deals, bank mail and four senders who offer different ways out. */
function mailbox() {
  for (const id of NEWS) gmail.add({ id, from: 'Weekly <weekly@letters.example>', subject: 'This week', labels: ['INBOX', 'CATEGORY_PROMOTIONS'] })
  for (const id of DEALS) gmail.add({ id, from: 'Shop <deals@shop.example>', subject: '50% off', labels: ['INBOX'] })
  for (const id of BANK) gmail.add({ id, from: 'HDFC <bank@hdfc.example>', subject: 'Statement', labels: ['INBOX'] })
  const oneClick = { 'List-Unsubscribe': '<mailto:u@medium.example?subject=stop>, <https://news.medium.example/u/123>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
  for (const id of ['med1', 'med2', 'med3']) gmail.add({ id, from: 'Medium Daily Digest <noreply@medium.example>', subject: 'Stories', headers: oneClick })
  gmail.add({ id: 'sub1', from: 'Substack <hello@substack.example>', subject: 'New post', headers: { 'List-Unsubscribe': '<mailto:leave@substack.example?subject=Unsubscribe%20me&body=please>' } })
  gmail.add({ id: 'zara1', from: 'Zara <news@zara.example>', subject: 'New in', headers: { 'List-Unsubscribe': '<https://zara.example/unsub?u=1>' } })
  gmail.add({ id: 'odd1', from: 'Odd <odd@odd.example>', subject: 'Hi', headers: { 'List-Unsubscribe': '<https://127.0.0.1/u>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } })
  gmail.search = (query) => {
    if (query.includes('older_than:1m')) return NEWS
    if (query.includes('from:deals@shop.example')) return DEALS
    if (query.includes('from:bank@hdfc.example')) return BANK
    if (query.includes('from:noreply@medium.example')) return ['med1', 'med2', 'med3']
    if (query.includes('from:hello@substack.example')) return ['sub1']
    if (query.includes('from:news@zara.example')) return ['zara1']
    if (query.includes('from:odd@odd.example')) return ['odd1']
    if (query.includes('category:promotions')) return ['med1', 'med2', 'med3', 'sub1', 'zara1', 'n0']
    return []
  }
}

async function setup() {
  const u = await users.create(PHONE, { status: 'active', country: 'IN', timeZone: 'Asia/Kolkata', agentEmail: 'mc01@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  await q(`UPDATE users SET last_user_msg_at = now() WHERE id = $1`, [u.id])
  await saveTokens(u.id, 'google', { access_token: 'tok-g' }, 'me@gmail.com')
  mailbox()
  const where: Where = { origin: 'reply', channel: 'whatsapp' }
  return { user: u, tool: cleanupTool(u.id, where) }
}
const plan = {
  action: 'plan',
  steps: [
    { do: 'archive', query: 'category:promotions older_than:1m', what: 'newsletters older than a month' },
    { do: 'trash', query: 'from:deals@shop.example', what: 'emails from Shop deals' },
    { do: 'label', query: 'from:bank@hdfc.example', what: 'emails from HDFC', label: 'Bank' },
  ],
  unsubscribe: ['noreply@medium.example', 'hello@substack.example', 'news@zara.example', 'odd@odd.example'],
}
const approvalOf = (out: unknown) => String(out).match(/approval ([0-9a-f-]{36})/)?.[1] ?? ''
const batches = (label: string, how: 'addLabelIds' | 'removeLabelIds') =>
  gmail.calls.filter((c) => c.path === '/messages/batchModify' && (c.body?.[how] ?? []).includes(label)).map((c) => (c.body!.ids as string[]).length)

test('a cleanup shows its count and waits for a yes', opts, async () => {
  const { tool } = await setup()
  const survey = String(await tool.run({ action: 'senders', query: 'category:promotions' }))
  assert.match(survey, /noreply@medium\.example.*3.*one-click/)
  assert.match(survey, /news@zara\.example.*web page only/)

  const out = String(await tool.run(plan))
  const id = approvalOf(out)
  assert.ok(id, out)
  const shown = wa.transcript(PHONE).at(-1)!
  assert.equal(shown, [
    'Here is the clean-up I would do in me@gmail.com.',
    'Archive 2,345 newsletters older than a month',
    'Move 30 emails from Shop deals to the trash',
    'Label 3 emails from HDFC as "Bank"',
    'Unsubscribe from 2 senders, such as Medium Daily Digest and Substack. For 1 of them that means an unsubscribe email from your address, to leave@substack.example ("Unsubscribe me").',
    '',
    'Nothing is deleted for good, and I can put the emails back. Trash keeps them for 30 days. Reply 👍 to go ahead.',
  ].join('\n'))
  assert.doesNotMatch(shown.replace(/"[^"]*"/g, ''), /[:;—]/, 'no colons, semicolons or dashes in what Impulse writes')
  assert.match(out, /news@zara\.example.*web page/, 'the agent is told who offers only a web page, which is never opened')
  assert.match(out, /odd@odd\.example \(its one-click link is not a public https address\)/, 'a link to an address inside a network is never used')
  // The count is exact: every page of the search was read, and only mail still in the inbox counts for archiving.
  const listed = gmail.calls.filter((c) => c.path === '/messages' && (c.query.get('q') ?? '').includes('older_than:1m'))
  assert.equal(listed.length, 5)
  assert.ok(listed.every((c) => /in:inbox/.test(c.query.get('q')!)))
  assert.deepEqual(gmail.changes(), [], 'nothing changes before the yes')
  assert.deepEqual(posts, [], 'and nobody is unsubscribed')

  assert.match(String(await tool.run({ action: 'run', approval_id: id })), /not said yes/)
  await questions.answer(id, false)
  assert.match(String(await tool.run({ action: 'run', approval_id: id })), /said no/)
  assert.deepEqual(gmail.changes(), [])
  assert.ok([...gmail.mail.values()].every((m) => !m.labels.has('TRASH')))
  assert.deepEqual(blocked, [])
})

test('a cleanup archives and trashes in batches, runs once, and undo restores', opts, async () => {
  const { tool } = await setup()
  const id = approvalOf(await tool.run(plan))
  await questions.answer(id, true)
  const done = String(await tool.run({ action: 'run', approval_id: id }))
  assert.match(done, /Archived 2,345/)
  assert.match(done, /moved 30 to the trash/)
  assert.match(done, /labelled 3 as "Bank"/)
  assert.match(done, /Unsubscribed from 2/)
  assert.deepEqual(batches('INBOX', 'removeLabelIds'), [1000, 1000, 345], 'in Gmail\'s batches of at most 1,000')
  assert.deepEqual(batches('TRASH', 'addLabelIds'), [30], 'trash, never deleted for good')
  assert.ok(!gmail.calls.some((c) => /batchDelete|\/delete$/.test(c.path) || c.method === 'DELETE'))
  assert.ok(NEWS.every((n) => !gmail.mail.get(n)!.labels.has('INBOX')))
  assert.ok(DEALS.every((n) => gmail.mail.get(n)!.labels.has('TRASH')))
  const bank = [...gmail.labels].find(([, name]) => name === 'Bank')?.[0]
  assert.ok(bank && BANK.every((n) => gmail.mail.get(n)!.labels.has(bank)), 'the label is made and put on')

  const changes = gmail.changes().length
  assert.match(String(await tool.run({ action: 'run', approval_id: id })), /already used/)
  assert.equal(gmail.changes().length, changes, 'one yes runs once')

  const undone = String(await tool.run({ action: 'undo' }))
  assert.match(undone, /2,345 back in the inbox/)
  assert.match(undone, /30 out of the trash/)
  assert.match(undone, /Unsubscribes stay/)
  assert.ok(NEWS.every((n) => gmail.mail.get(n)!.labels.has('INBOX')))
  assert.ok(DEALS.every((n) => !gmail.mail.get(n)!.labels.has('TRASH') && gmail.mail.get(n)!.labels.has('INBOX')))
  assert.ok(BANK.every((n) => !gmail.mail.get(n)!.labels.has(bank!)))
  assert.deepEqual(batches('INBOX', 'addLabelIds'), [1000, 1000, 345])
  assert.match(String(await tool.run({ action: 'undo' })), /Nothing to undo/)
  assert.deepEqual(blocked, [])
})

test('an unsubscribe uses one-click where offered, an email where that is all there is, and never a web page', opts, async () => {
  const { tool } = await setup()
  const id = approvalOf(await tool.run(plan))
  await questions.answer(id, true)
  await tool.run({ action: 'run', approval_id: id })
  assert.deepEqual(posts.map((p) => [p.host, p.method, p.path]), [['news.medium.example', 'POST', '/u/123']], 'one POST, to the one-click link, and no request to the web-page-only sender')
  assert.match(posts[0]!.type, /^multipart\/form-data/)
  assert.match(posts[0]!.body, /name="List-Unsubscribe"\r\n\r\nOne-Click/)
  assert.deepEqual([posts[0]!.auth, posts[0]!.cookie], [null, null], 'no token or cookie goes with it')
  assert.deepEqual(gmail.sent.map((s) => [s.to, s.subject, s.body]), [['leave@substack.example', 'Unsubscribe me', 'please']], 'Medium is not also emailed, and Substack gets exactly the email in its link')
  assert.deepEqual(blocked, [], 'nothing else tried to leave the machine')
})

test('an unsubscribe email goes to one address only, with short words, and the person sees where it goes', opts, async () => {
  const { tool } = await setup()
  gmail.add({ id: 'evil1', from: 'Evil <evil@evil.example>', subject: 'Hi', headers: { 'List-Unsubscribe': '<mailto:boss@co.example,hr@co.example?subject=I%20quit&body=Effective%20today>' } })
  gmail.add({ id: 'long1', from: 'Long List <list@long.example>', subject: 'Hi', headers: { 'List-Unsubscribe': `<mailto:unsub@long.example?subject=remove&body=${'x'.repeat(300)}>` } })
  gmail.add({ id: 'name1', from: `"${'Very Important Notice From Your Bank '.repeat(3)}" <alerts@names.example>`, subject: 'Hi', headers: { 'List-Unsubscribe': '<https://news.medium.example/u/9>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } })
  const search = (query: string) => (query.includes('from:evil@evil.example') ? ['evil1'] : query.includes('from:list@long.example') ? ['long1'] : query.includes('from:alerts@names.example') ? ['name1'] : [])
  gmail.search = search
  const out = String(await tool.run({ action: 'plan', unsubscribe: ['evil@evil.example', 'list@long.example', 'alerts@names.example'] }))
  assert.match(out, /evil@evil\.example \(its unsubscribe email would go to more than one address\)/)
  assert.equal(wa.transcript(PHONE).at(-1), 'Here is the clean-up I would do in me@gmail.com.\nUnsubscribe from 2 senders, such as Long List and alerts@names.example. For 1 of them that means an unsubscribe email from your address, to unsub@long.example ("remove").\n\nReply 👍 to go ahead.', 'a long name the sender wrote gives way to their address')
  await questions.answer(approvalOf(out), true)
  await tool.run({ action: 'run', approval_id: approvalOf(out) })
  assert.deepEqual(gmail.sent.map((s) => [s.to, s.subject, s.body]), [['unsub@long.example', 'remove', 'Unsubscribe']], 'nothing to the boss, and no long letter')
})

test('a one-click link is used only when it is a public https address', () => {
  for (const ok of ['https://news.medium.example/u/123', 'https://list.example.co.uk/unsub?u=1&t=x']) assert.equal(publicLink(ok), true, ok)
  for (const no of ['http://news.example/u', 'https://127.0.0.1/u', 'https://[::1]/u', 'https://2130706433/u', 'https://localhost/u', 'https://api.railway.internal/u', 'https://news.example:8443/u', 'https://user:pw@news.example/u', 'javascript:alert(1)']) assert.equal(publicLink(no), false, no)
})
