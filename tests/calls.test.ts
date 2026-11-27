// Live calls: someone phones Impulse, Impulse phones a business (Concierge)
// or the person. The phone provider and the voice model are stood in for by a
// strict fake: any request these tests did not expect fails the test, so no
// real call can be placed from here.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handle } from '../src/server.ts'
import '../src/routes.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { events, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { allMainTools } from '../src/agent/turn.ts'
import { callable, onIncomingSip } from '../src/voice/calls.ts'
import { callNumber } from '../src/gateway/numbers.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const realFetch = globalThis.fetch
const RealWebSocket = globalThis.WebSocket
const ENV = ['IMPULSE_CALL_COUNTRIES', 'IMPULSE_CONCIERGE_OPEN', 'IMPULSE_CALLS_PER_PERSON_PER_DAY', 'IMPULSE_CALLS_PER_DAY', 'IMPULSE_CALLS_IN_PER_PERSON_PER_DAY', 'IMPULSE_CALL_MINUTES', 'IMPULSE_CALL_TRUST_CALLER_ID', 'OPENAI_WEBHOOK_SECRET', 'IMPULSE_LIMITS']
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
let server: Server
let base = ''

/** Requests the code made to the phone provider and the voice model. */
let dialed: Array<Record<string, string>> = []
let voice: Array<{ path: string; body: any }> = []
/** The voice model's side of a live call, as the code sees it. */
class FakeSocket {
  static open: FakeSocket[] = []
  sent: any[] = []
  url: string
  private on: Record<string, Array<(e: any) => void>> = {}
  constructor(url: string) {
    this.url = url
    FakeSocket.open.push(this)
  }
  addEventListener(type: string, f: (e: any) => void) {
    ;(this.on[type] ??= []).push(f)
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  /** The voice model says something to our side. */
  async emit(ev: Record<string, unknown>) {
    for (const f of this.on.message ?? []) await f({ data: JSON.stringify(ev) })
  }
  async hangUp() {
    for (const f of this.on.close ?? []) f({})
    await new Promise((r) => setTimeout(r, 30))
  }
}

before(async () => {
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  if (hasDb) await wipe()
  for (const k of ENV) delete process.env[k]
  dialed = []
  voice = []
  FakeSocket.open = []
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    if (url.startsWith(base)) return realFetch(input, init)
    if (url.startsWith('https://api.twilio.com/') && url.endsWith('/Calls.json')) {
      dialed.push(Object.fromEntries(new URLSearchParams(String(init.body))))
      return new Response('{"sid":"CAtest"}', { status: 201 })
    }
    if (url.startsWith('https://api.openai.com/v1/realtime/calls/')) {
      voice.push({ path: url.split('/realtime/calls/')[1]!, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return new Response('{}', { status: 200 })
    }
    throw new Error(`calls.test: unexpected request to ${url}`)
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  globalThis.WebSocket = RealWebSocket
  for (const k of ENV) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])
})
after(async () => {
  server.close()
  if (hasDb) await closeDb()
})

const person = (phone: string, name = 'Sam Rao') => users.create(phone, { status: 'active', country: 'US', timeZone: 'America/New_York', agentEmail: `c${phone.slice(-4)}@mail.impulse.you` }).then(async (u) => (await users.update(u.id, { name }), (await users.byId(u.id))!))
/** A call arriving at the phone number, signed the way the provider signs it. */
async function ring(from: string, extra: Record<string, string> = {}, sign = true) {
  const form: Record<string, string> = { CallSid: 'CA1', From: from, To: config.twilio.from ?? '', ...extra }
  const url = `${config.publicUrl.replace(/\/$/, '')}/api/webhooks/twilio/voice`
  const sig = createHmac('sha1', config.twilio.token!).update(url + Object.keys(form).sort().map((k) => k + form[k]).join('')).digest('base64')
  const r = await realFetch(`${base}/api/webhooks/twilio/voice`, { method: 'POST', body: new URLSearchParams(form), headers: { 'x-twilio-signature': sign ? sig : 'forged', 'content-type': 'application/x-www-form-urlencoded' } })
  return { status: r.status, xml: await r.text() }
}
const callId = (xml: string) => decodeURIComponent(xml.match(/X-Impulse-Call=([^<&]+)/)?.[1] ?? '')
const tool = async (u: Awaited<ReturnType<typeof person>>, name: string) => (await allMainTools(u, { ended: false, sent: 0, origin: 'reply' })).find((x) => x.name === name)!
const accepted = () => voice.find((v) => v.path.endsWith('/accept'))?.body as { instructions: string; tools: Array<{ name: string }> } | undefined

test('someone with an account who phones the number is put through to the voice model; a forged request is refused', opts, async () => {
  const u = await person('+12025550191')
  const r = await ring('+12025550191')
  assert.match(r.xml, /^<Response><Dial><Sip>sip:proj_[^@]*@sip\.api\.openai\.com;transport=tls\?X-Impulse-Call=[0-9a-f-]{36}<\/Sip><\/Dial><\/Response>$/)
  assert.doesNotMatch(r.xml, /2025550191/, 'the caller number is not what identifies the call')
  assert.deepEqual(await q(`SELECT user_id, medium, direction, peer, status FROM calls`), [{ user_id: u.id, medium: 'pstn', direction: 'in', peer: '+12025550191', status: 'ringing' }])
  assert.equal((await ring('+12025550191', {}, false)).status, 401)
  assert.equal((await q(`SELECT 1 FROM calls`)).length, 1, 'the forged request recorded nothing')
})

test('a caller without an account is told where to start and is not put through', opts, async () => {
  const r = await ring('+12025550192')
  assert.match(r.xml, /<Say>This number is for people who use Impulse\./)
  assert.match(r.xml, /<Hangup\/>/)
  assert.doesNotMatch(r.xml, /<Sip>/)
  assert.equal((await q(`SELECT 1 FROM calls`)).length, 0)
  const waiting = await users.create('+12025550193', { status: 'waitlist', agentEmail: 'c0193@mail.impulse.you' })
  assert.doesNotMatch((await ring(waiting.phone)).xml, /<Sip>/, 'nor is someone still waiting for access')
})

test('one person can only ring Impulse so many times a day', opts, async () => {
  await person('+12025550194')
  process.env.IMPULSE_CALLS_IN_PER_PERSON_PER_DAY = '2'
  assert.match((await ring('+12025550194')).xml, /<Sip>/)
  assert.match((await ring('+12025550194')).xml, /<Sip>/)
  assert.equal((await ring('+12025550194')).xml, '<Response><Reject reason="busy"/></Response>')
})

test('the voice model only answers a call we put through ourselves, and only once', opts, async () => {
  await person('+12025550195')
  const id = callId((await ring('+12025550195')).xml)
  await onIncomingSip({ call_id: 'oa_1', sip_headers: [{ name: 'X-Impulse-Call', value: id }] })
  assert.deepEqual(voice.map((v) => v.path), ['oa_1/accept'])
  assert.equal((await q<{ status: string }>(`SELECT status FROM calls WHERE id = $1`, [id]))[0]!.status, 'connected')
  await onIncomingSip({ call_id: 'oa_2', sip_headers: [{ name: 'X-Impulse-Call', value: id }] })
  assert.equal(voice.at(-1)!.path, 'oa_2/reject', 'the same call cannot be claimed a second time')
  await onIncomingSip({ call_id: 'oa_3', sip_headers: [{ name: 'X-Impulse-Call', value: '00000000-0000-4000-8000-000000000000' }] })
  assert.equal(voice.at(-1)!.path, 'oa_3/reject')
})

test('a number someone types into the call headers is not believed', opts, async () => {
  await person('+12025550196')
  await onIncomingSip({ call_id: 'oa_9', sip_headers: [{ name: 'X-Impulse-From', value: '%2B12025550196' }, { name: 'From', value: '<sip:+12025550196@example.org>' }] })
  assert.deepEqual(voice.map((v) => v.path), ['oa_9/reject'])
  assert.equal(FakeSocket.open.length, 0, 'no session was attached')
})

test('a call that was put through long ago can no longer be claimed', opts, async () => {
  await person('+12025550197')
  const id = callId((await ring('+12025550197')).xml)
  await q(`UPDATE calls SET started_at = now() - interval '10 minutes' WHERE id = $1`, [id])
  await onIncomingSip({ call_id: 'oa_4', sip_headers: [{ name: 'X-Impulse-Call', value: id }] })
  assert.equal(voice.at(-1)!.path, 'oa_4/reject')
})

test('a caller the phone network cannot vouch for gets no private details: no lookup, and told to text instead', opts, async () => {
  await person('+12025550198')
  await onIncomingSip({ call_id: 'oa_5', sip_headers: [{ name: 'X-Impulse-Call', value: callId((await ring('+12025550198')).xml) }] })
  const plain = accepted()!
  assert.deepEqual(plain.tools.map((t) => t.name), ['hand_off'])
  assert.match(plain.instructions, /caller ID could not be verified/)
  assert.match(plain.instructions, /Never say anything private aloud/)
  await FakeSocket.open[0]!.emit({ type: 'response.function_call_arguments.done', call_id: 'f1', name: 'lookup', arguments: '{"question":"where am I staying tonight?"}' })
  assert.match(FakeSocket.open[0]!.sent[0].item.output, /Not available on this call/)
  voice = []
  await onIncomingSip({ call_id: 'oa_6', sip_headers: [{ name: 'X-Impulse-Call', value: callId((await ring('+12025550198', { StirVerstat: 'TN-Validation-Passed-A' })).xml) }] })
  assert.deepEqual(accepted()!.tools.map((t) => t.name).sort(), ['hand_off', 'lookup'], 'a vouched-for caller has both')
  assert.doesNotMatch(accepted()!.instructions, /could not be verified/)
  voice = []
  await onIncomingSip({ call_id: 'oa_7', sip_headers: [{ name: 'X-Impulse-Call', value: callId((await ring('+12025550198', { StirVerstat: 'TN-Validation-Passed-C' })).xml) }] })
  assert.deepEqual(accepted()!.tools.map((t) => t.name), ['hand_off'], 'partial attestation is not enough')
})

test('what the person asks for on a call lands in their chat as a request, and the call is kept with what was said', opts, async () => {
  const u = await person('+12025550199')
  const id = callId((await ring('+12025550199', { StirVerstat: 'TN-Validation-Passed-A' })).xml)
  await onIncomingSip({ call_id: 'oa_8', sip_headers: [{ name: 'X-Impulse-Call', value: id }] })
  const ws = FakeSocket.open[0]!
  assert.match(ws.url, /call_id=oa_8$/)
  await ws.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Book me a table at Saffron for eight.' })
  await ws.emit({ type: 'response.function_call_arguments.done', call_id: 'f1', name: 'hand_off', arguments: '{"request":"Book a table at Saffron at 8pm"}' })
  await ws.emit({ type: 'response.function_call_arguments.done', call_id: 'f1', name: 'hand_off', arguments: '{"request":"Book a table at Saffron at 8pm"}' })
  await ws.emit({ type: 'response.output_audio_transcript.done', transcript: 'On it. I will text you when it is booked.' })
  assert.deepEqual(ws.sent.map((s) => s.type), ['conversation.item.create', 'response.create'], 'a repeated tool event runs once')
  const evs = await events.take(u.id)
  assert.deepEqual(evs.map((e) => [e.kind, (e.payload as { channel: string; text: string }).channel, (e.payload as { text: string }).text]), [['message', 'call', '(said on a phone call) Book a table at Saffron at 8pm']])
  await ws.hangUp()
  const [c] = await q<{ status: string; summary: string; ended: boolean }>(`SELECT status, summary, ended_at IS NOT NULL AS ended FROM calls WHERE id = $1`, [id])
  assert.deepEqual([c!.status, c!.ended], ['ended', true])
  assert.equal(c!.summary, 'Them: Book me a table at Saffron for eight.\nImpulse: On it. I will text you when it is booked.')
})

test('Concierge: Impulse phones a business for anyone, says it is an AI assistant, and reports the outcome as a finished task', opts, async () => {
  const u = await person('+12025550111', 'Sam Rao')
  const out = String(await (await tool(u, 'call_business')).run({ phone: '+14155550123', purpose: 'Book a room for two on 5 December', details: 'One night, up to $200, name Sam Rao', reply_to: 'm7' }))
  assert.match(out, /Calling now \(call [0-9a-f-]{36}\)/)
  assert.equal(dialed.length, 1)
  assert.deepEqual([dialed[0]!.To, dialed[0]!.From, dialed[0]!.TimeLimit], ['+14155550123', config.twilio.from, '900'], 'the provider hangs up at the 15-minute ceiling too')
  const id = callId(dialed[0]!.Twiml!)
  assert.deepEqual(await q(`SELECT direction, peer, status FROM calls WHERE id = $1`, [id]), [{ direction: 'out', peer: '+14155550123', status: 'dialing' }])
  await onIncomingSip({ call_id: 'oa_c', sip_headers: [{ name: 'X-Impulse-Call', value: id }] })
  const plan = accepted()!
  assert.match(plan.instructions, /You are an AI assistant calling a business on behalf of Sam Rao\. Say so at the start/)
  assert.match(plan.instructions, /Goal: Book a room for two on 5 December/)
  assert.match(plan.instructions, /Never give card numbers/)
  assert.deepEqual(plan.tools.map((t) => t.name), ['end_call'], 'on a call to a business it cannot look anything up or take new work')
  const ws = FakeSocket.open[0]!
  await ws.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Hotel Sunrise, how can I help?' })
  await ws.emit({ type: 'response.function_call_arguments.done', call_id: 'e1', name: 'end_call', arguments: '{"success":true,"summary":"Booked a double room for 5 Dec at $180, confirmation HS-4471, spoke to Priya."}' })
  await ws.hangUp()
  const done = await events.take(u.id)
  assert.deepEqual(done.map((e) => e.kind), ['task_done'])
  assert.deepEqual([(done[0]!.payload as { title: string }).title, (done[0]!.payload as { result: string }).result, (done[0]!.payload as { replyTo: string }).replyTo], ['Call: Book a room for two on 5 December', 'Booked a double room for 5 Dec at $180, confirmation HS-4471, spoke to Priya.', 'm7'])
  assert.equal((await q<{ status: string }>(`SELECT status FROM calls WHERE id = $1`, [id]))[0]!.status, 'done')
})

test('a Concierge call that ends with nothing agreed is reported as not done', opts, async () => {
  const u = await person('+12025550112')
  await (await tool(u, 'call_business')).run({ phone: '+14155550124', purpose: 'Book a table', details: '2 people, 8pm' })
  await onIncomingSip({ call_id: 'oa_d', sip_headers: [{ name: 'X-Impulse-Call', value: callId(dialed[0]!.Twiml!) }] })
  await FakeSocket.open[0]!.hangUp()
  const evs = await events.take(u.id)
  assert.deepEqual(evs.map((e) => [e.kind, (e.payload as { error: string }).error]), [['task_failed', 'The call ended before an outcome was reached.']])
})

test('Impulse dials the United States, India and the United Kingdom, and nothing that is not a full number in an allowed country', opts, async () => {
  for (const ok of ['+14155550123', '+912212345678', '+442071234567']) assert.equal(callable(ok), true, ok)
  for (const no of ['911', '112', '+1911', '+33123456789', '14155550123', '+1 415 555 0123', '+0123456789', '', '+14155550123;ext=1']) assert.equal(callable(no), false, no)
  const u = await person('+12025550113')
  const call = await tool(u, 'call_business')
  assert.match(String(await call.run({ phone: '+33123456789', purpose: 'book', details: 'x' })), /can't dial that number.*\+1, \+91, \+44.*short script/s)
  assert.match(String(await call.run({ phone: '911', purpose: 'emergency', details: 'x' })), /can't dial that number/)
  assert.equal(dialed.length, 0)
  await call.run({ phone: '+912212345678', purpose: 'Book a hotel room', details: 'One night' })
  assert.equal(dialed[0]!.To, '+912212345678')
  process.env.IMPULSE_CALL_COUNTRIES = '+1'
  assert.equal(callable('+912212345678'), false, 'the list is a setting')
})

test('each person, and Impulse as a whole, can place only so many calls a day', opts, async () => {
  const u = await person('+12025550114')
  process.env.IMPULSE_CALLS_PER_PERSON_PER_DAY = '2'
  const call = await tool(u, 'call_business')
  const go = () => call.run({ phone: '+14155550125', purpose: 'Book a table', details: '2 people' })
  await go()
  await go()
  await assert.rejects(go(), /No call was placed: they have reached today's limit of 2 calls/)
  assert.equal(dialed.length, 2)
  const other = await person('+12025550115')
  process.env.IMPULSE_CALLS_PER_DAY = '2'
  await assert.rejects((await tool(other, 'call_business')).run({ phone: '+14155550125', purpose: 'Book', details: 'x' }), /Impulse has reached its limit on calls for today/)
  assert.equal(dialed.length, 2, 'nothing more was dialed')
})

test('with Concierge switched to early access, only people given it can call a business', opts, async () => {
  const u = await person('+12025550116')
  process.env.IMPULSE_CONCIERGE_OPEN = '0'
  const call = await tool(u, 'call_business')
  assert.match(String(await call.run({ phone: '+14155550126', purpose: 'Book', details: 'x' })), /does not have Concierge yet \(early access\)/)
  assert.equal(dialed.length, 0)
  await q(`INSERT INTO feature_access (user_id, feature, status) VALUES ($1, 'concierge', 'enabled')`, [u.id])
  assert.match(String(await call.run({ phone: '+14155550126', purpose: 'Book', details: 'x' })), /Calling now/)
})

test('Impulse can phone the person for something urgent, in any country it dials', opts, async () => {
  const india = await person('+919800000123')
  assert.match(String(await (await tool(india, 'call_person')).run({ reason: 'Your 7:40 flight was cancelled' })), /Calling them/)
  assert.equal(dialed[0]!.To, '+919800000123')
  await onIncomingSip({ call_id: 'oa_p', sip_headers: [{ name: 'X-Impulse-Call', value: callId(dialed[0]!.Twiml!) }] })
  assert.match(accepted()!.instructions, /You called them because: Your 7:40 flight was cancelled\. Say that first, briefly\./)
  assert.deepEqual(accepted()!.tools.map((t) => t.name).sort(), ['hand_off', 'lookup'], 'a call Impulse placed to their own number is trusted')
  const france = await person('+33612345678')
  assert.match(String(await (await tool(france, 'call_person')).run({ reason: 'urgent' })), /can't phone their number yet/)
  assert.equal(dialed.length, 1)
})

test('a call is ended when it reaches the time ceiling', opts, async () => {
  await person('+12025550117')
  process.env.IMPULSE_CALL_MINUTES = '0.001'
  await onIncomingSip({ call_id: 'oa_t', sip_headers: [{ name: 'X-Impulse-Call', value: callId((await ring('+12025550117')).xml) }] })
  await new Promise((r) => setTimeout(r, 150))
  assert.deepEqual(voice.map((v) => v.path), ['oa_t/accept', 'oa_t/hangup'])
})

test('the number to phone is shown only once calls can actually work', opts, async () => {
  assert.equal(callNumber(), undefined, 'not without the call webhook secret')
  process.env.OPENAI_WEBHOOK_SECRET = 'whsec_test'
  assert.equal(callNumber(), config.twilio.from)
})
