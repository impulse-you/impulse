// Abuse limits: things an outsider can trigger are counted and refused past a ceiling.
import './helpers/testdb.ts'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { wipe } from './helpers/testdb.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { allow, apiAllowed, apiLimiter, clientAddress } from '../src/safety/limits.ts'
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

test('the web API budget per network holds across copies: each shares its count with the others', opts, async () => {
  // Two copies of the app, each with its own memory, behind one load balancer.
  const a = apiLimiter()
  const b = apiLimiter()
  const net = 'net:198.51.100.20'
  const now = Date.now()
  for (let i = 0; i < 6; i++) assert.equal(a.allowed(net, 10, now), true)
  for (let i = 0; i < 6; i++) assert.equal(b.allowed(net, 10, now), true, 'each copy alone is under the ceiling')
  await a.flush()
  await b.flush()
  // Each copy learns the total the next time it shares (every two seconds while it is asked): from then on it refuses.
  a.allowed(net, 10, now)
  await a.flush()
  assert.equal(a.allowed(net, 10, now), false, 'twelve in all: the first copy refuses')
  b.allowed(net, 10, now)
  await b.flush()
  assert.equal(b.allowed(net, 10, now), false, 'and so does the second')
  assert.equal(a.allowed('net:198.51.100.21', 10, now), true, 'another network has its own budget')
  const [row] = await q<{ count: number }>(`SELECT count FROM limits WHERE key = $1`, [`api:${net}`])
  assert.ok(row && row.count >= 12, 'the count lives in Postgres, where every copy reads it')
  // A copy that only just started learns the count on its first share.
  const c = apiLimiter()
  c.allowed(net, 10, now)
  await c.flush()
  assert.equal(c.allowed(net, 10, now), false)
})

test('a copy follows the shared count when its minute starts again, and never refuses on what it believed before', opts, async () => {
  const a = apiLimiter()
  const net = 'net:198.51.100.40'
  const now = Date.now()
  for (let i = 0; i < 8; i++) a.allowed(net, 10, now)
  await a.flush()
  // The shared row's minute ends (another copy began it earlier) while this copy's own has not.
  await q(`UPDATE limits SET reset_at = now() - interval '1 second' WHERE key = $1`, [`api:${net}`])
  a.allowed(net, 10, now)
  await a.flush()
  for (let i = 0; i < 9; i++) assert.equal(a.allowed(net, 10, now), true, `request ${i + 2} of the new minute`)
  assert.equal(a.allowed(net, 10, now), false, 'the eleventh of the new minute is refused')
})

test('when the database cannot be reached, each copy still holds its own count', async () => {
  const lost = apiLimiter(async () => { throw new Error('database away') })
  const now = Date.now()
  for (let i = 0; i < 5; i++) assert.equal(lost.allowed('net:198.51.100.30', 5, now), true)
  await lost.flush()
  assert.equal(lost.allowed('net:198.51.100.30', 5, now), false, 'the sixth is refused on what this copy counted')
  assert.equal(lost.allowed('net:198.51.100.30', 5, now + 61_000), true, 'and the window still refills')
})

test('the web API budget is per address, and the address comes from the proxy', () => {
  const t = 1_000_000
  let last = true
  process.env.IMPULSE_API_PER_MINUTE = '120'
  for (let i = 0; i < 121; i++) last = apiAllowed('203.0.113.9', 1, t)
  assert.equal(last, false)
  assert.equal(apiAllowed('203.0.113.10', 1, t), true)
  assert.equal(apiAllowed('203.0.113.9', 1, t + 61_000), true, 'the budget refills after a minute')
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
  process.env.IMPULSE_CODES_PER_ADDRESS_PER_HOUR = '5'
  process.env.IMPULSE_CODES_PER_DAY = '500' // a total across everyone is off unless set
  // One address: five an hour here (twenty by default).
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
  delete process.env.IMPULSE_CODES_PER_ADDRESS_PER_HOUR
  delete process.env.IMPULSE_CODES_PER_DAY
  delete process.env.IMPULSE_API_PER_MINUTE
  await q(`DELETE FROM limits WHERE key LIKE 'code:%'`)
})

