// scripts/twilio-fallback.ts: Twilio sends an SMS webhook that got a 500 again only to a fallback URL, so the script
// points the number's (and an answering Messaging Service's) fallback at the same route, changing only what differs.
// Twilio is a stand-in here; nothing reaches it.
import '../tests/helpers/no-providers.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { apply, args, plan } from '../scripts/twilio-fallback.ts'
import { parseTwilio, smsWebhookUrl } from '../src/gateway/adapters/twilio.ts'
import { verifyTwilio } from '../src/gateway/verify.ts'

const URL_ = 'https://app.impulse.you/api/webhooks/twilio/sms'
const NUMBER = '+12025550142'

/** A Twilio account with one number and, optionally, Messaging Services, that records what is asked of it. */
function twilio(o: { number?: Record<string, unknown>; services?: Array<Record<string, unknown> & { numbers: string[] }> } = {}) {
  const number: Record<string, unknown> = { sid: 'PN1', phone_number: NUMBER, sms_url: URL_, sms_fallback_url: '', sms_fallback_method: 'POST', ...o.number }
  const services = o.services ?? []
  const calls: Array<{ method: string; url: string; body?: string; auth: string }> = []
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    calls.push({ method, url: url.toString(), ...(init.body ? { body: String(init.body) } : {}), auth: String((init.headers as Record<string, string>).authorization) })
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
    if (url.host === 'api.twilio.com' && method === 'GET') return json({ incoming_phone_numbers: url.searchParams.get('PhoneNumber') === NUMBER ? [number] : [] })
    if (url.host === 'api.twilio.com' && method === 'POST') {
      const set = Object.fromEntries(new URLSearchParams(String(init.body)))
      number.sms_fallback_url = set.SmsFallbackUrl
      number.sms_fallback_method = set.SmsFallbackMethod
      return json(number)
    }
    const m = url.pathname.match(/^\/v1\/Services(?:\/(\w+))?(\/PhoneNumbers)?$/)!
    const s = services.find((x) => x.sid === m[1])
    if (method === 'POST') {
      const set = Object.fromEntries(new URLSearchParams(String(init.body)))
      Object.assign(s!, { fallback_url: set.FallbackUrl, fallback_method: set.FallbackMethod })
      return json(s)
    }
    if (m[2]) return json({ phone_numbers: s!.numbers.map((phone_number) => ({ phone_number })), meta: { next_page_url: null } })
    if (m[1]) return s ? json(s) : json({ message: 'not found' }, 404)
    // Two pages of services, to follow next_page_url.
    const second = url.searchParams.get('Page') === '1'
    return json({ services: services.slice(second ? 1 : 0, second ? undefined : 1), meta: { next_page_url: second || services.length < 2 ? null : `${url.origin}/v1/Services?PageSize=50&Page=1` } })
  }) as typeof fetch
  return { f, calls, number, services }
}
const opts = (f: typeof fetch, service?: string) => ({ sid: 'AC1', token: 'secret-token', number: NUMBER, publicUrl: 'https://app.impulse.you/', fetch: f, ...(service ? { service } : {}) })

test('the fallback is the route the signature check uses, and a dry run changes nothing', async () => {
  assert.equal(smsWebhookUrl('https://app.impulse.you/'), URL_)
  const t = twilio()
  const p = await plan(opts(t.f))
  assert.deepEqual(p, { url: URL_, notes: [], changes: [{ target: 'number', sid: 'PN1', set: { SmsFallbackUrl: URL_, SmsFallbackMethod: 'POST' }, was: { SmsFallbackUrl: null, SmsFallbackMethod: 'POST' } }] })
  assert.ok(t.calls.every((c) => c.method === 'GET'), 'planning only reads')
  assert.ok(t.calls.every((c) => c.auth === `Basic ${Buffer.from('AC1:secret-token').toString('base64')}`))
})

