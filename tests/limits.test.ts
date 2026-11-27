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
  delete process.env.IMPULSE_EDGE_SECRET
  assert.equal(clientAddress({ 'cf-connecting-ip': '198.51.100.7', 'x-real-ip': '203.0.113.5', 'x-forwarded-for': '203.0.113.5' }), '203.0.113.5', 'a forged Cloudflare header does not change who they are')
  assert.equal(clientAddress({ 'cf-connecting-ip': '198.51.100.7' }, '10.1.2.3'), '10.1.2.3')
  // Cloudflare's header is believed on a request that carries the edge's secret, and only on such a request.
  process.env.IMPULSE_EDGE_SECRET = 'edge-secret-for-tests-0123456789'
  assert.equal(clientAddress({ 'x-impulse-edge': 'edge-secret-for-tests-0123456789', 'cf-connecting-ip': '198.51.100.7', 'x-real-ip': '172.70.1.1' }), '198.51.100.7', 'through the edge: the visitor, not the edge\'s own address')
  assert.equal(clientAddress({ 'x-impulse-edge': 'a-wrong-secret-of-the-same-size!', 'cf-connecting-ip': '198.51.100.7', 'x-real-ip': '203.0.113.5' }), '203.0.113.5')
  assert.equal(clientAddress({ 'cf-connecting-ip': '198.51.100.7', 'x-real-ip': '203.0.113.5' }), '203.0.113.5', 'round the edge: the forged header is ignored')
  delete process.env.IMPULSE_EDGE_SECRET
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
  // A flood from many unknown numbers: each would get one reply, so the replies have a total for the day too.
  process.env.IMPULSE_STRANGER_REPLIES_PER_DAY = '3'
  try {
    for (let i = 0; i < 6; i++) await handleInbound({ id: `f${i}`, channel: 'sms', from: `+1202555020${i}`, threadId: `+1202555020${i}`, at: new Date(), kind: 'text', text: 'hi' }, { channel: () => sms })
    assert.equal(sms.sent.length, 3, 'one earlier, two more, then the day\'s total is reached')
  } finally {
    delete process.env.IMPULSE_STRANGER_REPLIES_PER_DAY
  }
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