test('a stranger gets the sign-up pointer once a day, not once per message', opts, async () => {
  const { handleInbound } = await import('../src/gateway/inbound.ts')
  const sms = new FakeChannel('sms')
  process.env.IMPULSE_STRANGER_REPLIES_PER_DAY = '3' // a total across all unknown senders is off unless set
  for (const id of ['s1', 's2', 's3']) await handleInbound({ id, channel: 'sms', from: '+12025550151', threadId: '+12025550151', at: new Date(), kind: 'text', text: 'hello?' }, { channel: () => sms })
  assert.equal(sms.sent.length, 1)
  // Many unknown numbers: each gets one reply, up to the day's total when one is set.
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
})

test('text-pumping fraud is stopped by its pattern, not by a ceiling on sign-ups', opts, async () => {
  const { codeRefused, codeEntered, ceilings } = await import('../src/safety/limits.ts')
  const { setChannels } = await import('../src/gateway/channels.ts')
  setChannels({ get: () => undefined })
  await q(`DELETE FROM limits WHERE key LIKE 'code:%' OR key LIKE 'alert:%'`)
  assert.equal(ceilings.codesPerDay(), Infinity, 'no total on codes unless one is set')
  const from = (i: number) => `203.0.113.${i % 250}`
  // Real sign-ups: scattered numbers from many networks, as many as come. None is refused.
  for (let i = 0; i < 80; i++) assert.equal(await codeRefused(`198.51.${i}.7`, `+9198${String(10000000 + i * 7919).slice(-8)}`), undefined, `sign-up ${i}`)
  // Fraud walks through consecutive numbers: a block of a thousand gets 30 codes a day, whatever networks ask.
  process.env.IMPULSE_CODES_PER_BLOCK_PER_DAY = '30'
  const block: number[] = []
  for (let i = 0; i < 32; i++) block.push((await codeRefused(from(i), `+99890123${String(4000 + i)}`))?.status ?? 200)
  assert.deepEqual([block.slice(0, 30).every((x) => x === 200), block[30], block[31]], [true, 429, 429])
  assert.equal(await codeRefused('203.0.113.9', '+998901239999'), undefined, 'the next block is not affected')

  // The breaker: a country where codes are sent and almost never entered is paused; one where they are entered is not.
  await q(`DELETE FROM limits WHERE key LIKE 'code:%'`)
  process.env.IMPULSE_CODE_BREAKER_AFTER = '20'
  process.env.IMPULSE_CODES_PER_BLOCK_PER_DAY = '1000'
  try {
    for (let i = 0; i < 20; i++) assert.equal(await codeRefused(`192.0.2.${i}`, `+2126${String(10000000 + i * 104729).slice(-8)}`), undefined)
    assert.equal(await codeRefused('192.0.2.201', '+212698765432'), undefined, 'just sent: nobody has had time to enter them, so nothing is paused yet')
    await q(`UPDATE limits SET reset_at = now() - interval '1 second' WHERE key LIKE 'code:fresh:%'`) // two minutes later
    assert.equal((await codeRefused('192.0.2.200', '+212612345678'))?.status, 503, 'twenty sent to +212, none entered: paused')
    // India, same volume, but people enter their codes.
    for (let i = 0; i < 20; i++) {
      const n = `+9197${String(10000000 + i * 104729).slice(-8)}`
      assert.equal(await codeRefused(`192.0.3.${i}`, n), undefined)
      if (i % 2 === 0) await codeEntered(n)
    }
    assert.equal(await codeRefused('192.0.3.200', '+919712345678'), undefined, 'half were entered: nothing is paused')
  } finally {
    for (const k of ['IMPULSE_CODE_BREAKER_AFTER', 'IMPULSE_CODES_PER_BLOCK_PER_DAY']) delete process.env[k]
    await q(`DELETE FROM limits WHERE key LIKE 'code:%'`)
  }
})

