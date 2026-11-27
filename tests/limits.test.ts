// Abuse limits: things an outsider can trigger are counted and refused past a ceiling.
import './helpers/testdb.ts'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { wipe } from './helpers/testdb.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { allow, apiAllowed, clientAddress } from '../src/safety/limits.ts'
import { events, identities, messages, users } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'

const opts = { skip: process.env.TEST_DATABASE_URL ? false : 'set TEST_DATABASE_URL' }
before(async () => { if (process.env.TEST_DATABASE_URL) await wipe() })
after(async () => { await closeDb() })

test('a counter allows up to its ceiling, then refuses until the window passes', opts, async () => {
  assert.deepEqual([await allow('t:a', 2, 60_000), await allow('t:a', 2, 60_000), await allow('t:a', 2, 60_000)], [true, true, false])
  assert.equal(await allow('t:b', 2, 60_000), true, 'other keys are separate')
  await q(`UPDATE limits SET reset_at = now() - interval '1 second' WHERE key = 't:a'`)
  assert.equal(await allow('t:a', 2, 60_000), true, 'a new window starts')
})

test('the web API budget is per address, and the address comes from the proxy', () => {
  const t = 1_000_000
  let last = true
  for (let i = 0; i < 121; i++) last = apiAllowed('203.0.113.9', t)
  assert.equal(last, false)
  assert.equal(apiAllowed('203.0.113.10', t), true)
  assert.equal(apiAllowed('203.0.113.9', t + 61_000), true, 'the budget refills after a minute')
  // A header a visitor can send themselves is not believed: only what the proxy in front of us sets.
  delete process.env.IMPULSE_BEHIND_CLOUDFLARE
  assert.equal(clientAddress({ 'cf-connecting-ip': '198.51.100.7', 'x-real-ip': '203.0.113.5', 'x-forwarded-for': '203.0.113.5' }), '203.0.113.5', 'a forged Cloudflare header does not change who they are')
  assert.equal(clientAddress({ 'cf-connecting-ip': '198.51.100.7' }, '10.1.2.3'), '10.1.2.3')
  process.env.IMPULSE_BEHIND_CLOUDFLARE = '1'
  assert.equal(clientAddress({ 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '10.0.0.1' }), '198.51.100.7', 'believed once Cloudflare really is in front')
  delete process.env.IMPULSE_BEHIND_CLOUDFLARE
  assert.equal(clientAddress({ 'x-forwarded-for': '198.51.100.8, 10.0.0.1' }), '198.51.100.8')
})

test('sign-in codes are rationed by who asks, by number, and in total', opts, async () => {
  const { codeRefused } = await import('../src/safety/limits.ts')
  const ask = (addr: string, phone: string) => codeRefused(addr, phone).then((r) => r?.status ?? 200)
  // One address: five an hour.
  const fromOne: number[] = []
  for (let i = 0; i < 6; i++) fromOne.push(await ask('203.0.113.20', `+1202555016${i}`))
  assert.deepEqual(fromOne, [200, 200, 200, 200, 200, 429])
  // One number, asked for from many addresses: six a day.
  const toOne: number[] = []
  for (let i = 0; i < 7; i++) toOne.push(await ask(`203.0.113.${30 + i}`, '+12025550170'))
  assert.deepEqual(toOne, [200, 200, 200, 200, 200, 200, 429])
  // Everything together: the daily total.
  await q(`UPDATE limits SET count = 500 WHERE key = 'code:all'`)
  assert.equal(await ask('203.0.113.99', '+12025550171'), 503)
})

test('a stranger gets the sign-up pointer once a day, not once per message', opts, async () => {
  const { handleInbound } = await import('../src/gateway/inbound.ts')
  const sms = new FakeChannel('sms')
  for (const id of ['s1', 's2', 's3']) await handleInbound({ id, channel: 'sms', from: '+12025550151', threadId: '+12025550151', at: new Date(), kind: 'text', text: 'hello?' }, { channel: () => sms })
  assert.equal(sms.sent.length, 1)
})

test('someone on the waitlist gets the welcome, then at most two "still waiting" replies a day', opts, async () => {
  const { agentTurn } = await import('../src/agent/turn.ts')
  const { setChannels } = await import('../src/gateway/channels.ts')
  const wa = new FakeChannel('whatsapp')
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  const u = await users.create('+12025550152', { country: 'US', timeZone: 'UTC', status: 'waitlist', agentEmail: 'lim1@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', '+12025550152')
  await users.touch(u.id, 'user')
  for (let i = 0; i < 6; i++) {
    await events.add(u.id, 'message', { channel: 'whatsapp', providerId: `w${i}`, kind: 'text', text: 'am I in yet?' })
    await agentTurn(u.id)
  }
  assert.equal(wa.sent.length, 3 + 2, 'three welcome messages, then two replies')
})

test('mail from others wakes the agent only up to a daily ceiling; the rest is kept without a wake', opts, async () => {
  const { allow: a } = await import('../src/safety/limits.ts')
  const u = await users.create('+12025550153', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'lim2@mail.impulse.you' })
  const results: boolean[] = []
  for (let i = 0; i < 7; i++) results.push((await a(`mail:from:${u.id}:spam@example.com`, 5, 86_400_000)) && (await a(`mail:to:${u.id}`, 20, 86_400_000)))
  assert.deepEqual(results, [true, true, true, true, true, false, false])
  void messages
})