test('one account cannot turn Impulse into a spam machine: email is rationed per person, per new recipient and in total', opts, async () => {
  const { emailRefused } = await import('../src/safety/limits.ts')
  process.env.IMPULSE_EMAILS_OUT_PER_PERSON_PER_DAY = '5'
  process.env.IMPULSE_EMAIL_RECIPIENTS_PER_PERSON_PER_DAY = '2'
  process.env.IMPULSE_EMAILS_OUT_PER_DAY = '5'
  try {
    assert.equal(await emailRefused('u1', ['a@x.com']), undefined)
    assert.equal(await emailRefused('u1', ['A@x.com ']), undefined, 'writing again to the same address is not a new recipient')
    assert.equal(await emailRefused('u1', ['b@x.com']), undefined)
    assert.match((await emailRefused('u1', ['c@x.com']))!, /may write to 2 different people a day/)
    assert.equal(await emailRefused('u1', ['a@x.com']), undefined, 'the people already written to can still be answered')
    assert.match((await emailRefused('u1', ['a@x.com']))!, /today's limit of 5 emails/)
    // Someone else has their own count, until Impulse's total for the day is reached.
    assert.equal(await emailRefused('u2', ['d@x.com']), undefined)
    assert.match((await emailRefused('u3', ['e@x.com']))!, /Impulse has reached its limit on emails for today/)
  } finally {
    for (const k of ['IMPULSE_EMAILS_OUT_PER_PERSON_PER_DAY', 'IMPULSE_EMAIL_RECIPIENTS_PER_PERSON_PER_DAY', 'IMPULSE_EMAILS_OUT_PER_DAY']) delete process.env[k]
  }
})

test('tools for attacking other systems are not run on the cloud computer; ordinary work is', async () => {
  const { commandRefused } = await import('../src/safety/limits.ts')
  for (const c of ['nmap -sS 10.0.0.0/8', 'sudo apt install -y masscan && masscan 0.0.0.0/0 -p80', './xmrig -o stratum+tcp://pool:3333', 'hydra -l admin -P pw.txt ssh://host', 'python3 sqlmap.py -u http://x/?id=1 ; sqlmap -u x']) assert.ok(commandRefused(c), c)
  for (const c of ['python3 make_sheet.py', 'ffmpeg -i in.mp4 out.mp3', 'curl -s https://example.com/data.json | jq .', 'git clone https://github.com/a/b && npm test', 'libreoffice --headless --convert-to pdf report.docx', 'echo "john smith" > names.txt && cat names.txt | sort']) assert.equal(commandRefused(c), undefined, c)
})

test('both agents and the monitor are told what Impulse will not be used for', async () => {
  const { MAIN_SYSTEM, TASK_SYSTEM } = await import('../src/agent/prompts.ts')
  for (const p of [MAIN_SYSTEM, TASK_SYSTEM]) {
    assert.match(p, /What you will not be used for/)
    assert.match(p, /bulk or unsolicited messages, emails or calls/)
    assert.match(p, /sign-in codes, password resets or verifications for a phone number, email or account that is not the person's own/)
    assert.match(p, /probe, scan, overload or scrape at scale/)
  }
})

test('premium-rate, personal and offshore numbers are not called or texted; ordinary ones are, and unknown ranges are let through', opts, async () => {
  const { callNumberRefused, codeNumberRefused, callingCodeOf } = await import('../src/safety/numbers.ts')
  const { callable } = await import('../src/voice/calls.ts')
  const { codeRefused } = await import('../src/safety/limits.ts')
  // Calls: what an attacker would have Impulse ring.
  assert.match(callNumberRefused('+19005551234')!, /premium-rate/)
  assert.match(callNumberRefused('+449098790000')!, /premium-rate/)
  assert.match(callNumberRefused('+447012345678')!, /personal-forwarding/, 'UK 070, a known scam range')
  assert.match(callNumberRefused('+18765551234')!, /numbers in JM are not called yet/, 'Jamaica shares +1 but is billed as an international call')
  for (const n of ['+19005551234', '+449098790000', '+18765551234']) assert.equal(callable(n), false, n)
  // Calls: what people and businesses really have, including the numbers businesses publish.
  for (const n of ['+14155550123', '+16592157624', '+919800000100', '+912265550143', '+442079460000', '+447400123456', '+18005551234', '+443001234567']) {
    assert.equal(callNumberRefused(n), undefined, n)
    assert.equal(callable(n), true, n)
  }
  assert.equal(callNumberRefused('+12025550199'), undefined, 'a number the data cannot classify is not refused')
  // Sign-in codes: also not to numbers that cannot be a person's phone.
  for (const n of ['+19005551234', '+447012345678', '+18005551234', '+448451234567']) assert.equal(codeNumberRefused(n), 'Please use your own mobile number.', n)
  for (const n of ['+919800000100', '+14155550123', '+447400123456', '+97150123456', '+12025550199']) assert.equal(codeNumberRefused(n), undefined, n)
  assert.deepEqual(await codeRefused('203.0.113.50', '+19005551234'), { status: 400, message: 'Please use your own mobile number.' })
  // A flood aimed at one country's numbers stops at that country's share, and other countries still get codes.
  assert.deepEqual(['+919800000100', '+14155550123', 'junk'].map(callingCodeOf), ['91', '1', '?'])
  await q(`DELETE FROM limits WHERE key LIKE 'code:%'`) // an earlier test used up the day's total
  process.env.IMPULSE_CODES_PER_COUNTRY_PER_DAY = '2'
  process.env.IMPULSE_CODES_PER_ADDRESS_PER_HOUR = '100'
  process.env.IMPULSE_CODES_PER_ADDRESS_PER_DAY = '100'
  try {
    assert.equal(await codeRefused('203.0.113.51', '+998901234501'), undefined)
    assert.equal(await codeRefused('203.0.113.51', '+998901234502'), undefined)
    assert.equal((await codeRefused('203.0.113.51', '+998901234503'))?.status, 429)
    assert.equal(await codeRefused('203.0.113.51', '+919800000177'), undefined)
  } finally {
    for (const k of ['IMPULSE_CODES_PER_COUNTRY_PER_DAY', 'IMPULSE_CODES_PER_ADDRESS_PER_HOUR', 'IMPULSE_CODES_PER_ADDRESS_PER_DAY']) delete process.env[k]
  }
})

