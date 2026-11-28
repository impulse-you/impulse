import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { LocalKek, seal, setKek, unseal } from '../src/vault/kms.ts'
import { totp } from '../src/vault/totp.ts'
import { clean, describeVault, holdCvv, vault } from '../src/vault/vault.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { jobs, questions, tasks, users } from '../src/db/repo.ts'
import { createLink } from '../src/agent/links.ts'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handle } from '../src/server.ts'
import '../src/routes.ts'
import { hashToken, newToken } from '../src/web/tokens.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let server: Server
let base = ''
before(async () => {
  setKek(new LocalKek())
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  server.close()
  setKek(undefined)
  if (hasDb) await closeDb()
})

async function signedIn() {
  const u = await users.create('+15550002000', { status: 'active', agentEmail: 'vlt001@mail.impulse.you' })
  const token = newToken(32)
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,now() + interval '1 day')`, [hashToken(token), u.id])
  return { u, cookie: `imp_s=${token}` }
}

test('sealed values open only for the item and person they were sealed for', async () => {
  const k = new LocalKek()
  const s = await seal({ password: 'hunter22' }, 'vault:u1:i1', k)
  assert.ok(!Buffer.from(s).toString('latin1').includes('hunter22'))
  assert.deepEqual(await unseal(s, 'vault:u1:i1', k), { password: 'hunter22' })
  await assert.rejects(unseal(s, 'vault:u2:i1', k))
})

test('authenticator codes match RFC 6238', () => {
  // RFC 6238 test secret "12345678901234567890" at T=59s -> 94287082 (8 digits), 287082 (6 digits)
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000), '287082')
  assert.equal(totp('otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000), '287082')
})

test('cards: number and expiry checked; the CVV is never kept', () => {
  assert.throws(() => clean('card', { number: '4111 1111 1111 1112', exp_month: '12', exp_year: '2030' }), /card number/)
  assert.throws(() => clean('card', { number: '4111111111111111', exp_month: '01', exp_year: '2020' }), /expired/)
  const c = clean('card', { number: '4111 1111 1111 1111', exp_month: '3', exp_year: '31', zip: '94107', cvv: '123' })
  assert.deepEqual(c, { number: '4111111111111111', exp_month: '03', exp_year: '2031', zip: '94107' })
})

test('the vault list a task sees has names and ids, never values (R5)', opts, async () => {
  const { u } = await signedIn()
  const card = await vault.add(u.id, 'card', '', { number: '4111111111111111', exp_month: '12', exp_year: '2031', zip: '94107' })
  await vault.add(u.id, 'login', 'Blinkit', { username: 'me@x.com', password: 's3cret-pass', totp_secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' }, ['https://blinkit.com/login'])
  const listed = await describeVault(u.id)
  assert.match(listed, /Visa \(•••• 1111\)/)
  assert.match(listed, /Blinkit .* for blinkit\.com/)
  assert.ok(!/4111111111111111|s3cret-pass|GEZDGN/.test(listed))
  assert.equal((await vault.reveal(u.id, card.id, 'number')), '4111111111111111')
  await assert.rejects(vault.reveal(u.id, card.id, 'cvv'), /CVV/)
  holdCvv(u.id, card.id, '123')
  assert.equal(await vault.reveal(u.id, card.id, 'cvv'), '123')
  const [{ n }] = await q<{ n: string }>(`SELECT count(*) as n FROM vault_items WHERE encode(sealed, 'escape') LIKE '%4111%' OR label LIKE '%4111111%' OR hint LIKE '%41111111%'`)
  assert.equal(n, '0')
})

test('a secure login link saves to the vault once and resumes the waiting task (R5.2)', opts, async () => {
  const { u, cookie } = await signedIn()
  const t = await tasks.create(u.id, 'Order on Blinkit', null, 'whatsapp', 'x')
  await tasks.update(t.id, { status: 'waiting_on_user', waitingFor: 'Blinkit login' })
  const link = await createLink(u.id, 'login', { site: 'blinkit.com' }, { taskId: t.id })
  const token = link.url.split('/s/')[1]!
  const anon = await fetch(`${base}/api/links/${token}`)
  assert.equal(anon.status, 401, 'needs the owner signed in')
  const info = await (await fetch(`${base}/api/links/${token}`, { headers: { cookie } })).json()
  assert.equal(info.purpose, 'login')
  const post = (body: unknown) => fetch(`${base}/api/links/${token}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await post({ label: 'Blinkit', fields: { username: '+919800000000', password: 'pw-123456' } })).status, 200)
  assert.equal((await post({ label: 'Again', fields: { password: 'x' } })).status, 410, 'works once')
  assert.equal((await tasks.byId(t.id))!.status, 'running')
  assert.match(String((await jobs.pending(u.id, 'task_run'))[0]!.payload.resume), /saved Blinkit/)
})

test('a purchase confirmation link takes the CVV, holds it in memory, and approves (R6.1)', opts, async () => {
  const { u, cookie } = await signedIn()
  const card = await vault.add(u.id, 'card', 'HDFC', { number: '4111111111111111', exp_month: '12', exp_year: '2031' })
  const t = await tasks.create(u.id, 'Order wafers', null, 'whatsapp', 'x')
  await tasks.update(t.id, { status: 'waiting_on_user' })
  const link = await createLink(u.id, 'purchase_confirm', { cardItemId: card.id, taskId: t.id, item: 'Wafers', total: '₹40' }, { taskId: t.id })
  const qid = await questions.add({ userId: u.id, taskId: t.id, messageId: 'm', threadKey: 'k', text: 'Wafers ₹40', kind: 'purchase' })
  const r = await fetch(`${base}/api/links/${link.url.split('/s/')[1]}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ cvv: '737' }) })
  assert.equal(r.status, 200)
  assert.equal((await questions.byId(qid))!.answer, true)
  assert.equal(await vault.reveal(u.id, card.id, 'cvv'), '737')
  // Compare raw bytes: rendering ciphertext as text uses octal escapes (\373…) that can spell "737" by chance.
  // In the link's details, look for the code as a stored value or under a cvv key: the details also hold random
  // ids, and an id contains the digits 737 by chance about one time in a hundred, which made this test flaky.
  const leaked = await q(`SELECT 1 FROM secure_links, jsonb_each_text(meta::jsonb) AS m(k, v) WHERE m.v LIKE '%737%' AND m.v !~ '^[0-9a-f-]{20,}$' OR m.k ILIKE '%cvv%' OR m.k ILIKE '%security%' UNION ALL SELECT 1 FROM vault_items WHERE position(convert_to('737', 'UTF8') in sealed) > 0`)
  assert.equal(leaked.length, 0, 'the CVV is not written anywhere')
})
