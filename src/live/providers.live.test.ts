// Live checks of every outside service the app uses, cheap and harmless:
// nothing is sent to a real person (mail goes to our own domain; SMS and
// WhatsApp only read account details). Run with npm run test:live.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { config } from '../config.ts'

const live = { skip: process.env.IMPULSE_LIVE === '1' ? false : 'set IMPULSE_LIVE=1' }

test('R2: put, get and delete an object', live, async () => {
  const { putObject, getObject, deleteObject } = await import('../storage/r2.ts')
  const key = `live-check/${randomUUID()}.txt`
  await putObject(key, 'hello', 'text/plain')
  assert.equal(new TextDecoder().decode((await getObject(key))!.data), 'hello')
  await deleteObject(key)
})

test('Google Cloud KMS: seal and unseal through vault-kek', live, async () => {
  const { seal, unseal, GoogleKms } = await import('../vault/kms.ts')
  const k = new GoogleKms()
  assert.deepEqual(await unseal(await seal({ v: 1 }, 'live', k), 'live', k), { v: 1 })
})

test('OpenAI speech: a voice note there and back', live, async () => {
  const { speak, transcribe } = await import('../voice/speech.ts')
  const audio = await speak('Your table is booked for eight.')
  assert.match((await transcribe(audio, 'audio/ogg')).text, /table/i)
})

test('Claude: a structured decision on the fast model', live, async () => {
  const { decide } = await import('../agent/claude.ts')
  const r = await decide<{ ok: boolean }>({ purpose: 'live-check', system: 'Answer with ok true.', input: 'ping', schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false } })
  assert.equal(r.ok, true)
})

test('Resend: mail from an agent address is delivered (to our own domain)', live, async () => {
  const { EmailChannel } = await import('../gateway/adapters/email.ts')
  const ch = new EmailChannel(config.resend.key!, 'Live Check <live-check@mail.impulse.you>')
  const id = await ch.email('live-check-inbox@mail.impulse.you', 'Live check', 'Sent by npm run test:live.')
  for (let i = 0; i < 10; i++) {
    const s = await ch.api('GET', `/emails/${id}`)
    if (s.last_event === 'delivered') return
    await new Promise((r) => setTimeout(r, 2000))
  }
  assert.fail('not delivered within 20 s')
})

test('Telegram: the bot answers and its webhook is set', live, async () => {
  const { TelegramChannel } = await import('../gateway/adapters/telegram.ts')
  const t = new TelegramChannel(config.telegram.token!)
  assert.ok((await t.call('getMe', {})).username)
  assert.match((await t.call('getWebhookInfo', {})).url, /\/api\/webhooks\/telegram$/)
})

test('WhatsApp: the chat number is reachable with our token', live, async () => {
  const r = await fetch(`https://graph.facebook.com/v23.0/${config.whatsapp.phoneNumberId}?fields=display_phone_number,quality_rating`, { headers: { authorization: `Bearer ${config.whatsapp.token}` } })
  assert.equal(r.status, 200)
  assert.ok(((await r.json()) as { display_phone_number?: string }).display_phone_number)
})

test('Twilio: the account is active and the number points here', live, async () => {
  const auth = 'Basic ' + Buffer.from(`${config.twilio.sid}:${config.twilio.token}`).toString('base64')
  const acct = (await (await fetch(`https://api.twilio.com/2010-04-01/Accounts/${config.twilio.sid}.json`, { headers: { authorization: auth } })).json()) as { status: string }
  assert.equal(acct.status, 'active')
  const n = (await (await fetch(`https://api.twilio.com/2010-04-01/Accounts/${config.twilio.sid}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(config.twilio.from!)}`, { headers: { authorization: auth } })).json()) as { incoming_phone_numbers: Array<{ sms_url: string; voice_url: string }> }
  assert.match(n.incoming_phone_numbers[0]!.sms_url, /\/api\/webhooks\/twilio\/sms$/)
})

test('Linq: an active iMessage line and our webhook subscription', live, async () => {
  const { LinqChannel } = await import('../gateway/adapters/linq.ts')
  const l = new LinqChannel(config.linq.key!)
  const lines = (await l.call('GET', '/phone_numbers')).phone_numbers as Array<{ line_status: string }>
  assert.ok(lines.some((x) => x.line_status === 'ACTIVE'))
  const subs = (await l.call('GET', '/webhook-subscriptions')).subscriptions as Array<{ target_url: string }>
  assert.ok(subs.some((s) => s.target_url.endsWith('/api/webhooks/linq')))
})

test('E2B: a browser sandbox starts and is destroyed', live, async () => {
  const { Sandbox } = await import('e2b')
  const sbx = await Sandbox.create('impulse-browser', { apiKey: config.e2bKey!, timeoutMs: 60_000 })
  try {
    const r = await sbx.commands.run('echo ok')
    assert.equal(r.stdout.trim(), 'ok')
  } finally {
    await sbx.kill()
  }
})

test('R2: everything under a person\'s prefix can be listed and deleted', live, async () => {
  const { putObject, listKeys, deletePrefix } = await import('../storage/r2.ts')
  const prefix = `live-check/${randomUUID()}/`
  await putObject(`${prefix}a.txt`, 'a', 'text/plain')
  await putObject(`${prefix}b & c.txt`, 'b', 'text/plain')
  assert.equal((await listKeys(prefix)).length, 2)
  assert.equal(await deletePrefix(prefix), 2)
  assert.equal((await listKeys(prefix)).length, 0)
})
