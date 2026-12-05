import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handle } from '../src/server.ts'
import '../src/routes.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { PgSandboxRegistry, identities, memory, messages, users } from '../src/db/repo.ts'
import { E2BMachines, type SandboxApi } from '../src/computer/e2b.ts'
import { setMachines } from '../src/computer/machines.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { vault } from '../src/vault/vault.ts'
import { deleteAccount, deleteImportedData } from '../src/web/account.ts'
import { pages } from '../src/pages/pages.ts'
import { config } from '../src/config.ts'
import { connectLink, saveTokens } from '../src/connect/oauth.ts'
import { hashToken, newToken } from '../src/web/tokens.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const r2 = { skip: hasDb && config.r2.accessKeyId ? false : 'needs the test database and R2' }
let server: Server
let base = ''

/** A stand-in for E2B: lists sandboxes by their metadata, and kills them, except those set to refuse. */
const e2bSandboxes = new Map<string, Record<string, string>>()
const killed: string[] = []
const refuse = new Set<string>()
const fakeE2B: SandboxApi = {
  create: async () => { throw new Error('not in these tests') },
  connect: async () => { throw new Error('not in these tests') },
  find: async () => [],
  fork: async () => [],
  setProxy: async () => {},
  proxyOf: async () => undefined,
  list: async (metadata) => [...e2bSandboxes].filter(([, m]) => Object.entries(metadata).every(([k, v]) => m[k] === v)).map(([sandboxId, m]) => ({ sandboxId, metadata: m, state: 'paused' as const, startedAt: new Date(0) })),
  async *pages(metadata) {
    yield await fakeE2B.list(metadata)
  },
  kill: async (id) => {
    killed.push(id)
    if (refuse.has(id)) throw new Error('503: service busy')
    return e2bSandboxes.delete(id)
  },
}
// Deleting an account reaches E2B: here it reaches only the stand-in, and the real key is not there to be used.
const realKey = config.e2bKey
delete process.env.E2B_API_KEY
config.e2bKey = undefined

before(async () => {
  setKek(new LocalKek())
  setMachines(new E2BMachines({ apiKey: 'not-a-key', api: fakeE2B, warn: () => {} }))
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
  setMachines(undefined)
  config.e2bKey = realKey
  if (hasDb) await closeDb()
})

async function someone(phone = '+15550010001') {
  const u = await users.create(phone, { status: 'active', agentEmail: `${phone.slice(-6)}@mail.impulse.you` })
  await users.update(u.id, { name: 'Del Test', email: 'del@example.com' })
  await identities.upsert(u.id, 'whatsapp', phone)
  return (await users.byId(u.id))!
}

test('deleting an account erases what Impulse holds and frees the number (R14.4)', opts, async () => {
  const u = await someone()
  await memory.add(u.id, 'fact', 'Allergic to peanuts')
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'x', replyTo: null, kind: 'text', body: 'hello', meta: null, taskId: null })
  await vault.add(u.id, 'login', 'Site', { username: 'a', password: 'secret-1' })
  await saveTokens(u.id, 'google', { access_token: 't' })
  await deleteAccount(u.id)
  for (const table of ['memory_notes', 'messages', 'vault_items', 'connectors', 'identities', 'sessions']) {
    assert.equal((await q(`SELECT 1 FROM ${table} WHERE user_id = $1`, [u.id])).length, 0, table)
  }
  const gone = (await users.byId(u.id))!
  assert.equal(gone.status, 'deleted')
  assert.equal(gone.name, null)
  assert.ok(!(await users.byPhone('+15550010001')), 'the number can sign up again')
})

