// Signing in and signing up, through the server as the sign-in page uses it: codes, the human check, the
// limits on who may ask for codes, the session cookie, a deleted account, invites, the profile step and passkeys.
import { api, calls, codesSent, fakeDist, on, opts, person, reset, rows, sender, startServer, stopServer, stray, wipe, hasDb, jsonResponse } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign as signData } from 'node:crypto'
import { isoCBOR } from '@simplewebauthn/server/helpers'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { AuthError, CODE_TTL_MS, liveSender, saveProfile, SESSION_TTL_S, sessionUser, verifyCode } from '../src/web/auth.ts'
import { hashToken } from '../src/web/tokens.ts'
import { newDevice } from '../src/safety/device.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { inviteFor } from '../src/web/api.ts'
import { keepChallenge, takeChallenge } from '../src/web/passkeys.ts'

const LIMIT_VARS = ['IMPULSE_LIMITS', 'IMPULSE_API_PER_MINUTE', 'IMPULSE_CODES_PER_PHONE_PER_DAY', 'IMPULSE_CODES_PER_DEVICE_PER_DAY', 'IMPULSE_CODE_NUMBERS_PER_DEVICE_PER_DAY', 'IMPULSE_CODES_WITHOUT_DEVICE_PER_HOUR', 'IMPULSE_CODES_PER_BLOCK_PER_DAY', 'IMPULSE_CODES_PER_ADDRESS_PER_HOUR', 'IMPULSE_CODE_BREAKER_AFTER', 'IMPULSE_WRONG_CODES_PER_ADDRESS_PER_HOUR', 'IMPULSE_ACCOUNTS_PER_DEVICE_PER_DAY', 'IMPULSE_OPEN_SIGNUP', 'IMPULSE_CAPACITY']
const saved = Object.fromEntries(LIMIT_VARS.map((k) => [k, process.env[k]]))

before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  for (const k of LIMIT_VARS) delete process.env[k]
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  await stopServer()
  if (hasDb) await closeDb()
})

/** Limits on: the database counters count, and the per-minute API allowance is out of the way. */
function limitsOn(vars: Record<string, string> = {}) {
  delete process.env.IMPULSE_LIMITS
  process.env.IMPULSE_API_PER_MINUTE = '100000'
  Object.assign(process.env, vars)
}

/** A browser that loaded the sign-in page a minute ago. */
const device = () => newDevice(Date.now() - 60_000)!
const from = (ip: string, dev?: string | null) => ({ 'x-real-ip': ip, ...(dev ? { cookie: `imp_d=${dev}` } : {}) })
const askCode = (phone: string, o: { ip?: string; dev?: string | null; turnstile?: string } = {}) =>
  api('/api/auth/code', { body: { phone, turnstile: o.turnstile ?? 'ok' }, headers: from(o.ip ?? '198.51.100.1', o.dev === undefined ? device() : o.dev) })
const enter = (phone: string, code: string, o: { ip?: string; dev?: string | null; invite?: string } = {}) =>
  api('/api/auth/verify', { body: { phone, code, country: 'US', timeZone: 'America/Chicago', ...(o.invite ? { invite: o.invite } : {}) }, headers: from(o.ip ?? '198.51.100.1', o.dev ?? null) })
const lastCode = (phone: string) => codesSent.filter((c) => c.phone === phone).at(-1)!.code
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')
/** Lets another code be asked for at once, as if the thirty seconds had passed. */
const later = (phone: string) => q(`UPDATE sign_in_codes SET sent_at = now() - interval '1 minute' WHERE phone = $1`, [phone])
/** Signs a number in through the two routes; answers the session token. */
async function signIn(phone: string, o: { ip?: string; invite?: string } = {}) {
  assert.equal((await askCode(phone, o)).status, 200)
  const r = await enter(phone, lastCode(phone), o)
  assert.equal(r.status, 200, JSON.stringify(r.data))
  return { ...r, token: /imp_s=([^;]*)/.exec(r.headers.get('set-cookie') ?? '')![1]! }
}

// ---- Codes ----------------------------------------------------------------------------------------------

test('the sign-in page is handed a signed browser cookie, once, and only so many to one network', opts, async () => {
  limitsOn({})
  process.env.IMPULSE_DEVICES_PER_NETWORK_PER_HOUR = '2'
  try {
    const first = await api('/api/config', { headers: { 'x-real-ip': '198.51.100.40' } })
    assert.equal(first.status, 200)
    assert.equal(first.data.turnstileSiteKey, 'test-site-key')
    const cookie = first.headers.get('set-cookie')!
    assert.match(cookie, /^imp_d=[\w-]+\.\d+\.[\w-]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000$/)
    const value = /imp_d=([^;]+)/.exec(cookie)![1]!
    assert.equal((await api('/api/config', { headers: from('198.51.100.40', value) })).headers.get('set-cookie'), null, 'a browser that has one keeps it')
    assert.ok((await api('/api/config', { headers: { 'x-real-ip': '198.51.100.40' } })).headers.get('set-cookie'))
    assert.equal((await api('/api/config', { headers: { 'x-real-ip': '198.51.100.40' } })).headers.get('set-cookie'), null, 'a third new browser from one network in an hour gets none')
    assert.ok((await api('/api/config', { headers: { 'x-real-ip': '198.51.100.41' } })).headers.get('set-cookie'), 'another network is not affected')
  } finally {
    delete process.env.IMPULSE_DEVICES_PER_NETWORK_PER_HOUR
  }
})

