// A code sent to someone already signed in, to confirm a step (downloading their export). It goes the way a
// sign-in code goes (WhatsApp from the sign-in line first, SMS after), but it is kept apart: it never signs anyone
// in or makes an account, a sign-in code is no confirm code and a confirm code no sign-in code, and each has its
// own limits.
import { api, codesSent, fakeDist, hasDb, opts, person, reset, sender, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { config } from '../src/config.ts'
import { newDevice } from '../src/safety/device.ts'
import { codeUndelivered, sendConfirm, verifyConfirm, type AuthError } from '../src/web/auth.ts'
import { users } from '../src/db/repo.ts'

const saved = { template: config.whatsapp.signinTemplate, limits: process.env.IMPULSE_LIMITS }
before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  config.whatsapp.signinTemplate = 'impulse_signin'
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  config.whatsapp.signinTemplate = saved.template
  saved.limits === undefined ? delete process.env.IMPULSE_LIMITS : (process.env.IMPULSE_LIMITS = saved.limits)
  await stopServer()
  if (hasDb) await closeDb()
})

const indian = () => person({ phone: `+9198000${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}`, timeZone: 'Asia/Kolkata' })
const later = (userId: string) => q(`UPDATE confirm_codes SET sent_at = now() - interval '1 minute' WHERE user_id = $1`, [userId])
const refused = (status: number, words: RegExp) => (e: AuthError) => e.status === status && words.test(e.message)

