// The upload of an Instinct export (src/import/wire.ts): only a signed-in, admitted person; the size held to; checked
// to be an Instinct export from its directory and README alone before anything is queued; refused and deleted
// otherwise; a few a day per person; and any upload left unread swept after a day.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { handle } from '../src/server.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { hashToken } from '../src/web/tokens.ts'
import { NOT_INSTINCT, sweepImports, IMPORT_KEEP_MS } from '../src/import/wire.ts'
import { listKeys, putObject } from '../src/storage/r2.ts'
import { objects } from './helpers/memory-r2.ts'
import { makeZip } from './helpers/zipmake.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let server: Server
let base = ''
before(async () => {
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  if (hasDb) await wipe()
  delete process.env.IMPULSE_LIMITS
})
after(async () => {
  server.close()
  if (hasDb) await closeDb()
})

let n = 0
async function person(status = 'active') {
  const u = await users.create(`+3519200${String(++n).padStart(5, '0')}`, { country: 'PT', timeZone: 'Europe/Lisbon', status, agentEmail: `imp${n}x@mail.impulse.you` })
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  return { u, cookie: `imp_s=${token}` }
}
const upload = async (cookie: string | undefined, body: Uint8Array) => {
  const r = await fetch(`${base}/api/me/import/instinct`, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/zip' }, body: body as BodyInit })
  return { status: r.status, data: (await r.json().catch(() => ({}))) as { error?: string; ok?: boolean } }
}
const instinct = () => makeZip([{ name: 'README.md', data: '# Your Instinct data\n' }, { name: 'what-instinct-knows/memory.md', data: '# What Instinct remembers\n\n## Sam\n\n- Bakes.\n' }])
const uploads = async (userId: string) => (await listKeys(`imports/${userId}/`)).length
const queued = (userId: string) => q<{ id: string }>(`SELECT id FROM jobs WHERE kind = 'instinct_import' AND user_id = $1`, [userId])

test('an Instinct export from a signed-in person is stored in their import folder and queued once', opts, async () => {
  assert.equal((await upload(undefined, instinct())).status, 401)
  const waiting = await person('waitlisted')
  assert.equal((await upload(waiting.cookie, instinct())).status, 403, 'it costs a model call, so only once admitted')
  const { u, cookie } = await person()
  const r = await upload(cookie, instinct())
  assert.deepEqual([r.status, r.data.ok], [200, true])
  assert.equal(await uploads(u.id), 1)
  const [job] = await queued(u.id)
  assert.match(job!.id, new RegExp(`^instinct_import:imports/${u.id}/[0-9a-f-]{36}\\.zip$`))
})

test('Impulse’s own export, another zip and a file that is not a zip are refused and not kept', opts, async () => {
  const { u, cookie } = await person()
  for (const body of [makeZip([{ name: 'README.md', data: '# Your Impulse data\n' }]), makeZip([{ name: 'photo.jpg', data: 'x' }]), new TextEncoder().encode('not a zip at all, just words that go on for long enough')]) {
    const r = await upload(cookie, body)
    assert.deepEqual([r.status, r.data.error], [400, NOT_INSTINCT])
  }
  assert.equal(await uploads(u.id), 0)
  assert.equal((await queued(u.id)).length, 0)
})

test('an empty file, one past the size ceiling, and more than a few a day are refused', opts, async () => {
  const { cookie } = await person()
  assert.equal((await upload(cookie, new Uint8Array(0))).status, 400)
  process.env.IMPULSE_IMPORT_MB = '0.0001'
  try {
    assert.equal((await upload(cookie, instinct())).status, 413)
  } finally {
    delete process.env.IMPULSE_IMPORT_MB
  }
  for (let i = 0; i < 3; i++) assert.equal((await upload(cookie, instinct())).status, 200)
  assert.equal((await upload(cookie, instinct())).status, 429, 'three a day per person')
})

test('an upload left unread is swept after a day, and a fresh one is left alone', opts, async () => {
  const { u } = await person()
  await putObject(`imports/${u.id}/00000000-0000-4000-8000-000000000001.zip`, instinct(), 'application/zip')
  await putObject(`imports/${u.id}/00000000-0000-4000-8000-000000000002.zip`, instinct(), 'application/zip')
  for (const [k, o] of objects) if (k.endsWith('0001.zip')) o.at = new Date(Date.now() - IMPORT_KEEP_MS - 60_000)
  await sweepImports()
  assert.deepEqual(await listKeys(`imports/${u.id}/`), [`imports/${u.id}/00000000-0000-4000-8000-000000000002.zip`])
})