test('a code sent to a number signs it in once: a wrong code is refused, the right one makes the account and a session', opts, async () => {
  const phone = '+12025550401'
  const asked = await askCode(phone)
  assert.deepEqual([asked.status, asked.data], [200, { via: 'sms' }], 'a North American number gets a text')
  assert.equal(codesSent.length, 1)
  const code = lastCode(phone)
  assert.match(code, /^\d{6}$/)
  const [stored] = await q<{ code_hash: string; attempts: number }>(`SELECT code_hash, attempts FROM sign_in_codes WHERE phone = $1`, [phone])
  assert.notEqual(stored!.code_hash, code, 'only a hash of the code is kept')
  assert.equal(stored!.code_hash, hashToken(`${phone}:${code}`))

  const bad = await enter(phone, wrong(code))
  assert.deepEqual([bad.status, bad.data.error], [400, "That code isn't right."])
  assert.equal(bad.headers.get('set-cookie'), null)
  assert.equal((await q<{ attempts: number }>(`SELECT attempts FROM sign_in_codes WHERE phone = $1`, [phone]))[0]!.attempts, 1)

  const ok = await enter(phone, ` ${code} `)
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.data, { isNew: true, needsProfile: true, status: 'active' })
  const cookie = ok.headers.get('set-cookie')!
  const token = /^imp_s=([\w-]+); Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=(\d+)$/.exec(cookie)
  assert.ok(token, cookie)
  assert.equal(Number(token[2]), SESSION_TTL_S)
  const u = (await users.byPhone(phone))!
  assert.deepEqual([u.country, u.timeZone, u.status], ['US', 'America/Chicago', 'active'])
  assert.match(u.agentEmail!, new RegExp(`^[a-z2-9]{6}@${config.resend.mailDomain.replace(/\./g, '\\.')}$`), 'a mailbox of its own')
  const [s] = await q<{ id: string; user_id: string }>(`SELECT id, user_id FROM sessions WHERE user_id = $1`, [u.id])
  assert.equal(s!.id, hashToken(token[1]!), 'the session is stored as a hash, never the token')
  assert.equal((await api('/api/me', { cookie: `imp_s=${token[1]}` })).data.user.id, u.id)

  const reused = await enter(phone, code)
  assert.deepEqual([reused.status, reused.data.error], [400, 'That code has expired. Ask for a new one.'], 'a code works once')
  assert.equal((await signIn(phone)).data.isNew, false, 'the next sign-in finds the same account')
  assert.equal(await rows('users', phone, 'phone'), 1)
})

test('a code lasts ten minutes, five wrong tries end it, and a new one cannot be asked for within thirty seconds', opts, async () => {
  const phone = '+12025550402'
  await askCode(phone)
  const again = await askCode(phone)
  assert.deepEqual([again.status, again.data.error], [429, 'Please wait a few seconds before asking for another code.'])
  assert.equal(codesSent.length, 1, 'and nothing more is sent')
  // Ten minutes later.
  await q(`UPDATE sign_in_codes SET expires_at = now() - interval '1 second' WHERE phone = $1`, [phone])
  assert.equal((await enter(phone, lastCode(phone))).data.error, 'That code has expired. Ask for a new one.')
  assert.equal(CODE_TTL_MS, 10 * 60_000)

  await later(phone)
  const old = lastCode(phone)
  await askCode(phone)
  const code = lastCode(phone)
  if (old !== code) assert.equal((await enter(phone, old)).status, 400, 'a new code replaces the old one')
  await q(`UPDATE sign_in_codes SET attempts = 0 WHERE phone = $1`, [phone])
  for (let i = 0; i < 5; i++) assert.equal((await enter(phone, wrong(code))).status, 400, `wrong try ${i + 1}`)
  const locked = await enter(phone, code)
  assert.deepEqual([locked.status, locked.data.error], [429, 'Too many tries. Ask for a new code.'], 'even the right code, after five wrong ones')
  assert.equal(await users.byPhone(phone), undefined)
  assert.equal((await enter('+12025550403', '123456')).data.error, 'That code has expired. Ask for a new one.', 'a number never sent a code')
})

test('guesses at one code sent all at once are each counted before any is compared: five are tried, never more', opts, async () => {
  const phone = '+12025550404'
  await askCode(phone)
  const code = lastCode(phone)
  // Forty at once, none of them right. Reading the count and raising it in two steps let every one of them be
  // compared, which made a six-digit code guessable by anyone who sent enough guesses together.
  const guesses = Array.from({ length: 40 }, (_, i) => String((Number(code) + 1 + i) % 1_000_000).padStart(6, '0'))
  const said = await Promise.all(guesses.map((g) => verifyCode(phone, g).then(() => 'signed in', (e: Error) => e.message)))
  assert.equal(said.filter((m) => m === "That code isn't right.").length, 5, 'five were compared')
  assert.equal(said.filter((m) => m === 'Too many tries. Ask for a new code.').length, 35, 'the rest were turned away uncompared')
  assert.equal((await q<{ attempts: number }>(`SELECT attempts FROM sign_in_codes WHERE phone = $1`, [phone]))[0]!.attempts, 5, 'and the count stops at five')
  await assert.rejects(verifyCode(phone, code), /Too many tries/, 'the right code no longer works')
  assert.equal(await users.byPhone(phone), undefined)
})

