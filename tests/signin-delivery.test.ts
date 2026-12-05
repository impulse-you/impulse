// A sign-in code that never arrives locks the person out. Outside North America the first code goes by WhatsApp,
// so a resend goes by text, the page says which way each one went, a code that could not be sent is not counted
// against the day's allowance, and a code WhatsApp reports later as never delivered is sent once by text.
import { api, codesSent, fakeDist, hasDb, opts, reset, sender, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { closeDb, q } from '../src/db/pool.ts'
import { config } from '../src/config.ts'
import { newDevice } from '../src/safety/device.ts'
import { codeSentLine } from '../web/src/lib/phone.ts'

const saved = { template: config.whatsapp.signinTemplate, line: config.whatsapp.signinPhoneNumberId, secret: config.whatsapp.appSecret, limits: process.env.IMPULSE_LIMITS, api: process.env.IMPULSE_API_PER_MINUTE, phone: process.env.IMPULSE_CODES_PER_PHONE_PER_DAY }
before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  Object.assign(config.whatsapp, { signinTemplate: 'impulse_signin', signinPhoneNumberId: 'pn-signin', appSecret: 'test-meta-app-secret' })
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  Object.assign(config.whatsapp, { signinTemplate: saved.template, signinPhoneNumberId: saved.line, appSecret: saved.secret })
  for (const [k, v] of [['IMPULSE_LIMITS', saved.limits], ['IMPULSE_API_PER_MINUTE', saved.api], ['IMPULSE_CODES_PER_PHONE_PER_DAY', saved.phone]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  await stopServer()
  if (hasDb) await closeDb()
})

const IN = '+919800000777'
const askCode = (phone: string, ip = '198.51.100.7') => api('/api/auth/code', { body: { phone, turnstile: 'ok' }, headers: { 'x-real-ip': ip, cookie: `imp_d=${newDevice(Date.now() - 60_000)!}` } })
const enter = (phone: string, code: string) => api('/api/auth/verify', { body: { phone, code, country: 'IN', timeZone: 'Asia/Kolkata' }, headers: { 'x-real-ip': '198.51.100.7' } })
/** Lets another code be asked for at once, as if the thirty seconds had passed. */
const later = (phone: string) => q(`UPDATE sign_in_codes SET sent_at = now() - interval '1 minute' WHERE phone = $1`, [phone])
const until = async (f: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20))
  assert.ok(f(), what)
}
/** Meta saying a message from a line never reached a number, signed as Meta signs it. */
function failed(line: string, to: string, id = `wamid.CODE${Math.random()}`) {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: line }, statuses: [{ id, status: 'failed', timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: to.replace(/^\+/, ''), errors: [{ code: 131026, title: 'Message undeliverable' }] }] } }] }] })
  return api('/api/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', config.whatsapp.appSecret!).update(body).digest('hex') }, body: JSON.parse(body) })
}

test('the first code outside North America goes by WhatsApp, and asking again sends it by text', opts, async () => {
  const first = await askCode(IN)
  assert.deepEqual([first.status, first.data], [200, { via: 'whatsapp' }], 'the page is told which way it went')
  await later(IN)
  const again = await askCode(IN)
  assert.deepEqual([again.status, again.data], [200, { via: 'sms' }])
  assert.deepEqual(codesSent.map((c) => c.via), ['whatsapp', 'sms'])
  // The new code is the one that works.
  assert.equal((await enter(IN, codesSent[0]!.code)).status, 400)
  assert.equal((await enter(IN, codesSent[1]!.code)).status, 200)
  // A code asked for long after (the last one ran out) starts with WhatsApp again.
  await q(`INSERT INTO sign_in_codes (phone, code_hash, sent_at, expires_at, via) VALUES ($1, 'x', now() - interval '1 hour', now() - interval '50 minutes', 'sms')`, [IN])
  assert.equal((await askCode(IN)).data.via, 'whatsapp')
})

test('a resend whose text fails still goes, by WhatsApp', opts, async () => {
  await askCode(IN)
  await later(IN)
  sender.failSms = true
  assert.deepEqual((await askCode(IN)).data, { via: 'whatsapp' })
})

test('a code that could not be sent is not counted against the number’s codes for the day', opts, async () => {
  delete process.env.IMPULSE_LIMITS
  process.env.IMPULSE_API_PER_MINUTE = '100000'
  process.env.IMPULSE_CODES_PER_PHONE_PER_DAY = '2'
  sender.failSms = true
  sender.failWhatsApp = true
  for (let i = 0; i < 3; i++) assert.equal((await askCode(IN, `198.51.100.${20 + i}`)).status, 502)
  sender.failSms = false
  sender.failWhatsApp = false
  // Sending works again: the failures cost nothing, so the day's two codes are still there.
  assert.equal((await askCode(IN, '198.51.100.30')).status, 200)
  await later(IN)
  assert.equal((await askCode(IN, '198.51.100.31')).status, 200)
  await later(IN)
  assert.equal((await askCode(IN, '198.51.100.32')).status, 429, 'and the allowance still holds for codes that went')
})

test('a code WhatsApp reports as never delivered is sent once by text, and that text’s code signs in', opts, async () => {
  assert.equal((await askCode(IN)).data.via, 'whatsapp')
  assert.equal((await failed('pn-signin', IN)).status, 200)
  await until(() => codesSent.length === 2, 'a text went')
  assert.deepEqual(codesSent.map((c) => c.via), ['whatsapp', 'sms'])
  // Reported again (Meta sends statuses more than once, or a second failure): no second text.
  assert.equal((await failed('pn-signin', IN)).status, 200)
  await new Promise((r) => setTimeout(r, 150))
  assert.equal(codesSent.length, 2)
  assert.equal((await enter(IN, codesSent[1]!.code)).status, 200)
})

test('a failure on Impulse’s own line, or for a number with no code waiting, sends no code', opts, async () => {
  await askCode(IN)
  await failed('pn-main', IN)
  await failed('pn-signin', '+919800000778')
  await new Promise((r) => setTimeout(r, 200))
  assert.deepEqual(codesSent.map((c) => c.via), ['whatsapp'])
})

test('the page says which way the code went, and that a second one is new', () => {
  const nb = (s: string) => s.replace(/ /g, '\u00a0')
  assert.equal(codeSentLine('whatsapp', '+91 98000 00777'), `We sent a 6-digit code on WhatsApp to ${nb('+91 98000 00777')}.`)
  assert.equal(codeSentLine('sms', '+91 98000 00777', true), `We sent a new 6-digit code by text message to ${nb('+91 98000 00777')}.`)
  assert.equal(codeSentLine('dev', '+1 202 555 0100'), `We sent a 6-digit code to ${nb('+1 202 555 0100')}.`)
})
