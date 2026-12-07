import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { LocalKek, seal, setKek, unseal } from '../src/vault/kms.ts'
import { totp } from '../src/vault/totp.ts'
import { clean, describeVault, dropCvv, holdCvv, vault } from '../src/vault/vault.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { jobs, questions, tasks, users } from '../src/db/repo.ts'
import { createLink } from '../src/agent/links.ts'
import { taskInput } from '../src/agent/task.ts'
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

test('cards: number and expiry checked; the security code is kept when the person gives it, as in Instinct', () => {
  assert.throws(() => clean('card', { number: '4111 1111 1111 1112', exp_month: '12', exp_year: '2030' }), /card number/)
  assert.throws(() => clean('card', { number: '4111111111111111', exp_month: '01', exp_year: '2020' }), /expired/)
  const c = clean('card', { number: '4111 1111 1111 1111', exp_month: '3', exp_year: '31', zip: '94107', cvv: ' 123 ' })
  assert.deepEqual(c, { number: '4111111111111111', exp_month: '03', exp_year: '2031', zip: '94107', cvv: '123' })
  assert.deepEqual(clean('card', { number: '378282246310005', exp_month: '3', exp_year: '31', cvv: '1234' }).cvv, '1234', 'four digits on an Amex')
  assert.equal(clean('card', { number: '4111111111111111', exp_month: '3', exp_year: '31' }).cvv, undefined, 'it is optional')
  for (const bad of ['12', '12345', '12a']) assert.throws(() => clean('card', { number: '4111111111111111', exp_month: '3', exp_year: '31', cvv: bad }), /security code/)
})

test('a saved security code is typed at checkout without being held for it, and never shown', opts, async () => {
  const { u } = await signedIn()
  const card = await vault.add(u.id, 'card', 'Visa', { number: '4111111111111111', exp_month: '12', exp_year: '2031', cvv: '737' })
  assert.equal(await vault.reveal(u.id, card.id, 'cvv'), '737')
  assert.equal(await vault.hasSavedCvv(u.id, card.id), true)
  assert.equal(card.hint, '•••• 1111')
  const listed = await describeVault(u.id)
  assert.doesNotMatch(listed, /737/)
  assert.match(listed, /cvv \(saved\)/)
  // A code given at a purchase is the one typed for that checkout.
  holdCvv(u.id, card.id, '123')
  assert.equal(await vault.reveal(u.id, card.id, 'cvv'), '123')
  // Without one saved, a card still waits for the code given at the purchase.
  const plain = await vault.add(u.id, 'card', '', { number: '5555555555554444', exp_month: '12', exp_year: '2031' })
  assert.equal(await vault.hasSavedCvv(u.id, plain.id), false)
  assert.match(await describeVault(u.id), /cvv \(only after purchase confirmation\)/)
  await assert.rejects(vault.reveal(u.id, plain.id, 'cvv'), /CVV/)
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
  assert.equal(await vault.hasSavedCvv(u.id, card.id), false, 'not kept unless they ask')
})