test('the same right code sent twice at once signs in once and makes one account', opts, async () => {
  const phone = '+12025550405'
  await askCode(phone)
  const code = lastCode(phone)
  const said = await Promise.all([0, 1].map(() => verifyCode(phone, code).then(() => 'signed in', (e: Error) => e.message)))
  assert.deepEqual(said.sort(), ['That code has expired. Ask for a new one.', 'signed in'])
  assert.equal(await rows('users', phone, 'phone'), 1)
  assert.equal((await q(`SELECT 1 FROM sessions WHERE user_id = $1`, [(await users.byPhone(phone))!.id])).length, 1)
})

test('a number is read with its country code or refused', opts, async () => {
  for (const bad of ['2025550404', '+1 (202)', 'call me']) {
    const r = await askCode(bad)
    assert.deepEqual([r.status, r.data.error], [400, 'Enter your number with its country code.'], bad)
  }
  assert.equal((await askCode('+1 (202) 555-0404')).status, 200)
  assert.equal(codesSent.at(-1)!.phone, '+12025550404', 'spaces, brackets and dashes are dropped')
})

test('outside North America the code goes by WhatsApp, else SMS; with neither, nothing is claimed sent', opts, async () => {
  const template = config.whatsapp.signinTemplate
  const dev = config.devCodes
  config.whatsapp.signinTemplate = 'impulse_signin'
  try {
    assert.equal(await liveSender('+919800000401', '111111'), 'whatsapp')
    assert.equal(await liveSender('+12025550405', '222222'), 'sms')
    sender.failWhatsApp = true
    assert.equal(await liveSender('+919800000401', '333333'), 'sms', 'WhatsApp failing falls back to a text')
    sender.failWhatsApp = false
    sender.failSms = true
    assert.equal(await liveSender('+12025550405', '444444'), 'whatsapp', 'and the other way round')
    sender.failWhatsApp = true
    await assert.rejects(liveSender('+12025550405', '555555'), (e: AuthError) => e.status === 502 && /couldn't send a code/.test(e.message))
    config.devCodes = true
    assert.equal(await liveSender('+12025550405', '666666'), 'dev', 'in development the code is in the log instead')
    config.devCodes = false
    config.whatsapp.signinTemplate = undefined
    sender.failSms = false
    assert.equal(await liveSender('+919800000401', '777777'), 'sms', 'no sign-in template: WhatsApp is not tried')
    setChannels({ get: () => undefined } as never)
    await assert.rejects(liveSender('+919800000401', '888888'), /couldn't send a code/)
    assert.deepEqual(codesSent.map((c) => [c.code, c.via]), [['111111', 'whatsapp'], ['222222', 'sms'], ['333333', 'sms'], ['444444', 'whatsapp'], ['777777', 'sms']])
  } finally {
    config.whatsapp.signinTemplate = template
    config.devCodes = dev
  }
})

test('without the human check no code is sent', opts, async () => {
  const refused = await askCode('+12025550406', { turnstile: 'robot' })
  assert.deepEqual([refused.status, refused.data.error], [403, 'Please complete the check and try again.'])
  const none = await api('/api/auth/code', { body: { phone: '+12025550406' }, headers: from('198.51.100.1', device()) })
  assert.equal(none.status, 403)
  assert.equal(codesSent.length, 0)
  const sent = await askCode('+12025550406')
  assert.equal(sent.status, 200)
  const check = new URLSearchParams(calls.at(-1)!.body)
  assert.deepEqual([check.get('secret'), check.get('response'), check.get('remoteip')], ['test-turnstile-secret', 'ok', '198.51.100.1'])
})

// ---- Who may ask for codes: each ceiling, as the sign-in route applies it --------------------------------

test('the route refuses past each ceiling on asking for codes, and sends nothing when it does', opts, async () => {
  limitsOn({ IMPULSE_CODES_WITHOUT_DEVICE_PER_HOUR: '2', IMPULSE_CODES_PER_DEVICE_PER_DAY: '2', IMPULSE_CODES_PER_PHONE_PER_DAY: '2', IMPULSE_CODES_PER_BLOCK_PER_DAY: '2', IMPULSE_CODES_PER_ADDRESS_PER_HOUR: '2' })
  const tooMany = 'Too many codes requested. Please try again later.'
  const refused = async (r: Awaited<ReturnType<typeof askCode>>, status = 429, error = tooMany) => {
    const before = codesSent.length
    assert.deepEqual([r.status, r.data.error], [status, error])
    assert.equal(codesSent.length, before, 'no code went out')
  }
  // No browser cookie: a couple an hour from one network.
  assert.equal((await askCode('+919800100001', { ip: '203.0.113.1', dev: null })).status, 200)
  assert.equal((await askCode('+919800200001', { ip: '203.0.113.1', dev: null })).status, 200)
  await refused(await askCode('+919800300001', { ip: '203.0.113.1', dev: null }))
  // A cookie handed out under two seconds ago: nobody is that quick.
  await refused(await askCode('+919800400001', { ip: '203.0.113.2', dev: newDevice(Date.now() - 300)! }), 429, 'Please try again in a moment.')
  // One browser: two codes a day here.
  const one = device()
  assert.equal((await askCode('+919800500001', { ip: '203.0.113.3', dev: one })).status, 200)
  assert.equal((await askCode('+919800600001', { ip: '203.0.113.4', dev: one })).status, 200)
  await refused(await askCode('+919800700001', { ip: '203.0.113.5', dev: one }), 429)
  // One number, from fresh browsers on fresh networks: two a day here.
  const phone = '+919800800001'
  assert.equal((await askCode(phone, { ip: '203.0.113.6' })).status, 200)
  await later(phone)
  assert.equal((await askCode(phone, { ip: '203.0.113.7' })).status, 200)
  await later(phone)
  await refused(await askCode(phone, { ip: '203.0.113.8' }))
  // A block of a thousand consecutive numbers.
  assert.equal((await askCode('+447400123001', { ip: '203.0.113.9' })).status, 200)
  assert.equal((await askCode('+447400123002', { ip: '203.0.113.10' })).status, 200)
  await refused(await askCode('+447400123003', { ip: '203.0.113.11' }))
  assert.equal((await askCode('+447400124003', { ip: '203.0.113.12' })).status, 200, 'the next block is not affected')
  // One network, with a new browser each time.
  assert.equal((await askCode('+919801000001', { ip: '203.0.113.13' })).status, 200)
  assert.equal((await askCode('+919802000001', { ip: '203.0.113.13' })).status, 200)
  await refused(await askCode('+919803000001', { ip: '203.0.113.13' }))
  // A number that cannot be a person's phone.
  await refused(await askCode('+19005551234', { ip: '203.0.113.14' }), 400, 'Please use your own mobile number.')
})

test('codes to a country that never enters them pause there, at the route', opts, async () => {
  limitsOn({ IMPULSE_CODE_BREAKER_AFTER: '3' })
  for (let i = 0; i < 3; i++) assert.equal((await askCode(`+2126${String(10000000 + i * 104729).slice(-8)}`, { ip: `203.0.114.${i}` })).status, 200)
  await q(`UPDATE limits SET reset_at = now() - interval '1 second' WHERE key LIKE 'code:fresh:%'`)
  const paused = await askCode('+212698765432', { ip: '203.0.114.9' })
  assert.deepEqual([paused.status, paused.data.error], [503, "We can't send codes right now. Please try again in a little while."])
  assert.equal((await askCode('+919804000001', { ip: '203.0.114.10' })).status, 200, 'other countries go on')
})

test('entering a code is counted for the browser and the network that asked, which earns that network more', opts, async () => {
  limitsOn({})
  const dev = device()
  const id = dev.split('.')[0]!
  const phone = '+12025550410'
  assert.equal((await askCode(phone, { ip: '198.51.100.70', dev })).status, 200)
  assert.equal((await enter(phone, lastCode(phone), { ip: '198.51.100.70', dev })).status, 200)
  const count = async (key: string) => (await q<{ count: number }>(`SELECT count FROM limits WHERE key = $1`, [key]))[0]?.count ?? 0
  assert.equal(await count(`code:dev:entered:${id}`), 1)
  assert.equal(await count('code:net:entered:198.51.100.70'), 1)
  assert.equal(await count('code:entered:1'), 1, 'and for its country')
  assert.equal(await count(`acct:dev:${id}`), 1, 'a new account is counted for the browser that made it')
})

test('one browser makes only so many accounts a day; a person who has one still signs in from it', opts, async () => {
  limitsOn({ IMPULSE_ACCOUNTS_PER_DEVICE_PER_DAY: '1' })
  const dev = device()
  const go = async (phone: string, ip: string) => {
    assert.equal((await askCode(phone, { ip, dev })).status, 200)
    return enter(phone, lastCode(phone), { ip, dev })
  }
  assert.equal((await go('+12025550411', '198.51.100.71')).status, 200)
  const farm = await go('+12025550412', '198.51.100.72')
  assert.deepEqual([farm.status, farm.data.error], [429, 'Too many new accounts from this device today. Please try again tomorrow.'])
  assert.equal(await users.byPhone('+12025550412'), undefined)
  await later('+12025550411')
  assert.equal((await go('+12025550411', '198.51.100.73')).status, 200, 'the account it already made signs in')
})

test('guessing codes from one network is cut off', opts, async () => {
  limitsOn({ IMPULSE_WRONG_CODES_PER_ADDRESS_PER_HOUR: '3' })
  for (let i = 0; i < 3; i++) assert.equal((await enter(`+1202555042${i}`, '000000', { ip: '198.51.100.80' })).status, 400)
  const cut = await enter('+12025550429', '000000', { ip: '198.51.100.80' })
  assert.deepEqual([cut.status, cut.data.error], [429, 'Too many tries. Please try again later.'])
  assert.equal((await enter('+12025550429', '000000', { ip: '198.51.100.81' })).status, 400, 'another network is not')
})

test('only wrong codes count against the ceiling on wrong codes from one network', opts, async () => {
  limitsOn({ IMPULSE_WRONG_CODES_PER_ADDRESS_PER_HOUR: '3' })
  for (let i = 0; i < 4; i++) {
    const phone = `+1202555043${i}`
    assert.equal((await askCode(phone, { ip: `198.51.101.${i}` })).status, 200)
    const r = await enter(phone, lastCode(phone), { ip: '198.51.100.90' })
    assert.equal(r.status, 200, `person ${i + 1} behind one address enters the right code`)
  }
  for (let i = 0; i < 3; i++) assert.equal((await enter(`+1202555043${i}`, '000000', { ip: '198.51.100.90' })).status, 400)
  assert.equal((await enter('+12025550439', '000000', { ip: '198.51.100.90' })).status, 429, 'wrong ones still count')
})

// ---- The session ----------------------------------------------------------------------------------------

test('signing out ends that sign-in only, and clears its cookie', opts, async () => {
  const phone = '+12025550440'
  const one = await signIn(phone)
  await later(phone)
  const two = await signIn(phone)
  assert.notEqual(one.token, two.token)
  const out = await api('/api/auth/signout', { cookie: `imp_s=${one.token}`, body: {} })
  assert.equal(out.status, 200)
  assert.equal(out.headers.get('set-cookie'), 'imp_s=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0')
  assert.equal(await sessionUser(one.token), undefined)
  assert.equal((await api('/api/me', { cookie: `imp_s=${one.token}` })).status, 401)
  assert.equal((await api('/api/me', { cookie: `imp_s=${two.token}` })).status, 200, 'the other device stays signed in')
  assert.equal((await api('/api/auth/signout', { body: {} })).status, 200, 'signing out with no sign-in is harmless')
  assert.equal(await sessionUser(undefined), undefined)
  assert.equal((await api('/api/me', { cookie: 'imp_s=made-up' })).status, 401)
})

// ---- A deleted account ----------------------------------------------------------------------------------

test('a deleted account is signed out everywhere, and its number signs up afresh with nothing of the old one', opts, async () => {
  const phone = '+12025550450'
  const first = await signIn(phone)
  const old = (await users.byPhone(phone))!
  await saveProfile(old, { name: 'Old Name', email: 'old@example.com', birthDate: '1990-01-01', gender: '' })
  const no = await api('/api/me/delete', { cookie: `imp_s=${first.token}`, body: { confirm: 'delete' } })
  assert.deepEqual([no.status, no.data.error], [400, 'Type DELETE to confirm.'])
  assert.equal((await users.byId(old.id))!.status, 'active')
  const gone = await api('/api/me/delete', { cookie: `imp_s=${first.token}`, body: { confirm: 'DELETE' } })
  assert.equal(gone.status, 200)
  assert.equal(gone.headers.get('set-cookie'), 'imp_s=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0')
  assert.equal((await api('/api/me', { cookie: `imp_s=${first.token}` })).status, 401)
  await later(phone)
  const again = await signIn(phone)
  assert.equal(again.data.isNew, true)
  assert.equal(again.data.needsProfile, true)
  const fresh = (await users.byPhone(phone))!
  assert.notEqual(fresh.id, old.id)
  assert.equal(fresh.email, null)
  assert.equal((await api('/api/me/delete', { body: { confirm: 'DELETE' } })).status, 401)
})

test('an account marked deleted under its own number is refused at sign-in, and gets no session', opts, async () => {
  const phone = '+12025550451'
  const u = await users.create(phone, { status: 'deleted', agentEmail: 'gone451@mail.impulse.you' })
  await askCode(phone)
  const r = await enter(phone, lastCode(phone))
  assert.deepEqual([r.status, r.data.error], [403, 'This account was deleted.'])
  assert.equal(r.headers.get('set-cookie'), null)
  assert.equal(await rows('sessions', u.id), 0)
})

// ---- Invites ----------------------------------------------------------------------------------------------

test('an invite link says whose it is and whether it has room, before sign-in', opts, async () => {
  const { u, cookie } = await person({ name: 'Asha Rao' })
  const mine = await api('/api/invites', { cookie })
  assert.equal(mine.status, 200)
  const code = mine.data.link.split('/').pop()
  assert.equal(mine.data.link, `${config.publicUrl.replace(/\/$/, '')}/invite/${code}`)
  assert.deepEqual((await api('/api/invites', { cookie })).data, mine.data, 'one link per person, made on first ask')
  assert.equal((await api('/api/invites')).status, 401)
  assert.deepEqual((await api(`/api/invites/${code}`)).data, { state: 'open', from: 'Asha', signup: true })
  assert.deepEqual([(await api('/api/invites/nope')).status, (await api('/api/invites/nope')).data.error], [404, 'This invite link is not valid.'])
  await q(`INSERT INTO invites (code, kind, capacity, used) VALUES ('camp-full', 'campaign', 2, 2), ('camp-room', 'campaign', 2, 1)`)
  assert.deepEqual((await api('/api/invites/camp-full')).data, { state: 'referral_limit', from: null, signup: true })
  assert.equal((await api('/api/invites/camp-room')).data.state, 'open')
  process.env.IMPULSE_CAPACITY = '1'
  assert.deepEqual((await api(`/api/invites/${code}`)).data, { state: 'at_capacity', from: 'Asha', signup: false })
  delete process.env.IMPULSE_CAPACITY
  process.env.IMPULSE_OPEN_SIGNUP = '0'
  assert.equal((await api(`/api/invites/${code}`)).data.signup, false, 'with the waitlist on, the invite is what gets them in')
  delete process.env.IMPULSE_OPEN_SIGNUP
  delete process.env.IMPULSE_NEW_ACCOUNTS
  assert.deepEqual((await api(`/api/invites/${code}`)).data, { state: 'closed', from: 'Asha', signup: false }, 'with sign-up closed, not even an invite makes an account')
  process.env.IMPULSE_NEW_ACCOUNTS = '1'
  void u
})

test('signing up with an invite records who shared it; a used-up campaign link neither counts nor lets anyone past the waitlist', opts, async () => {
  const owner = await person({ name: 'Asha Rao' })
  const code = (await inviteFor(owner.u.id)).link.split('/').pop()!
  await signIn('+12025550460', { invite: code })
  const friend = (await users.byPhone('+12025550460'))!
  assert.deepEqual([friend.invitedBy, friend.status], [owner.u.id, 'active'])
  await q(`INSERT INTO invites (code, kind, capacity, used) VALUES ('camp-full', 'campaign', 1, 1), ('camp-room', 'campaign', 1, 0)`)
  await signIn('+12025550461', { invite: 'camp-full' })
  assert.equal((await users.byPhone('+12025550461'))!.invitedBy, null)
  assert.equal((await q<{ used: number }>(`SELECT used FROM invites WHERE code = 'camp-full'`))[0]!.used, 1, 'not counted past its cap')
  process.env.IMPULSE_OPEN_SIGNUP = '0'
  await signIn('+12025550462', { invite: 'camp-full' })
  assert.equal((await users.byPhone('+12025550462'))!.status, 'waitlist')
  const r = await signIn('+12025550463', { invite: 'camp-room' })
  assert.equal(r.data.status, 'active', 'a campaign link with room gets them in')
  assert.equal((await q<{ used: number }>(`SELECT used FROM invites WHERE code = 'camp-room'`))[0]!.used, 1)
  // Someone waiting who comes back with an invite gets in.
  await later('+12025550462')
  const back = await signIn('+12025550462', { invite: code })
  assert.deepEqual([back.data.isNew, back.data.status], [false, 'active'])
})

// ---- The profile step ---------------------------------------------------------------------------------

test('the profile step takes a name, an email and a birth date, and only adults', opts, async () => {
  const { u, cookie } = await person({ name: null, email: null })
  const save = (body: Record<string, string>) => api('/api/me/profile', { cookie, body: { name: 'Mira Shah', email: 'Mira@Example.com', birthDate: '1990-05-01', gender: 'female', ...body } })
  assert.equal((await api('/api/me/profile', { body: {} })).status, 401)
  assert.deepEqual([(await save({ name: '  ' })).status, (await save({ name: '  ' })).data.error], [400, 'Please enter your name.'])
  assert.equal((await save({ email: 'not an email' })).data.error, 'Please enter a valid email.')
  assert.equal((await save({ birthDate: 'someday' })).data.error, 'Please enter your birth date.')
  const young = new Date()
  young.setFullYear(young.getFullYear() - 17)
  const minor = await save({ birthDate: young.toISOString().slice(0, 10) })
  assert.deepEqual([minor.status, minor.data.error], [403, 'Impulse is for people 18 and over.'])
  assert.equal((await users.byId(u.id))!.name, null, 'nothing saved from a refused form')
  const adult = new Date()
  adult.setFullYear(adult.getFullYear() - 18)
  adult.setDate(adult.getDate() - 1)
  assert.equal((await save({ name: '  Mira Shah ', birthDate: adult.toISOString().slice(0, 10) })).status, 200, 'eighteen counts')
  const saved = (await users.byId(u.id))!
  assert.deepEqual([saved.name, saved.email, saved.gender, saved.birthDate], ['Mira Shah', 'mira@example.com', 'female', adult.toISOString().slice(0, 10)])
  assert.equal((await identities.find('email', 'mira@example.com'))!.userId, u.id, 'their email reaches their Impulse')
  assert.equal((await save({ gender: '' })).status, 200)
  assert.equal((await users.byId(u.id))!.gender, null)
})

test('an email another account already uses is not handed over by typing it into a profile', opts, async () => {
  const a = await person({ email: 'asha@example.com' })
  await identities.upsert(a.u.id, 'email', 'asha@example.com')
  const b = await person({ name: null, email: null })
  const r = await api('/api/me/profile', { cookie: b.cookie, body: { name: 'B', email: 'asha@example.com', birthDate: '1990-01-01', gender: '' } })
  assert.deepEqual([r.status, r.data.error], [409, 'That email is already linked to another Impulse account.'])
  assert.equal((await identities.find('email', 'asha@example.com'))!.userId, a.u.id)
  const saved = (await users.byId(b.u.id))!
  assert.deepEqual([saved.name, saved.email, saved.birthDate], ['B', null, '1990-01-01'], 'the rest of the form is kept, the email is not')
  assert.equal((await api('/api/me/profile', { cookie: a.cookie, body: { name: 'Asha', email: 'Asha@example.com', birthDate: '1990-01-01', gender: '' } })).status, 200, 'its owner can save it again')
})

// ---- Passkeys -------------------------------------------------------------------------------------------

const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest()
const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url')

/**
 * A passkey made in software: a real P-256 key, answering the server's challenges the way a phone's
 * authenticator does ("none" attestation), so registration and sign-in are checked for real.
 */
class SoftKey {
  keys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  id = randomBytes(16)
  count = 0
  rpId = new URL(config.publicUrl).hostname
  origin = config.publicUrl.replace(/\/$/, '')
  private authData(attested: boolean) {
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(this.count)
    const parts: Buffer[] = [sha256(this.rpId), Buffer.from([0x01 | 0x04 | (attested ? 0x40 : 0)]), counter]
    if (attested) {
      const jwk = this.keys.publicKey.export({ format: 'jwk' })
      const cose = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(jwk.x!, 'base64url'))], [-3, new Uint8Array(Buffer.from(jwk.y!, 'base64url'))]]))
      const len = Buffer.alloc(2)
      len.writeUInt16BE(this.id.length)
      parts.push(Buffer.alloc(16), len, this.id, Buffer.from(cose))
    }
    return Buffer.concat(parts)
  }
  register(challenge: string) {
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin: this.origin, crossOrigin: false }))
    const attestation = isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(this.authData(true))]]) as never)
    return { id: b64u(this.id), rawId: b64u(this.id), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64u(clientData), attestationObject: b64u(attestation), transports: ['internal'] } }
  }
  answer(challenge: string) {
    this.count++
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: this.origin, crossOrigin: false }))
    const data = this.authData(false)
    const signature = signData('sha256', Buffer.concat([data, sha256(clientData)]), this.keys.privateKey)
    return { id: b64u(this.id), rawId: b64u(this.id), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(data), signature: b64u(signature) } }
  }
}

