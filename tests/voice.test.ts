import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handle } from '../src/server.ts'
import '../src/routes.ts'
import { closeDb } from '../src/db/pool.ts'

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
})
after(async () => {
  server.close()
  if (hasDb) await closeDb()
})

test('OpenAI call webhooks must be signed', opts, async () => {
  const r = await fetch(`${base}/api/webhooks/openai`, { method: 'POST', body: '{"type":"realtime.call.incoming","data":{"call_id":"x"}}', headers: { 'webhook-id': 'a', 'webhook-timestamp': '1', 'webhook-signature': 'v1,AAAA' } })
  assert.equal(r.status, 401)
})
