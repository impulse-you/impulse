// Editing a vault item, as Instinct's vault allows (owner, 2026-12-08): opening one shows its everyday details, never a
// secret (a password, an authenticator key, a card number or security code, an ID number), only that one is kept. A
// secret left blank on Save stays as it was, and one typed replaces it. The value never comes back to the page.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { vault } from '../src/vault/vault.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { handle } from '../src/server.ts'
import { hashToken } from '../src/web/tokens.ts'
import '../src/routes.ts'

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
  if (hasDb) await closeDb()
})

let n = 0
async function person() {
  const u = await users.create(`+3519400${String(++n).padStart(5, '0')}`, { country: 'PT', timeZone: 'Europe/Lisbon', status: 'active', agentEmail: `vedit${n}@mail.impulse.you` })
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  return { u, cookie: `imp_s=${token}` }
}
const call = async (method: string, path: string, cookie: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, data: (await r.json().catch(() => ({}))) as Record<string, any>, text: '' }
}
const raw = async (path: string, cookie: string) => (await fetch(base + path, { headers: { cookie } })).text()

test('opening a login shows its name, username and websites, and only that its password and key are kept', opts, async () => {
  const { u, cookie } = await person()
  const item = await vault.add(u.id, 'login', 'Gmail', { username: 'sam@example.com', password: 'hunter2-secret', totp_secret: 'JBSWY3DPEHPK3PXP' }, ['gmail.com'])
  const r = await call('GET', `/api/vault/${item.id}`, cookie)
  assert.equal(r.status, 200)
  assert.deepEqual(r.data, { section: 'login', label: 'Gmail', sites: ['gmail.com'], fields: { username: 'sam@example.com' }, kept: ['password', 'totp_secret'] })
  const body = await raw(`/api/vault/${item.id}`, cookie)
  assert.doesNotMatch(body, /hunter2|JBSWY3DP/, 'no secret in the answer at all')
})

test('a card opens with its name, expiry and ZIP; its number shows only as its last four, its code not at all', opts, async () => {
  const { u, cookie } = await person()
  const card = await vault.add(u.id, 'card', 'Visa', { name: 'Sam Rao', number: '4111 1111 1111 1111', exp_month: '4', exp_year: '2031', cvv: '123', zip: '1000' })
  const r = await call('GET', `/api/vault/${card.id}`, cookie)
  assert.deepEqual(r.data.fields, { name: 'Sam Rao', exp_month: '04', exp_year: '2031', zip: '1000' })
  assert.deepEqual(r.data.kept, ['number', 'cvv'])
  assert.equal(r.data.last4, '1111')
  assert.doesNotMatch(await raw(`/api/vault/${card.id}`, cookie), /4111 ?1111 ?1111|"123"/)
})

test('saving keeps a secret left blank, replaces one typed, and updates the everyday details', opts, async () => {
  const { u, cookie } = await person()
  const item = await vault.add(u.id, 'login', 'Gmail', { username: 'sam@example.com', password: 'old-password' }, ['gmail.com'])
  const kept = await call('PUT', `/api/vault/${item.id}`, cookie, { label: 'Google', sites: ['google.com', 'gmail.com'], fields: { username: 'sam.rao@example.com', password: '' } })
  assert.equal(kept.status, 200)
  assert.equal(await vault.reveal(u.id, item.id, 'password'), 'old-password', 'left blank: kept')
  assert.equal(await vault.reveal(u.id, item.id, 'username'), 'sam.rao@example.com')
  const now = (await vault.get(u.id, item.id))!
  assert.deepEqual([now.label, now.sites, now.hint], ['Google', ['google.com', 'gmail.com'], 'sam.rao@example.com · google.com'])
  await call('PUT', `/api/vault/${item.id}`, cookie, { label: 'Google', sites: ['google.com'], fields: { username: 'sam.rao@example.com', password: 'new-password' } })
  assert.equal(await vault.reveal(u.id, item.id, 'password'), 'new-password', 'typed: replaced')
})

test('a new card number drops the saved security code unless a new one is typed with it', opts, async () => {
  const { u, cookie } = await person()
  const card = await vault.add(u.id, 'card', 'Visa', { number: '4111111111111111', exp_month: '04', exp_year: '2031', cvv: '123' })
  await call('PUT', `/api/vault/${card.id}`, cookie, { label: 'Visa', fields: { number: '', exp_month: '05', exp_year: '2032', cvv: '' } })
  assert.deepEqual((await call('GET', `/api/vault/${card.id}`, cookie)).data.kept, ['number', 'cvv'], 'same card, new expiry: the code stays')
  await call('PUT', `/api/vault/${card.id}`, cookie, { label: 'Visa', fields: { number: '5555555555554444', exp_month: '05', exp_year: '2032', cvv: '' } })
  const opened = await call('GET', `/api/vault/${card.id}`, cookie)
  assert.deepEqual([opened.data.kept, opened.data.last4], [['number'], '4444'], 'a code belongs to its card: gone with the old number')
})

test('a bad change is refused and nothing is changed; someone else’s item cannot be opened or saved', opts, async () => {
  const { u, cookie } = await person()
  const other = await person()
  const card = await vault.add(u.id, 'card', 'Visa', { number: '4111111111111111', exp_month: '04', exp_year: '2031' })
  const bad = await call('PUT', `/api/vault/${card.id}`, cookie, { label: 'Visa', fields: { number: '1234', exp_month: '04', exp_year: '2031' } })
  assert.equal(bad.status, 400)
  assert.equal((await call('GET', `/api/vault/${card.id}`, cookie)).data.last4, '1111')
  assert.equal((await call('GET', `/api/vault/${card.id}`, other.cookie)).status, 404)
  assert.equal((await call('PUT', `/api/vault/${card.id}`, other.cookie, { label: 'Mine', fields: {} })).status, 404)
  assert.equal((await vault.get(u.id, card.id))!.label, 'Visa')
})