/** Makes this sign-in old enough to add a passkey (three days by default). */
const aged = (token: string) => q(`UPDATE sessions SET created_at = now() - interval '4 days' WHERE id = $1`, [hashToken(token)])

/** Registers a passkey for someone signed in: options, then the authenticator's answer. */
async function addPasskey(cookie: string, key = new SoftKey()) {
  const options = await api('/api/passkeys/options', { cookie, body: {} })
  assert.equal(options.status, 200, JSON.stringify(options.data))
  const saved = await api('/api/passkeys/verify', { cookie, body: key.register(options.data.challenge) })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  return key
}
/** Signs in with a passkey: a challenge, then the authenticator's answer. */
async function passkeySignIn(key: SoftKey) {
  const start = await api('/api/auth/passkey/options', { body: {} })
  assert.equal(start.status, 200)
  assert.equal(start.data.options.rpId, key.rpId)
  return { key: start.data.key as string, challenge: start.data.options.challenge as string, r: await api('/api/auth/passkey/verify', { body: { key: start.data.key, response: key.answer(start.data.options.challenge) } }) }
}

test('a passkey can be added once a device has been signed in for three days, and only to the account signed in', opts, async () => {
  const { u, token, cookie } = await person({ name: 'Mira Shah' })
  for (const [path, method] of [['/api/passkeys', 'GET'], ['/api/passkeys/options', 'POST'], ['/api/passkeys/verify', 'POST'], ['/api/passkeys/x/delete', 'POST']] as const) assert.equal((await api(path, { method, ...(method === 'POST' ? { body: {} } : {}) })).status, 401, path)
  const early = await api('/api/passkeys', { cookie })
  assert.deepEqual([early.data.passkeys, early.data.canAdd], [[], false])
  assert.ok(Math.abs(new Date(early.data.availableAt).getTime() - (Date.now() + 3 * 86400_000)) < 60_000, 'available three days after signing in')
  const refused = await api('/api/passkeys/options', { cookie, body: {} })
  assert.deepEqual([refused.status, refused.data.error], [403, 'Secure sign-in can be set up once this device has been signed in for 3 days.'])

  await aged(token)
  assert.equal((await api('/api/passkeys', { cookie })).data.canAdd, true)
  const options = await api('/api/passkeys/options', { cookie, body: {} })
  assert.equal(options.data.rp.id, new URL(config.publicUrl).hostname)
  assert.deepEqual([options.data.user.name, options.data.user.displayName, options.data.excludeCredentials], [u.phone, 'Mira Shah', []])
  assert.equal(options.data.authenticatorSelection.residentKey, 'required')
  const key = new SoftKey()
  // An answer to some other challenge is not saved.
  const forged = await api('/api/passkeys/verify', { cookie, body: key.register(b64u(randomBytes(32))) })
  assert.equal(forged.status, 400)
  assert.match(forged.data.error, /^Passkey not saved\./)
  assert.equal((await api('/api/passkeys/verify', { cookie, body: key.register(options.data.challenge) })).data.error, 'That took too long. Try again.', 'a challenge is answered once, right or wrong')
  await addPasskey(cookie, key)
  const [pk] = await q<{ id: string; user_id: string; counter: number }>(`SELECT id, user_id, counter FROM passkeys`)
  assert.deepEqual([pk!.id, pk!.user_id, pk!.counter], [b64u(key.id), u.id, 0])
  assert.deepEqual((await api('/api/passkeys', { cookie })).data.passkeys.map((p: { id: string }) => p.id), [b64u(key.id)])
  const next = await api('/api/passkeys/options', { cookie, body: {} })
  assert.deepEqual(next.data.excludeCredentials.map((c: { id: string }) => c.id), [b64u(key.id)], 'the same authenticator is not offered twice')
})