test('deleting an account kills every sandbox the person has at E2B, forks too, and keeps a record of any that would not die', opts, async () => {
  e2bSandboxes.clear()
  killed.length = 0
  refuse.clear()
  const u = await someone()
  const other = await someone('+15550010002')
  const registry = new PgSandboxRegistry()
  const mine = { app: 'impulse', userId: u.id, kind: 'browser' }
  await registry.setPrimary(u.id, 'browser', 'sbx-browser')
  await registry.setPrimary(u.id, 'computer', 'sbx-computer')
  await registry.setPrimary(other.id, 'browser', 'sbx-other')
  // A fork's row is written with its token and its person; another fork never got a row. Forks carry their
  // primary's metadata, so E2B lists both under the person.
  await registry.setToken('fork-1', 'ftok-1', u.id)
  for (const id of ['sbx-browser', 'fork-1', 'fork-2']) e2bSandboxes.set(id, mine)
  e2bSandboxes.set('sbx-computer', { ...mine, kind: 'computer' })
  e2bSandboxes.set('sbx-other', { app: 'impulse', userId: other.id, kind: 'browser' })
  // E2B will not kill two of them right now.
  refuse.add('sbx-computer')
  refuse.add('fork-2')
  await deleteAccount(u.id)
  assert.deepEqual([...killed].sort(), ['fork-1', 'fork-2', 'sbx-browser', 'sbx-computer'], 'every one of theirs was asked to die, and nobody else\'s')
  assert.deepEqual([...e2bSandboxes.keys()].sort(), ['fork-2', 'sbx-computer', 'sbx-other'])
  // Those still alive keep a row under the person, so they can be found again; the rest are gone.
  assert.deepEqual(await q(`SELECT id, user_id AS "userId" FROM sandboxes ORDER BY id`), [
    { id: 'fork-2', userId: u.id },
    { id: 'sbx-computer', userId: u.id },
    { id: 'sbx-other', userId: other.id },
  ])
})

test('deleting imported data keeps the account and what the person told us', opts, async () => {
  const u = await someone()
  await memory.add(u.id, 'observation', 'Flight to Goa on 12 Dec')
  await memory.add(u.id, 'fact', 'Vegetarian')
  await saveTokens(u.id, 'google', { access_token: 't' })
  await deleteImportedData(u.id)
  assert.deepEqual((await memory.all(u.id)).map((m) => m.kind), ['fact'])
  assert.equal((await q(`SELECT 1 FROM connectors WHERE user_id = $1`, [u.id])).length, 0)
})

test('a page keeps its link when edited (R13.3)', r2, async () => {
  const u = await someone()
  const p = await pages.create(u.id, 'Trip', '<h1>Draft</h1>')
  const again = await pages.update(u.id, p.id, { html: '<h1>Final</h1>' })
  assert.equal(again.url, p.url)
  const row = (await pages.byId(p.id))!
  assert.equal(row.version, 2)
  assert.match((await pages.html(row))!, /Final/)
})

test('a connect link from chat leads the signed-in owner to Google\'s consent screen (R7.1)', opts, async () => {
  const u = await someone()
  const link = await connectLink(u.id, 'google')
  const path = link.replace(/^https?:\/\/[^/]+/, '')
  const anon = await fetch(`${base}${path}`, { redirect: 'manual' })
  assert.match(anon.headers.get('location')!, /^\/signin\?next=/, 'signs in first')
  const token = newToken(32)
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,now() + interval '1 day')`, [hashToken(token), u.id])
  const r = await fetch(`${base}${path}`, { redirect: 'manual', headers: { cookie: `imp_s=${token}` } })
  const to = new URL(r.headers.get('location')!)
  assert.equal(to.hostname, 'accounts.google.com')
  assert.match(to.searchParams.get('scope')!, /gmail\.modify.*calendar/)
  assert.equal(to.searchParams.get('redirect_uri'), `${config.publicUrl.replace(/\/$/, '')}/api/connect/google/callback`)
})

test('a file sent between agents opens only for that pair (R10.14)', r2, async () => {
  const { seal, unseal } = await import('../src/vault/kms.ts')
  const sealed = await seal({ data: Buffer.from('itinerary').toString('base64') }, 'share:A:B')
  assert.ok((await unseal<{ data: string }>(sealed, 'share:A:B')).data)
  await assert.rejects(unseal(sealed, 'share:A:C'))
})
