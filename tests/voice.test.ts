import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handle } from '../src/server.ts'
import '../src/routes.ts'
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { allMainTools } from '../src/agent/turn.ts'
import { sipUri } from '../src/voice/calls.ts'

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

test('a call to the Twilio number is bridged to the voice model over SIP with the caller\'s number (R12.2)', opts, async () => {
  const form = { CallSid: 'CA1', From: '+15550001111', To: config.twilio.from ?? '' }
  const url = `${config.publicUrl.replace(/\/$/, '')}/api/webhooks/twilio/voice`
  const sig = createHmac('sha1', config.twilio.token!).update(url + Object.keys(form).sort().map((k) => k + form[k as keyof typeof form]).join('')).digest('base64')
  const r = await fetch(`${base}/api/webhooks/twilio/voice`, { method: 'POST', body: new URLSearchParams(form), headers: { 'x-twilio-signature': sig, 'content-type': 'application/x-www-form-urlencoded' } })
  const xml = await r.text()
  assert.match(xml, /<Dial><Sip>sip:proj_[^@]*@sip\.api\.openai\.com;transport=tls\?X-Impulse-From=%2B15550001111<\/Sip><\/Dial>/)
  const forged = await fetch(`${base}/api/webhooks/twilio/voice`, { method: 'POST', body: new URLSearchParams(form), headers: { 'x-twilio-signature': 'nope' } })
  assert.equal(forged.status, 401)
})

test('OpenAI call webhooks must be signed', opts, async () => {
  const r = await fetch(`${base}/api/webhooks/openai`, { method: 'POST', body: '{"type":"realtime.call.incoming","data":{"call_id":"x"}}', headers: { 'webhook-id': 'a', 'webhook-timestamp': '1', 'webhook-signature': 'v1,AAAA' } })
  assert.equal(r.status, 401)
})

test('Concierge is US-only and early access; others get a script instead (R12.1)', opts, async () => {
  const u = await users.create('+15550002222', { status: 'active', agentEmail: 'voice1@mail.impulse.you' })
  const tools = await allMainTools(u, { ended: false, sent: 0, origin: 'reply' })
  const call = tools.find((x) => x.name === 'call_business')!
  assert.match(String(await call.run({ phone: '+912012345678', purpose: 'book a table', details: '2 people, 8pm' })), /US-only/)
  assert.match(String(await call.run({ phone: '+14155550000', purpose: 'book a table', details: '2 people, 8pm' })), /early access/)
  assert.match(sipUri({ 'X-Impulse-Call': 'c1' }), /\?X-Impulse-Call=c1$/)
})