test('signing in with a passkey works once per challenge, never with a copied answer, and sets the same cookie as a code', opts, async () => {
  const { u, token, cookie } = await person()
  await aged(token)
  const key = await addPasskey(cookie)
  const { r, key: challengeKey, challenge } = await passkeySignIn(key)
  assert.equal(r.status, 200, JSON.stringify(r.data))
  assert.deepEqual(r.data, { ok: true, needsProfile: false })
  const set = /^imp_s=([\w-]+); Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=(\d+)$/.exec(r.headers.get('set-cookie') ?? '')
  assert.ok(set)
  assert.equal(Number(set[2]), SESSION_TTL_S)
  assert.equal((await api('/api/me', { cookie: `imp_s=${set[1]}` })).data.user.id, u.id)
  assert.equal((await q<{ counter: number }>(`SELECT counter FROM passkeys`))[0]!.counter, 1)
  // The same answer again: its challenge is used up.
  const replay = await api('/api/auth/passkey/verify', { body: { key: challengeKey, response: key.answer(challenge) } })
  assert.deepEqual([replay.status, replay.data.error], [400, 'That took too long. Try again.'])
  // An old answer to a new challenge does not verify.
  const fresh = await api('/api/auth/passkey/options', { body: {} })
  const stale = await api('/api/auth/passkey/verify', { body: { key: fresh.data.key, response: key.answer(challenge) } })
  assert.deepEqual([stale.status, stale.data.error], [401, 'That passkey did not work. Sign in with a code instead.'])
  // A passkey Impulse never saw.
  const stranger = new SoftKey()
  const unknown = await passkeySignIn(stranger)
  assert.deepEqual([unknown.r.status, unknown.r.data.error], [401, 'This passkey is not set up for Impulse. Sign in with a code instead.'])
  assert.equal((await passkeySignIn(key)).r.status, 200, 'the real one still works')
  assert.equal((await q<{ counter: number }>(`SELECT counter FROM passkeys`))[0]!.counter, key.count, 'the stored counter follows the authenticator')
  // Someone with no name or email yet is sent to the profile step.
  await q(`UPDATE users SET email = NULL WHERE id = $1`, [u.id])
  assert.equal((await passkeySignIn(key)).r.data.needsProfile, true)
})