test('on the purchase confirmation page the person can keep the code for next time', opts, async () => {
  const { u, cookie } = await signedIn()
  const card = await vault.add(u.id, 'card', 'HDFC', { number: '4111111111111111', exp_month: '12', exp_year: '2031' })
  const t = await tasks.create(u.id, 'Order wafers', null, 'whatsapp', 'x')
  await tasks.update(t.id, { status: 'waiting_on_user' })
  const link = await createLink(u.id, 'purchase_confirm', { cardItemId: card.id, taskId: t.id, item: 'Wafers', total: '₹40' }, { taskId: t.id })
  await questions.add({ userId: u.id, taskId: t.id, messageId: 'm', threadKey: 'k', text: 'Wafers ₹40', kind: 'purchase' })
  const r = await fetch(`${base}/api/links/${link.url.split('/s/')[1]}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ cvv: '737', save: true }) })
  assert.equal(r.status, 200)
  assert.equal(await vault.hasSavedCvv(u.id, card.id), true)
  dropCvv(u.id, card.id)
  assert.equal(await vault.reveal(u.id, card.id, 'cvv'), '737', 'kept after the checkout')
  assert.equal((await vault.reveal(u.id, card.id, 'number')), '4111111111111111', 'the rest of the card is as it was')
})

test('addresses and phone numbers are kept one item each, and each says what it holds', opts, async () => {
  const { u } = await signedIn()
  const home = await vault.add(u.id, 'personal', 'Home', { address_line1: '14 Hill Road', city: 'Pune', postal_code: '411001', country: 'India' })
  const office = await vault.add(u.id, 'personal', 'Office', { address_line1: '2 Bay Street', city: 'Mumbai', country: 'India' })
  const work = await vault.add(u.id, 'personal', 'Work mobile', { phone: '+91 98200 00000' })
  assert.deepEqual([home.hint, office.hint, work.hint], ['Pune, India', 'Mumbai, India', '+91 98200 00000'])
  const listed = await describeVault(u.id)
  assert.match(listed, /\[personal\] Home \(Pune, India\); fields: address_line1, city, postal_code, country/)
  assert.match(listed, /\[personal\] Work mobile \(\+91 98200 00000\); fields: phone/)
})

test('a task knows the person\'s own name, email and date of birth from their account', opts, async () => {
  const { u } = await signedIn()
  await users.update(u.id, { name: 'Sam Rao', email: 'sam@example.com', birthDate: '1990-04-02' })
  const t = await tasks.create(u.id, 'Book a table', null, 'whatsapp', 'x')
  const shown = await taskInput((await users.byId(u.id))!, t)
  assert.match(shown, /The person: Sam Rao, born 2 April 1990;[^\n]*personal email sam@example\.com/)
})

test('a travel profile keeps loyalty numbers one per programme, and its preferences in plain view', () => {
  const f = clean('travel', { seat: 'window', meal: 'vegetarian', airlines: 'IndiGo, Emirates', loyalty: 'Flying Blue 1234567\nAir India Flying Returns: 99887766\n\n', passport_number: 'Z1234567', 'loyalty:Marriott Bonvoy': '555444333' })
  assert.deepEqual(f, { seat: 'window', meal: 'vegetarian', airlines: 'IndiGo, Emirates', passport_number: 'Z1234567', 'loyalty:Marriott Bonvoy': '555444333', 'loyalty:Flying Blue': '1234567', 'loyalty:Air India Flying Returns': '99887766' })
  assert.throws(() => clean('travel', { loyalty: 'Flying Blue' }), /Write each loyalty number after its programme/)
  assert.throws(() => clean('travel', {}), /at least one detail/)
  assert.throws(() => clean('insurance', { notes: 'x' }), /at least one detail/)
  assert.deepEqual(clean('insurance', { provider: 'Aetna', member_id: 'W123456789', group_number: 'G-77', cvv: '123' }), { provider: 'Aetna', member_id: 'W123456789', group_number: 'G-77' })
})

test('a task reads travel and insurance preferences but only ever fills the numbers', opts, async () => {
  const { u } = await signedIn()
  const me = await vault.add(u.id, 'travel', 'Me', { seat: 'aisle', meal: 'vegetarian', airlines: 'IndiGo', hotel_areas: 'near the old town', loyalty: 'Flying Blue 1234567\nAir India Flying Returns 99887766', known_traveller_number: 'KTN98765', passport_number: 'Z1234567', passport_expiry: '2031-05-01' })
  const mum = await vault.add(u.id, 'insurance', 'Mum', { provider: 'Aetna', plan: 'Choice POS II', member_id: 'W123456789', group_number: 'G-77' })
  assert.equal(me.hint, 'Aisle seat · Vegetarian meal · Flies IndiGo · Stays near the old town · Member of Flying Blue, Air India Flying Returns')
  assert.equal(mum.hint, 'Aetna · Choice POS II')
  const listed = await describeVault(u.id)
  assert.match(listed, new RegExp(`${me.id}: \\[travel\\] Me \\(Aisle seat · Vegetarian meal .*\\); fields: known_traveller_number, passport_number, passport_expiry, loyalty:Flying Blue, loyalty:Air India Flying Returns`))
  assert.match(listed, new RegExp(`${mum.id}: \\[insurance\\] Mum \\(Aetna · Choice POS II\\); fields: member_id, group_number`))
  assert.ok(!/1234567|99887766|KTN98765|Z1234567|W123456789|G-77/.test(listed), 'no number is listed')
  assert.equal(await vault.reveal(u.id, me.id, 'loyalty:Flying Blue'), '1234567')
  assert.equal(await vault.reveal(u.id, me.id, 'loyalty:flying returns'), '99887766', 'a programme named in part, in any case')
  await assert.rejects(vault.reveal(u.id, me.id, 'loyalty:Flying'), /More than one programme matches/)
  await assert.rejects(vault.reveal(u.id, me.id, 'loyalty:SkyMiles'), /No loyalty number for SkyMiles\. Saved programmes are Flying Blue, Air India Flying Returns/)
  assert.equal(await vault.reveal(u.id, mum.id, 'member_id', 'https://clinic.example/book'), 'W123456789', 'not tied to a site, as a login is')
  const [{ n }] = await q<{ n: string }>(`SELECT count(*) as n FROM vault_items WHERE position(convert_to('W123456789', 'UTF8') in sealed) > 0 OR hint LIKE '%1234567%' OR hint LIKE '%W1234%'`)
  assert.equal(n, '0', 'numbers are sealed, never in the hint')
})

test('saving to a profile adds to the item of that name', opts, async () => {
  const { u } = await signedIn()
  assert.equal(await vault.saveProfile(u.id, 'travel', 'Me', { seat: '', meal: undefined }), undefined, 'nothing given, nothing saved')
  const id = (await vault.saveProfile(u.id, 'travel', '', { seat: 'window' }))!
  assert.equal((await vault.get(u.id, id))!.label, 'Me')
  assert.equal(await vault.saveProfile(u.id, 'travel', 'me', { meal: 'vegan', 'loyalty:Flying Blue': '1234567' }), id, 'the same profile, whatever the case of its name')
  assert.equal((await vault.get(u.id, id))!.hint, 'Window seat · Vegan meal · Member of Flying Blue')
  await vault.saveProfile(u.id, 'travel', 'Me', { seat: 'aisle' })
  assert.match((await vault.get(u.id, id))!.hint!, /^Aisle seat/, 'what they say now replaces what they said before')
  await vault.saveProfile(u.id, 'travel', 'Me', { seat: 'no preference', meal: 'any' })
  assert.match((await vault.get(u.id, id))!.hint!, /^Any seat · Any meal/, 'not minding is an answer too, kept so it is not asked again')
  const mum = (await vault.saveProfile(u.id, 'travel', 'Mum', { seat: 'aisle' }))!
  assert.notEqual(mum, id, 'each traveller has their own')
  assert.deepEqual((await vault.list(u.id)).map((i) => i.label), ['Me', 'Mum'])
})

test('travel and insurance are saved from the Vault page and through a secure link for someone else', opts, async () => {
  const { u, cookie } = await signedIn()
  const add = (body: unknown) => fetch(`${base}/api/vault`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await add({ section: 'travel', label: 'Me', fields: { seat: 'window', loyalty: 'Flying Blue 1234567' } })).status, 200)
  assert.equal((await add({ section: 'agent', label: 'x', fields: { username: 'a' } })).status, 400, 'agent items are only made by the agent')
  const bad = await add({ section: 'travel', label: 'Me', fields: { loyalty: 'Flying Blue' } })
  assert.equal(bad.status, 400)
  assert.match((await bad.json()).error, /one a line/)
  const t = await tasks.create(u.id, 'Book a doctor for Mum', null, 'whatsapp', 'x')
  await tasks.update(t.id, { status: 'waiting_on_user', waitingFor: "Mum's insurance" })
  const link = await createLink(u.id, 'insurance', { for: 'Mum' }, { taskId: t.id })
  const token = link.url.split('/s/')[1]!
  const info = await (await fetch(`${base}/api/links/${token}`, { headers: { cookie } })).json()
  assert.deepEqual([info.purpose, info.meta.for], ['insurance', 'Mum'])
  const r = await fetch(`${base}/api/links/${token}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Mum', fields: { provider: 'Aetna', member_id: 'W123456789' } }) })
  assert.equal(r.status, 200)
  assert.deepEqual((await vault.list(u.id)).map((i) => [i.section, i.label, i.hint]), [['insurance', 'Mum', 'Aetna'], ['travel', 'Me', 'Window seat · Member of Flying Blue']])
  assert.match(String((await jobs.pending(u.id, 'task_run'))[0]!.payload.resume), /saved Mum \(insurance, vault id/)
})