test('applying sets the number and an answering Messaging Service, and running again changes nothing', async () => {
  const t = twilio({ services: [
    { sid: 'MGother', use_inbound_webhook_on_number: false, inbound_request_url: 'https://x.example/sms', fallback_url: null, numbers: ['+19995550000'] },
    { sid: 'MG1', use_inbound_webhook_on_number: false, inbound_request_url: URL_, fallback_url: 'https://old.example/sms', fallback_method: 'GET', numbers: [NUMBER] },
  ] })
  const p = await plan(opts(t.f))
  assert.deepEqual(p.changes.map((c) => [c.target, c.sid, c.set]), [['number', 'PN1', { SmsFallbackUrl: URL_, SmsFallbackMethod: 'POST' }], ['service', 'MG1', { FallbackUrl: URL_, FallbackMethod: 'POST' }]])
  assert.deepEqual(p.notes, [], 'a service the number is not in is left alone')
  await apply(opts(t.f), p)
  const posts = t.calls.filter((c) => c.method === 'POST')
  assert.deepEqual(posts.map((c) => [c.url, c.body]), [
    ['https://api.twilio.com/2010-04-01/Accounts/AC1/IncomingPhoneNumbers/PN1.json', `SmsFallbackUrl=${encodeURIComponent(URL_)}&SmsFallbackMethod=POST`],
    ['https://messaging.twilio.com/v1/Services/MG1', `FallbackUrl=${encodeURIComponent(URL_)}&FallbackMethod=POST`],
  ])
  assert.deepEqual((await plan(opts(t.f))).changes, [], 'idempotent')
})

test('a service that uses the number’s own URLs is not changed, and odd URLs are pointed out', async () => {
  const t = twilio({ number: { sms_url: 'https://elsewhere.example/sms' }, services: [
    { sid: 'MG1', use_inbound_webhook_on_number: true, numbers: [NUMBER] },
    { sid: 'MG2', use_inbound_webhook_on_number: false, inbound_request_url: '', fallback_url: URL_, fallback_method: 'POST', numbers: [NUMBER] },
  ] })
  const p = await plan(opts(t.f))
  assert.deepEqual(p.changes.map((c) => c.target), ['number'])
  assert.deepEqual(p.notes, [
    `The number's SMS URL is https://elsewhere.example/sms, not ${URL_}.`,
    'Messaging Service MG1 uses the number\'s own URLs, so the number\'s fallback is the one that counts.',
    `Messaging Service MG2 sends texts to nowhere, not ${URL_}.`,
  ])
})

test('a service named on the command line is checked directly, and a missing number or a refusal is an error', async () => {
  const t = twilio({ services: [{ sid: 'MG9', use_inbound_webhook_on_number: false, inbound_request_url: URL_, fallback_url: null, numbers: [] }] })
  assert.deepEqual((await plan(opts(t.f, 'MG9'))).changes.map((c) => c.sid), ['PN1', 'MG9'])
  await assert.rejects(plan({ ...opts(t.f), number: '+10000000000' }), /no number \+10000000000/)
  await assert.rejects(plan(opts(t.f, 'MGnone')), /Twilio GET \/v1\/Services\/MGnone 404/)
  assert.deepEqual(args(['--number', '+1555', '--apply']), { apply: true, number: '+1555', service: undefined })
  assert.deepEqual(args([]), { apply: false, number: undefined, service: undefined })
})

test('a fallback request, with the error Twilio adds, is signed for the same route and read as the same text', () => {
  const form = { MessageSid: 'SM1', From: '+15550001111', To: NUMBER, Body: 'hello', NumMedia: '0', ErrorCode: '11200', ErrorUrl: URL_ }
  const sig = createHmac('sha1', 'tok').update(URL_ + Object.keys(form).sort().map((k) => k + form[k as keyof typeof form]).join('')).digest('base64')
  assert.equal(verifyTwilio(URL_, form, sig, 'tok'), true)
  const [e] = parseTwilio(form)
  assert.deepEqual([e!.kind, e!.id, (e as { text?: string }).text], ['text', 'SM1', 'hello'])
})