test('a challenge waits five minutes and is taken once', opts, async () => {
  await keepChallenge('t:1', 'abc', 'someone')
  assert.deepEqual(await takeChallenge('t:1'), { challenge: 'abc', userId: 'someone' })
  assert.equal(await takeChallenge('t:1'), undefined)
  await keepChallenge('t:2', 'def')
  await q(`UPDATE passkey_challenges SET expires_at = now() - interval '1 second' WHERE key = 't:2'`)
  assert.equal(await takeChallenge('t:2'), undefined, 'too late')
  assert.equal((await q(`SELECT 1 FROM passkey_challenges WHERE key = 't:2'`)).length, 0, 'and gone')
  await keepChallenge('t:3', 'old')
  await q(`UPDATE passkey_challenges SET expires_at = now() - interval '2 minutes' WHERE key = 't:3'`)
  await keepChallenge('t:4', 'new')
  assert.deepEqual((await q<{ key: string }>(`SELECT key FROM passkey_challenges ORDER BY key`)).map((r) => r.key), ['t:4'], 'unanswered ones are cleared as new ones are made')
})

test('a passkey of a deleted account does not sign in, and one person cannot remove another’s passkey', opts, async () => {
  const a = await person()
  const b = await person()
  await aged(a.token)
  const key = await addPasskey(a.cookie)
  assert.equal((await api(`/api/passkeys/${encodeURIComponent(b64u(key.id))}/delete`, { cookie: b.cookie, body: {} })).status, 200)
  assert.equal(await rows('passkeys', a.u.id), 1, 'still there')
  assert.equal((await passkeySignIn(key)).r.status, 200)
  // An account marked deleted is refused by name.
  await q(`UPDATE users SET status = 'deleted' WHERE id = $1`, [a.u.id])
  const marked = (await passkeySignIn(key)).r
  assert.deepEqual([marked.status, marked.data.error], [403, 'This account was deleted.'])
  assert.equal(marked.headers.get('set-cookie'), null)
  // An account really deleted signs in with nothing.
  await q(`UPDATE users SET status = 'active' WHERE id = $1`, [a.u.id])
  await api('/api/me/delete', { cookie: a.cookie, body: { confirm: 'DELETE' } })
  const gone = (await passkeySignIn(key)).r
  assert.ok(gone.status >= 400, String(gone.status))
  assert.equal(gone.headers.get('set-cookie'), null)
  // The owner removes theirs.
  const c = await person()
  await aged(c.token)
  const mine = await addPasskey(c.cookie)
  assert.equal((await api(`/api/passkeys/${encodeURIComponent(b64u(mine.id))}/delete`, { cookie: c.cookie, body: {} })).status, 200)
  assert.equal(await rows('passkeys', c.u.id), 0)
  assert.equal((await passkeySignIn(mine)).r.status, 401)
})