test('a confirm code goes by WhatsApp first, a second by text, and only the newest one works, once', opts, async () => {
  const sam = await indian()
  assert.deepEqual(await sendConfirm(sam.u, 'export'), { via: 'whatsapp' })
  assert.equal(codesSent.at(-1)!.phone, sam.u.phone)
  await assert.rejects(sendConfirm(sam.u, 'export'), refused(429, /wait a few seconds/), 'not again at once')
  await later(sam.u.id)
  assert.deepEqual(await sendConfirm(sam.u, 'export'), { via: 'sms' }, 'asking again while one is good means the first did not arrive')
  const [first, second] = codesSent.slice(-2).map((c) => c.code)
  await assert.rejects(verifyConfirm(sam.u, 'export', first!), refused(400, /isn't right/))
  assert.equal(await verifyConfirm(sam.u, 'export', ` ${second!} `), true)
  await assert.rejects(verifyConfirm(sam.u, 'export', second!), refused(400, /expired/), 'used once, then gone')
  // It made no session and no account.
  assert.equal((await q(`SELECT 1 FROM sessions WHERE user_id = $1`, [sam.u.id])).length, 1, 'only the sign-in the test began with')
  assert.equal((await q(`SELECT 1 FROM events WHERE user_id = $1 AND kind = 'sign_in'`, [sam.u.id])).length, 0)
})

test('an expired code is refused, and so is the sixth try at one code even when right', opts, async () => {
  const sam = await indian()
  await sendConfirm(sam.u, 'export')
  const code = codesSent.at(-1)!.code
  await q(`UPDATE confirm_codes SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [sam.u.id])
  await assert.rejects(verifyConfirm(sam.u, 'export', code), refused(400, /expired/))
  await later(sam.u.id)
  await sendConfirm(sam.u, 'export')
  const good = codesSent.at(-1)!.code
  const wrong = good === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i++) await assert.rejects(verifyConfirm(sam.u, 'export', wrong), refused(400, /isn't right/))
  await assert.rejects(verifyConfirm(sam.u, 'export', good), refused(429, /Too many tries/), 'five wrong tries and the code is spent')
  // Another purpose, or another person, has nothing to check.
  const kim = await indian()
  await assert.rejects(verifyConfirm(kim.u, 'export', good), refused(400, /expired/))
})

test('guesses at a confirm code sent all at once are each counted: five are tried, never more', opts, async () => {
  const sam = await indian()
  await sendConfirm(sam.u, 'export')
  const good = codesSent.at(-1)!.code
  const guesses = Array.from({ length: 40 }, (_, i) => String((Number(good) + 1 + i) % 1_000_000).padStart(6, '0'))
  const said = await Promise.all(guesses.map((g) => verifyConfirm(sam.u, 'export', g).then(() => 'confirmed', (e: Error) => e.message)))
  assert.equal(said.filter((m) => m === "That code isn't right.").length, 5, 'five were compared')
  assert.equal(said.filter((m) => m === 'Too many tries. Ask for a new code.').length, 35)
  await assert.rejects(verifyConfirm(sam.u, 'export', good), refused(429, /Too many tries/), 'the right code no longer works')
  // And the same right code sent twice at once confirms once.
  await later(sam.u.id)
  await sendConfirm(sam.u, 'export')
  const next = codesSent.at(-1)!.code
  const twice = await Promise.all([0, 1].map(() => verifyConfirm(sam.u, 'export', next).then(() => 'confirmed', (e: Error) => e.message)))
  assert.deepEqual(twice.sort(), ['That code has expired. Ask for a new one.', 'confirmed'])
})

test('sign-in codes and confirm codes cannot stand in for each other', opts, async () => {
  const sam = await indian()
  const device = `imp_d=${newDevice(Date.now() - 60_000)!}`
  // A sign-in code for their number, then a confirm code: each works only where it was sent for.
  assert.equal((await api('/api/auth/code', { body: { phone: sam.u.phone, turnstile: 'ok' }, headers: { 'x-real-ip': '198.51.100.7', cookie: device } })).status, 200)
  const signin = codesSent.at(-1)!.code
  await sendConfirm(sam.u, 'export')
  const confirm = codesSent.at(-1)!.code
  if (signin !== confirm) {
    await assert.rejects(verifyConfirm(sam.u, 'export', signin), refused(400, /isn't right/), 'a sign-in code confirms nothing')
    assert.equal((await api('/api/auth/verify', { body: { phone: sam.u.phone, code: confirm }, headers: { 'x-real-ip': '198.51.100.7' } })).status, 400, 'a confirm code signs nobody in')
  }
  // The same digits stored for both still hash apart, by purpose and person.
  const [a] = await q<{ h: string }>(`SELECT code_hash AS h FROM confirm_codes WHERE user_id = $1`, [sam.u.id])
  const [b] = await q<{ h: string }>(`SELECT code_hash AS h FROM sign_in_codes WHERE phone = $1`, [sam.u.phone])
  assert.notEqual(a!.h, b!.h)
  assert.equal(await verifyConfirm(sam.u, 'export', confirm), true)
  assert.equal((await api('/api/auth/verify', { body: { phone: sam.u.phone, code: signin }, headers: { 'x-real-ip': '198.51.100.7' } })).status, 200, 'and the sign-in code still signs in')
})

test('a deleted account gets no code and cannot use one', opts, async () => {
  const sam = await indian()
  await sendConfirm(sam.u, 'export')
  const code = codesSent.at(-1)!.code
  const gone = { ...sam.u, status: 'deleted' as const }
  await assert.rejects(sendConfirm(gone, 'export'), refused(403, /deleted/))
  await assert.rejects(verifyConfirm(gone, 'export', code), refused(403, /deleted/))
})

test('five codes a day per person, and a code that could not be sent is not counted', opts, async () => {
  delete process.env.IMPULSE_LIMITS
  const sam = await indian()
  sender.failSms = true
  sender.failWhatsApp = true
  await assert.rejects(sendConfirm(sam.u, 'export'), refused(502, /couldn't send/))
  sender.failSms = false
  sender.failWhatsApp = false
  for (let i = 0; i < 5; i++) {
    await later(sam.u.id)
    await sendConfirm(sam.u, 'export')
  }
  await later(sam.u.id)
  await assert.rejects(sendConfirm(sam.u, 'export'), refused(429, /5 codes a day/))
  const kim = await indian()
  assert.ok(await sendConfirm(kim.u, 'export'), 'the limit is per person')
})

test('a confirm code WhatsApp reports as never delivered is sent once by text, and sign-in is unchanged', opts, async () => {
  const sam = await indian()
  await sendConfirm(sam.u, 'export')
  const first = codesSent.at(-1)!
  assert.equal(first.via, 'whatsapp')
  assert.equal(await codeUndelivered(sam.u.phone), true)
  const resent = codesSent.at(-1)!
  assert.equal(resent.via, 'sms')
  assert.equal(await codeUndelivered(sam.u.phone), false, 'a second report sends nothing')
  await assert.rejects(verifyConfirm(sam.u, 'export', first.code === resent.code ? '------' : first.code), refused(400, /isn't right/))
  assert.equal(await verifyConfirm(sam.u, 'export', resent.code), true)
  // Nothing waiting: nothing sent. A deleted account's waiting code is not sent again.
  assert.equal(await codeUndelivered(sam.u.phone), false)
  await later(sam.u.id)
  await sendConfirm(sam.u, 'export')
  await users.update(sam.u.id, { status: 'deleted' })
  const before = codesSent.length
  assert.equal(await codeUndelivered(sam.u.phone), false)
  assert.equal(codesSent.length, before)
})