test('limits count a whole IPv6 connection, not each of its addresses', async () => {
  const { network, clientAddress } = await import('../src/safety/limits.ts')
  assert.equal(network('203.0.113.9'), '203.0.113.9', 'an IPv4 address is its own network')
  assert.equal(network('2405:201:2020:b8d1:1111:2222:3333:4444'), '2405:201:2020:b8d1::/64')
  assert.equal(network('2405:201:2020:b8d1::1'), '2405:201:2020:b8d1::/64', 'another address on the same connection is the same visitor')
  assert.equal(network('2405:0201:2020:b8d1:ffff:ffff:ffff:ffff'), '2405:201:2020:b8d1::/64')
  assert.notEqual(network('2405:201:2020:b8d2::1'), network('2405:201:2020:b8d1::1'), 'a different connection is not')
  assert.equal(network('2001:db8::1'), '2001:db8:0:0::/64')
  assert.equal(network('::ffff:203.0.113.9'), '203.0.113.9')
  assert.equal(network(''), '')
  assert.equal(clientAddress({ 'x-real-ip': '2405:201:2020:b8d1:aaaa:bbbb:cccc:dddd' }), '2405:201:2020:b8d1::/64')
})

test('a script looping through phone numbers from one browser is stopped; a person signing in is not', opts, async () => {
  const { codeRefused, codeEnteredBy, newAccountRefused, newAccountCounted } = await import('../src/safety/limits.ts')
  const { newDevice, readDevice } = await import('../src/safety/device.ts')
  const { setChannels } = await import('../src/gateway/channels.ts')
  setChannels({ get: () => undefined })
  await q(`DELETE FROM limits WHERE key LIKE 'code:%' OR key LIKE 'acct:%' OR key LIKE 'alert:%'`)
  const dev = (id: string, ageMs = 60_000) => ({ id, ageMs })
  const num = (i: number) => `+9198${String(10000000 + i * 7919).slice(-8)}`
  const status = async (addr: string, phone: string, d: { id: string; ageMs: number } | null) => (await codeRefused(addr, phone, d))?.status ?? 200

  // The cookie: ours is read back, anyone else's is not.
  const value = newDevice(1_000_000_000_000)!
  assert.deepEqual(Object.keys(readDevice(value, 1_000_000_005_000)!), ['id', 'ageMs'])
  assert.equal(readDevice(value, 1_000_000_005_000)!.ageMs, 5000)
  assert.equal(readDevice(value.slice(0, -2) + 'xx'), undefined, 'a forged signature')
  assert.equal(readDevice('made.1700000000.up'), undefined)
  assert.equal(readDevice(undefined), undefined)

  // A person: their own number, a resend, then a mistyped number corrected. All fine.
  assert.deepEqual([await status('198.51.100.1', num(1), dev('person')), await status('198.51.100.1', num(1), dev('person')), await status('198.51.100.1', num(2), dev('person'))], [200, 200, 200])

  // Too quick to be a person: the page was loaded under two seconds ago.
  assert.equal(await status('198.51.100.2', num(10), dev('quick', 300)), 429)
  assert.equal(await status('198.51.100.2', num(10), dev('quick', 2500)), 200)

  // The loop: one browser, number after number. The fifth different number is refused, and so is every one after.
  const loop: number[] = []
  for (let i = 0; i < 7; i++) loop.push(await status(`198.51.101.${i}`, num(100 + i), dev('looper')))
  assert.deepEqual(loop, [200, 200, 200, 200, 429, 429, 429], 'changing network each time does not help')
  assert.equal(await status('198.51.101.9', num(100), dev('looper')), 200, 'a number it already asked for is not a new one')

  // The loop that throws its cookie away: a few an hour per network, then nothing.
  const bare: number[] = []
  for (let i = 0; i < 7; i++) bare.push(await status('198.51.102.1', num(200 + i), null))
  assert.deepEqual(bare, [200, 200, 200, 200, 200, 429, 429])

  // The loop that takes a fresh cookie each time, from one network: its codes are never entered, so the network is paused.
  const fresh: number[] = []
  for (let i = 0; i < 12; i++) fresh.push(await status('198.51.103.1', num(300 + i), dev(`fresh${i}`)))
  assert.equal(await status('198.51.103.1', num(312), dev('fresh12')), 200, 'a crowd arriving in the same minute is not mistaken for a script')
  await q(`UPDATE limits SET reset_at = now() - interval '1 second' WHERE key LIKE 'code:net:fresh:%'`) // two minutes later, none entered
  for (let i = 13; i < 15; i++) fresh.push(await status('198.51.103.1', num(300 + i), dev(`fresh${i}`)))
  assert.deepEqual([fresh.slice(0, 12).every((x) => x === 200), fresh[12], fresh[13]], [true, 429, 429])
  // A network shared by many real people asks for as many, and they enter their codes: it is not paused.
  for (let i = 0; i < 14; i++) {
    assert.equal(await status('198.51.104.1', num(400 + i), dev(`real${i}`)), 200, `real person ${i}`)
    if (i % 2 === 0) await codeEnteredBy('198.51.104.1', `real${i}`)
  }
  await q(`UPDATE limits SET reset_at = now() - interval '1 second' WHERE key LIKE 'code:net:fresh:%'`)
  assert.equal(await status('198.51.104.1', num(420), dev('real20')), 200, 'and still not paused once those codes are old')

  // Accounts: a browser makes one or two, not a farm.
  assert.equal(await newAccountRefused('198.51.105.1', 'farm'), false)
  for (let i = 0; i < 3; i++) await newAccountCounted('198.51.105.1', 'farm')
  assert.equal(await newAccountRefused('198.51.105.1', 'farm'), true)
  assert.equal(await newAccountRefused('198.51.105.1', 'someone-else'), false, 'another browser on the same network is unaffected')
  await q(`DELETE FROM limits WHERE key LIKE 'code:%' OR key LIKE 'acct:%'`)
})


test('a crowd behind one address keeps signing up as long as people enter their codes; a script from it still stops at the base allowance', opts, async () => {
  const { codeEntered, codeEnteredBy, codeRefused } = await import('../src/safety/limits.ts')
  const was = process.env.IMPULSE_LIMITS
  delete process.env.IMPULSE_LIMITS
  try {
    const campus = '203.0.113.7'
    let refused = 0
    // 300 different people in an hour, each on their own phone and browser, only half of them entering the code.
    for (let i = 0; i < 300; i++) {
      const device = { id: `dev-campus-${i}`, ageMs: 60_000 }
      const phone = `+91981${String(1000000 + i * 7919).slice(-7)}`
      const r = await codeRefused(campus, phone, device)
      if (r) refused++
      // Entering the code is recorded the way sign-in records it: for the number and for who asked.
      else if (i % 2) await Promise.all([codeEntered(phone), codeEnteredBy(campus, device.id)])
    }
    assert.equal(refused, 0, 'none of the 300 was turned away')
    // A script on another address: fresh numbers, a code entered never.
    const script = '198.51.100.9'
    let sent = 0
    for (let i = 0; i < 60; i++) if (!(await codeRefused(script, `+91982${String(1000000 + i * 104729).slice(-7)}`, { id: `dev-script-${i}`, ageMs: 60_000 }))) sent++
    assert.ok(sent <= 20, `the script got ${sent} codes, no more than the base allowance of 20`)
  } finally {
    if (was === undefined) delete process.env.IMPULSE_LIMITS
    else process.env.IMPULSE_LIMITS = was
  }
})
