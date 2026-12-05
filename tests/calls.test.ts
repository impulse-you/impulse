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
import { events, identities, memory, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { allMainTools } from '../src/agent/turn.ts'
import { STREAM_PATH, callTime, callable, liveCalls, onWhatsAppCall, relay } from '../src/voice/calls.ts'
import { askCallPermission } from '../src/voice/wire.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { start } from '../src/server.ts'
import WebSocketClient from 'ws'
import { callNumber } from '../src/gateway/numbers.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const realFetch = globalThis.fetch
const ENV = ['IMPULSE_STRANGER_CALLS_PER_DAY', 'IMPULSE_UNCLAIMED_SOCKETS', 'IMPULSE_CALL_OVER_WHATSAPP', 'IMPULSE_VOICE_ENGINE', 'IMPULSE_GEMINI_PROJECT', 'IMPULSE_GEMINI_VOICE', 'IMPULSE_VOICE', 'IMPULSE_VOICE_GENDER', 'IMPULSE_CALL_HELLO_WAIT_MS', 'IMPULSE_CALL_MINUTES_PER_DAY', 'TWILIO_WA_SIP_DOMAIN_SID', 'WHATSAPP_SIP_PASSWORD', 'WHATSAPP_DISPLAY_NUMBER', 'IMPULSE_CALL_COUNTRIES', 'IMPULSE_CONCIERGE_OPEN', 'IMPULSE_CALLS_PER_PERSON_PER_DAY', 'IMPULSE_CALLS_PER_DAY', 'IMPULSE_CALLS_IN_PER_PERSON_PER_DAY', 'IMPULSE_CALL_MINUTES', 'IMPULSE_CALL_TRUST_CALLER_ID', 'IMPULSE_CALL_GOODBYE_MS', 'IMPULSE_LIMITS', 'IMPULSE_WORKER', 'IMPULSE_GEMINI_SETUP_MS', 'IMPULSE_CALL_BEAT_MS']
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
let server: Server
let base = ''

/** Calls the code asked the phone provider to place. */
let dialed: Array<Record<string, string>> = []
/** WebRTC calls the code opened with the voice model (WhatsApp calls). */
let webrtc: Array<{ sdp: string; session: { instructions: string; tools: Array<{ name: string }> } }> = []
/** Voice-model calls the code hung up. */
let hungUp: string[] = []
const RealWebSocket = globalThis.WebSocket
/** WhatsApp numbers that currently allow Impulse to call them, and the permission checks made. */
let mayCall = new Set<string>()
let permissionChecks: string[] = []
/** Numbers that already allow calls for good, numbers WhatsApp will not let us ask, and the requests sent. */
let always = new Set<string>()
let mayNotAsk = new Set<string>()
let asked: Array<{ to: string; type: string; text: string }> = []

/** The voice model's side of a live call, as the code sees it. */
class FakeModel {
  static open: FakeModel[] = []
  sent: any[] = []
  url: string
  closed = false
  private on: Record<string, Array<(e: any) => void>> = {}
  constructor(url: string) {
    this.url = url
    FakeModel.open.push(this)
  }
  addEventListener(type: string, f: (e: any) => void) {
    ;(this.on[type] ??= []).push(f)
  }
  /** Whether the code is listening for the connection to open, so that `ready()` reaches it. */
  get listening() {
    return !!this.on.open?.length
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close() {
    if (this.closed) return
    this.closed = true
    for (const f of this.on.close ?? []) f({})
  }
  /** The connection opens. */
  ready() {
    for (const f of this.on.open ?? []) f({})
  }
  /** The voice model says something to our side. */
  async emit(ev: Record<string, unknown>) {
    for (const f of this.on.message ?? []) await f({ data: JSON.stringify(ev) })
  }
  get session() {
    return this.sent.find((x) => x.type === 'session.update')?.session as { instructions: string; tools: Array<{ name: string }>; audio: any }
  }
}

/** The phone provider's side: the audio stream of one call. */
class FakePhone {
  sent: any[] = []
  closed = false
  private handlers: Record<string, Array<(d?: unknown) => void>> = {}
  on(event: string, f: (d?: unknown) => void) {
    ;(this.handlers[event] ??= []).push(f)
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close() {
    if (this.closed) return
    this.closed = true
    for (const f of this.handlers.close ?? []) f()
  }
  say(msg: Record<string, unknown>) {
    for (const f of this.handlers.message ?? []) f(JSON.stringify(msg))
  }
}
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))
/**
 * Waits for what the relay does once a call names itself. That starts with reading the database, which on a
 * busy machine (files running side by side) takes longer than any fixed pause, so the tests wait for the
 * outcome itself. Five seconds is far past any real wait, and a test that gets there fails saying so.
 */
async function until(done: () => unknown, what: string) {
  const by = Date.now() + 5000
  while (!done()) {
    if (Date.now() > by) throw new Error(`waited five seconds for ${what}`)
    await tick(5)
  }
}

/** The provider opens the audio stream for a call and names it; returns both ends. */
async function stream(id: string, params: Record<string, string> = {}) {
  const phone = new FakePhone()
  const before = FakeModel.open.length
  const over = relay(phone, (url) => new FakeModel(url) as unknown as WebSocket)
  phone.say({ event: 'connected' })
  phone.say({ event: 'start', start: { streamSid: 'MZ1', customParameters: { ...(id ? { call: id } : {}), ...params } } })
  await until(() => FakeModel.open.length > before || phone.closed, 'the stream to be put through to the voice model or refused')
  const model = FakeModel.open.length > before ? FakeModel.open.at(-1)! : undefined
  model?.ready()
  return { phone, model, over }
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
  webrtc = []
  hungUp = []
  mayCall = new Set()
  permissionChecks = []
  always = new Set()
  mayNotAsk = new Set()
  asked = []
  FakeModel.open = []
  globalThis.WebSocket = FakeModel as unknown as typeof WebSocket
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    if (url.startsWith(base)) return realFetch(input, init)
    if (url.startsWith('https://api.twilio.com/') && url.endsWith('/Calls.json')) {
      dialed.push(Object.fromEntries(new URLSearchParams(String(init.body))))
      return new Response('{"sid":"CAtest"}', { status: 201 })
    }
    if (url.startsWith('https://graph.facebook.com/') && url.includes('/call_permissions?user_wa_id=')) {
      const who = url.split('user_wa_id=')[1]!
      permissionChecks.push(who)
      return new Response(JSON.stringify({ permission: { status: always.has(who) ? 'permanent' : mayCall.has(who) ? 'temporary' : 'no_permission' }, actions: [{ action_name: 'start_call', can_perform_action: mayCall.has(who) || always.has(who) }, { action_name: 'send_call_permission_request', can_perform_action: !mayNotAsk.has(who) }] }), { status: 200 })
    }
    if (url.startsWith('https://graph.facebook.com/') && url.endsWith('/messages')) {
      const b = JSON.parse(String(init.body))
      asked.push({ to: b.to, type: b.interactive?.type, text: b.interactive?.body?.text })
      return new Response(JSON.stringify({ messages: [{ id: `wamid.P${asked.length}` }] }), { status: 200 })
    }
    if (/^https:\/\/api\.openai\.com\/v1\/realtime\/calls\/[^/]+\/hangup$/.test(url)) {
      hungUp.push(url.split('/').at(-2)!)
      return new Response('', { status: 200 })
    }
    if (url === 'https://api.openai.com/v1/realtime/calls') {
      webrtc.push({ sdp: String((init.body as FormData).get('sdp')), session: JSON.parse(String((init.body as FormData).get('session'))) })
      return new Response('v=0 ANSWER', { status: 201, headers: { location: '/v1/realtime/calls/rtc_42' } })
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
const callId = (xml: string) => xml.match(/<Parameter name="call" value="([^"]+)"/)?.[1] ?? ''
const tool = async (u: Awaited<ReturnType<typeof person>>, name: string) => (await allMainTools(u, { ended: false, sent: 0, origin: 'reply' })).find((x) => x.name === name)!

test('someone with an account who phones the number has their audio streamed to us; a forged request is refused', opts, async () => {
  const u = await person('+12025550191')
  const r = await ring('+12025550191')
  const wss = config.publicUrl.replace(/^http/, 'ws').replace(/\/$/, '')
  assert.match(r.xml, new RegExp(`^<Response><Connect><Stream url="${wss}/api/voice/stream"><Parameter name="call" value="[0-9a-f-]{36}"/></Stream></Connect></Response>$`))
  assert.doesNotMatch(r.xml, /2025550191/, 'the caller number is not what identifies the call')
  assert.deepEqual(await q(`SELECT user_id, medium, direction, peer, status FROM calls`), [{ user_id: u.id, medium: 'pstn', direction: 'in', peer: '+12025550191', status: 'ringing' }])
  assert.equal((await ring('+12025550191', {}, false)).status, 401)
  assert.equal((await q(`SELECT 1 FROM calls`)).length, 1, 'the forged request recorded nothing')
})

test('a caller without an account is told where to start and is not put through', opts, async () => {
  const r = await ring('+12025550192')
  assert.match(r.xml, /<Say>This number is for people who use Impulse\./)
  assert.match(r.xml, /<Hangup\/>/)
  assert.doesNotMatch(r.xml, /<Stream/)
  assert.equal((await q(`SELECT 1 FROM calls`)).length, 0)
  const waiting = await users.create('+12025550193', { status: 'waitlist', agentEmail: 'c0193@mail.impulse.you' })
  assert.doesNotMatch((await ring(waiting.phone)).xml, /<Stream/, 'nor is someone still waiting for access')
})

test('calls from numbers without an account are answered only so often; past that a phone call is turned away and a WhatsApp call still answered', opts, async () => {
  const SAY = /<Say>This number is for people who use Impulse\./
  const BUSY = '<Response><Reject reason="busy"/></Response>'
  process.env.IMPULSE_STRANGER_CALLS_PER_DAY = '3' // a total across all unknown numbers is off unless set
  // One unknown number: twice a day.
  assert.match((await ring('+12025550301')).xml, SAY)
  assert.match((await ring('+12025550301')).xml, SAY)
  assert.equal((await ring('+12025550301')).xml, BUSY)
  // Many unknown numbers: the total for the day, when one is set.
  assert.match((await ring('+12025550302')).xml, SAY)
  assert.equal((await ring('+12025550303')).xml, BUSY, 'the day\'s total (two answered above, and this third) is reached')
  // WhatsApp counts calls a business does not pick up, so those are always answered.
  process.env.TWILIO_WA_SIP_DOMAIN_SID = 'SDtest'
  const sip = { SipDomainSid: 'SDtest', SipDomain: 'impulse-wa.sip.twilio.com' }
  for (let i = 0; i < 3; i++) assert.match((await ring('sip:+919800009301@wa.meta.vc', sip)).xml, SAY)
  // Someone with an account is not affected by any of it.
  await person('+12025550304')
  assert.match((await ring('+12025550304')).xml, /<Stream/)
})

test('a flood of call-audio connections that never name a call is refused past a ceiling; real calls still connect', opts, async () => {
  const { unclaimedNow } = await import('../src/voice/calls.ts')
  process.env.IMPULSE_UNCLAIMED_SOCKETS = '3'
  const base0 = unclaimedNow()
  const idle = Array.from({ length: 5 }, () => { const p = new FakePhone(); void relay(p, (url) => new FakeModel(url) as unknown as WebSocket); return p })
  assert.deepEqual(idle.map((p) => p.closed), [false, false, false, true, true], 'the fourth and fifth are closed at once')
  assert.equal(unclaimedNow(), base0 + 3)
  // One of them turns out to be a real call: it names itself and no longer counts, so another may connect.
  await person('+12025550305')
  const id = callId((await ring('+12025550305', { StirVerstat: 'TN-Validation-Passed-A' })).xml)
  idle[0]!.say({ event: 'start', start: { streamSid: 'MZ7', customParameters: { call: id } } })
  await tick()
  assert.equal(unclaimedNow(), base0 + 2)
  const next = new FakePhone()
  void relay(next, (url) => new FakeModel(url) as unknown as WebSocket)
  assert.equal(next.closed, false)
  for (const p of [...idle, next]) p.close()
  assert.equal(unclaimedNow(), base0)
})

test('one person can only ring Impulse so many times a day', opts, async () => {
  await person('+12025550194')
  process.env.IMPULSE_CALLS_IN_PER_PERSON_PER_DAY = '2'
  assert.match((await ring('+12025550194')).xml, /<Stream/)
  assert.match((await ring('+12025550194')).xml, /<Stream/)
  assert.equal((await ring('+12025550194')).xml, '<Response><Reject reason="busy"/></Response>')
  // On WhatsApp the call is answered with a sentence instead: WhatsApp counts unanswered calls against the
  // number and hides its call button when there are too many.
  process.env.TWILIO_WA_SIP_DOMAIN_SID = 'SDtest'
  await person('+919800000184')
  const sip = { SipDomainSid: 'SDtest', SipDomain: 'impulse-wa.sip.twilio.com' }
  assert.match((await ring('sip:+919800000184@wa.meta.vc', sip)).xml, /<Stream/)
  assert.match((await ring('sip:+919800000184@wa.meta.vc', sip)).xml, /<Stream/)
  assert.equal((await ring('sip:+919800000184@wa.meta.vc', sip)).xml, "<Response><Say>You have reached today's limit of calls with Impulse. You can still message me.</Say><Hangup/></Response>")
})

test('an audio stream is answered only for a call we put through ourselves, and only once', opts, async () => {
  await person('+12025550195')
  const id = callId((await ring('+12025550195')).xml)
  const first = await stream(id)
  assert.ok(first.model, 'connected to the voice model')
  assert.match(first.model!.url, /^wss:\/\/api\.openai\.com\/v1\/realtime\?model=/)
  assert.equal((await q<{ status: string }>(`SELECT status FROM calls WHERE id = $1`, [id]))[0]!.status, 'connected')
  const second = await stream(id)
  assert.deepEqual([second.model, second.phone.closed], [undefined, true], 'the same call cannot be claimed a second time')
  const unknown = await stream('00000000-0000-4000-8000-000000000000')
  assert.deepEqual([unknown.model, unknown.phone.closed], [undefined, true])
})

test('a stream that names no call, or tries to name a person, gets nothing', opts, async () => {
  await person('+12025550196')
  for (const params of [{ from: '+12025550196' }, { call: "' OR 1=1 --" }, { call: '../../etc/passwd' }] as Array<Record<string, string>>) {
    const s = await stream('', params)
    assert.deepEqual([s.model, s.phone.closed], [undefined, true], JSON.stringify(params))
  }
  assert.equal((await q(`SELECT 1 FROM calls`)).length, 0)
})

test('a call that rang long ago can no longer be claimed', opts, async () => {
  await person('+12025550197')
  const id = callId((await ring('+12025550197')).xml)
  await q(`UPDATE calls SET started_at = now() - interval '10 minutes' WHERE id = $1`, [id])
  const s = await stream(id)
  assert.deepEqual([s.model, s.phone.closed], [undefined, true])
})

test('the call is set up as phone audio, Impulse speaks first, and sound passes both ways untouched', opts, async () => {
  await person('+12025550118')
  const { phone, model } = await stream(callId((await ring('+12025550118')).xml))
  assert.deepEqual(model!.sent.map((x) => x.type), ['session.update', 'response.create'], 'it greets the caller without waiting')
  const audio = model!.session.audio
  assert.deepEqual([audio.input.format, audio.output.format, audio.input.turn_detection], [{ type: 'audio/pcmu' }, { type: 'audio/pcmu' }, { type: 'server_vad' }])
  assert.ok(audio.output.voice && audio.input.transcription, 'the voice and the transcript are still asked for')
  phone.say({ event: 'media', media: { payload: 'AAAA' } })
  assert.deepEqual(model!.sent.at(-1), { type: 'input_audio_buffer.append', audio: 'AAAA' })
  await model!.emit({ type: 'response.output_audio.delta', delta: 'BBBB' })
  assert.deepEqual(phone.sent.at(-1), { event: 'media', streamSid: 'MZ1', media: { payload: 'BBBB' } })
  await model!.emit({ type: 'input_audio_buffer.speech_started' })
  assert.deepEqual(phone.sent.at(-1), { event: 'clear', streamSid: 'MZ1' }, 'when the caller talks over it, queued speech is dropped')
})

test('sound that arrives before the voice model is connected is not sent to it', opts, async () => {
  await person('+12025550119')
  const id = callId((await ring('+12025550119')).xml)
  const phone = new FakePhone()
  const before = FakeModel.open.length
  void relay(phone, (url) => new FakeModel(url) as unknown as WebSocket)
  phone.say({ event: 'start', start: { streamSid: 'MZ2', customParameters: { call: id } } })
  phone.say({ event: 'media', media: { payload: 'EARLY' } })
  await until(() => FakeModel.open.length > before, 'the voice model to be called')
  const model = FakeModel.open.at(-1) as FakeModel
  phone.say({ event: 'media', media: { payload: 'EARLY2' } })
  assert.equal(model.sent.length, 0, 'nothing reaches the voice model before it is ready')
  model.ready()
  phone.say({ event: 'media', media: { payload: 'NOW' } })
  assert.deepEqual(model.sent.filter((x) => x.type === 'input_audio_buffer.append'), [{ type: 'input_audio_buffer.append', audio: 'NOW' }])
})

test('on a call Impulse is told what it can do, so it does not deny its own abilities', opts, async () => {
  await person('+12025550123')
  const { model } = await stream(callId((await ring('+12025550123')).xml))
  const told = model!.session.instructions
  assert.match(told, /phones them itself when something is urgent/)
  assert.match(told, /in the Impulse app/)
  assert.match(told, /not from an app store/)
  assert.match(told, /Impulse never rings them in the app/)
  assert.match(told, /Never tell them it cannot do something unless that is stated here/)
  assert.match(told, /always asks before spending their money/)
})

test('a caller the phone network cannot vouch for gets no private details: no lookup, and told to text instead', opts, async () => {
  await person('+12025550198')
  const plain = (await stream(callId((await ring('+12025550198')).xml))).model!
  assert.deepEqual(plain.session.tools.map((t) => t.name), ['hand_off'])
  assert.match(plain.session.instructions, /caller ID could not be verified/)
  assert.match(plain.session.instructions, /Never say anything private aloud/)
  await plain.emit({ type: 'response.function_call_arguments.done', call_id: 'f1', name: 'lookup', arguments: '{"question":"where am I staying tonight?"}' })
  assert.match(plain.sent.find((x) => x.type === 'conversation.item.create').item.output, /Not available on this call/)
  const vouched = (await stream(callId((await ring('+12025550198', { StirVerstat: 'TN-Validation-Passed-A' })).xml))).model!
  assert.deepEqual(vouched.session.tools.map((t) => t.name).sort(), ['hand_off', 'lookup'], 'a vouched-for caller has both')
  assert.doesNotMatch(vouched.session.instructions, /could not be verified/)
  const partial = (await stream(callId((await ring('+12025550198', { StirVerstat: 'TN-Validation-Passed-C' })).xml))).model!
  assert.deepEqual(partial.session.tools.map((t) => t.name), ['hand_off'], 'partial attestation is not enough')
})

test('what the person asks for on a call lands in their chat as a request, and the call is kept with what was said', opts, async () => {
  const u = await person('+12025550199')
  const id = callId((await ring('+12025550199', { StirVerstat: 'TN-Validation-Passed-A' })).xml)
  const { phone, model, over } = await stream(id)
  const before = model!.sent.length
  await model!.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Book me a table at Saffron for eight.' })
  await model!.emit({ type: 'response.function_call_arguments.done', call_id: 'f1', name: 'hand_off', arguments: '{"request":"Book a table at Saffron at 8pm"}' })
  await model!.emit({ type: 'response.function_call_arguments.done', call_id: 'f1', name: 'hand_off', arguments: '{"request":"Book a table at Saffron at 8pm"}' })
  await model!.emit({ type: 'response.output_audio_transcript.done', transcript: 'On it. I will text you when it is booked.' })
  assert.deepEqual(model!.sent.slice(before).map((s) => s.type), ['conversation.item.create', 'response.create'], 'a repeated tool event runs once')
  const evs = await events.take(u.id)
  assert.deepEqual(evs.map((e) => [e.kind, (e.payload as { channel: string }).channel, (e.payload as { text: string }).text]), [['message', 'call', '(said on a phone call) Book a table at Saffron at 8pm']])
  phone.say({ event: 'stop' })
  await over
  assert.equal(model!.closed, true, 'hanging up closes the voice model connection')
  const [c] = await q<{ status: string; summary: string; ended: boolean }>(`SELECT status, summary, ended_at IS NOT NULL AS ended FROM calls WHERE id = $1`, [id])
  assert.deepEqual([c!.status, c!.ended], ['ended', true])
  assert.equal(c!.summary, 'Them: Book me a table at Saffron for eight.\nImpulse: On it. I will text you when it is booked.')
})

test('Concierge: Impulse phones a business for anyone, says it is an AI assistant, and reports the outcome as a finished task', opts, async () => {
  const u = await person('+12025550111', 'Sam Rao')
  process.env.IMPULSE_CALL_GOODBYE_MS = '20'
  const out = String(await (await tool(u, 'call_business')).run({ phone: '+14155550123', purpose: 'Book a room for two on 5 December', details: 'One night, up to $200, name Sam Rao', reply_to: 'm7' }))
  assert.match(out, /Calling now \(call [0-9a-f-]{36}\)/)
  assert.equal(dialed.length, 1)
  assert.deepEqual([dialed[0]!.To, dialed[0]!.From, dialed[0]!.TimeLimit], ['+14155550123', config.twilio.from, '900'], 'the provider hangs up at the 15-minute ceiling too')
  const id = callId(dialed[0]!.Twiml!)
  assert.deepEqual(await q(`SELECT direction, peer, status FROM calls WHERE id = $1`, [id]), [{ direction: 'out', peer: '+14155550123', status: 'dialing' }])
  const { phone, model, over } = await stream(id)
  assert.deepEqual(model!.sent.map((x) => x.type), ['session.update'], 'it waits for whoever answers to speak first')
  assert.match(model!.session.instructions, /You are an AI assistant calling a business on behalf of Sam Rao\. Say so at the start/)
  assert.match(model!.session.instructions, /Goal: Book a room for two on 5 December/)
  assert.match(model!.session.instructions, /Never give card numbers/)
  // On OpenAI's engine the default voice is marin, a woman's, and the instructions say so.
  assert.equal(model!.session.audio.output.voice, 'marin')
  assert.match(model!.session.instructions, /\n- Your voice on this call is a woman's\./)
  assert.deepEqual(model!.session.tools.map((t) => t.name), ['end_call'], 'on a call to a business it cannot look anything up or take new work')
  await model!.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Hotel Sunrise, how can I help?' })
  await model!.emit({ type: 'response.function_call_arguments.done', call_id: 'e1', name: 'end_call', arguments: '{"success":true,"summary":"Booked a double room for 5 Dec at $180, confirmation HS-4471, spoke to Priya."}' })
  assert.equal(phone.closed, false, 'the goodbye is still being said')
  await over
  assert.equal(phone.closed, true, 'then Impulse hangs up')
  const done = await events.take(u.id)
  assert.deepEqual(done.map((e) => e.kind), ['task_done'])
  assert.deepEqual([(done[0]!.payload as { title: string }).title, (done[0]!.payload as { result: string }).result, (done[0]!.payload as { replyTo: string }).replyTo], ['Call: Book a room for two on 5 December', 'Booked a double room for 5 Dec at $180, confirmation HS-4471, spoke to Priya.', 'm7'])
  assert.equal((await q<{ status: string }>(`SELECT status FROM calls WHERE id = $1`, [id]))[0]!.status, 'done')
})

test('a Concierge call that ends with nothing agreed is reported as not done', opts, async () => {
  const u = await person('+12025550112')
  await (await tool(u, 'call_business')).run({ phone: '+14155550124', purpose: 'Book a table', details: '2 people, 8pm' })
  const { phone, over } = await stream(callId(dialed[0]!.Twiml!))
  phone.close()
  await over
  const evs = await events.take(u.id)
  assert.deepEqual(evs.map((e) => [e.kind, (e.payload as { error: string }).error]), [['task_failed', 'The call ended before an outcome was reached.']])
})

/** The phone provider reports how a call it placed ended, signed as it signs, to the address the call named. */
async function callStatus(callbackUrl: string, form: Record<string, string>, sign = true) {
  const sig = createHmac('sha1', config.twilio.token!).update(callbackUrl + Object.keys(form).sort().map((k) => k + form[k]).join('')).digest('base64')
  const r = await realFetch(base + new URL(callbackUrl).pathname, { method: 'POST', body: new URLSearchParams(form), headers: { 'x-twilio-signature': sign ? sig : 'forged', 'content-type': 'application/x-www-form-urlencoded' } })
  return r.status
}

test('a Concierge call the business never answers is reported, once, and a forged report is refused', opts, async () => {
  const u = await person('+12025550161')
  await (await tool(u, 'call_business')).run({ phone: '+14155550161', purpose: 'Book a table', details: '2 people, 8pm', reply_to: 'm9' })
  const id = callId(dialed[0]!.Twiml!)
  const url = `${config.publicUrl.replace(/\/$/, '')}/api/webhooks/twilio/call-status/${id}`
  assert.equal(dialed[0]!.StatusCallback, url, 'the provider is asked to say how the call ended')
  assert.equal(await callStatus(url, { CallSid: 'CA9', CallStatus: 'no-answer' }, false), 401)
  assert.equal(await callStatus(url.replace(id, '00000000-0000-0000-0000-000000000000'), { CallSid: 'CA9', CallStatus: 'no-answer' }), 200, 'a call that is not ours is answered and ignored')
  assert.deepEqual(await events.take(u.id), [])
  assert.equal(await callStatus(url, { CallSid: 'CA9', CallStatus: 'no-answer' }), 200)
  const evs = await events.take(u.id)
  assert.deepEqual(evs.map((e) => [e.kind, (e.payload as { title: string }).title, (e.payload as { error: string }).error, (e.payload as { replyTo: string }).replyTo]), [['task_failed', 'Call: Book a table', 'Nobody answered the call.', 'm9']])
  assert.deepEqual(await q(`SELECT status, ended_at IS NOT NULL AS ended FROM calls WHERE id = $1`, [id]), [{ status: 'unanswered', ended: true }])
  // The provider retries a report it thinks was lost: it is not told twice, and the stream can no longer claim it.
  assert.equal(await callStatus(url, { CallSid: 'CA9', CallStatus: 'no-answer' }), 200)
  assert.deepEqual(await events.take(u.id), [])
  const late = await stream(id)
  assert.equal(late.model, undefined)
})

test('an urgent call to the person that goes unanswered is reported, so Impulse can text them instead', opts, async () => {
  const u = await person('+12025550162')
  await (await tool(u, 'call_person')).run({ reason: 'Your 7:40 flight was cancelled' })
  const id = callId(dialed[0]!.Twiml!)
  for (const [status, said] of [['busy', 'The line was busy.'], ['failed', 'The call could not be connected.'], ['completed', 'The call ended before it connected.']] as const) {
    await q(`UPDATE calls SET status = 'dialing' WHERE id = $1`, [id])
    assert.equal(await callStatus(dialed[0]!.StatusCallback!, { CallSid: 'CA8', CallStatus: status }), 200)
    const evs = await events.take(u.id)
    assert.deepEqual(evs.map((e) => [e.kind, (e.payload as { title: string }).title, (e.payload as { error: string }).error]), [['task_failed', 'Urgent call to them: Your 7:40 flight was cancelled', said]], status)
  }
  // A call that connected and ended is its own business: the report of its end changes nothing.
  await q(`UPDATE calls SET status = 'ended' WHERE id = $1`, [id])
  assert.equal(await callStatus(dialed[0]!.StatusCallback!, { CallSid: 'CA8', CallStatus: 'completed' }), 200)
  assert.deepEqual(await events.take(u.id), [])
  assert.equal((await q<{ status: string }>(`SELECT status FROM calls WHERE id = $1`, [id]))[0]!.status, 'ended')
})

test('a WhatsApp call reported unanswered still counts as unanswered, so the permission to call is never risked', opts, async () => {
  process.env.IMPULSE_CALL_OVER_WHATSAPP = '1'
  const { whatsappRingAllowed } = await import('../src/voice/calls.ts')
  const u = await onWhatsApp('+919800000479')
  mayCall.add('919800000479')
  await (await tool(u, 'call_person')).run({ reason: 'urgent' })
  assert.match(dialed[0]!.To!, /^sip:/)
  assert.equal(await callStatus(dialed[0]!.StatusCallback!, { CallSid: 'CA7', CallStatus: 'no-answer' }), 200)
  assert.equal(await whatsappRingAllowed(u.id), false)
})

test('a Concierge call the provider refuses to place is recorded as failed, not left dialing', opts, async () => {
  const u = await person('+12025550163')
  const stub = globalThis.fetch
  globalThis.fetch = (async (input: any, init?: any) => (String(input).endsWith('/Calls.json') ? new Response('{"code":21215}', { status: 400 }) : stub(input, init))) as typeof fetch
  await assert.rejects((await tool(u, 'call_business')).run({ phone: '+14155550163', purpose: 'Book', details: 'x' }), /Twilio call 400/)
  assert.deepEqual(await q(`SELECT status FROM calls WHERE user_id = $1`, [u.id]), [{ status: 'failed' }])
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
  process.env.IMPULSE_CALLS_PER_DAY = '2' // a total across everyone is off unless set
  const call = await tool(u, 'call_business')
  const go = () => call.run({ phone: '+14155550125', purpose: 'Book a table', details: '2 people' })
  await go()
  await go()
  await assert.rejects(go(), /No call was placed: they have reached today's limit of 2 calls/)
  assert.equal(dialed.length, 2)
  const other = await person('+12025550115')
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

test('Impulse can phone the person for something urgent, in any country it dials, and says why once they have said hello', opts, async () => {
  const india = await person('+919800000123')
  assert.match(String(await (await tool(india, 'call_person')).run({ reason: 'Your 7:40 flight was cancelled' })), /Calling them/)
  assert.equal(dialed[0]!.To, '+919800000123')
  const { model } = await stream(callId(dialed[0]!.Twiml!))
  assert.match(model!.session.instructions, /You called them because: Your 7:40 flight was cancelled\. They have just picked up\. As soon as they have said hello, tell them why you called.*call-screening assistant.*When they come on the line, always say why you called/)
  assert.deepEqual(model!.session.tools.map((t) => t.name).sort(), ['hand_off', 'lookup'], 'a call Impulse placed to their own number is trusted')
  assert.deepEqual(model!.sent.map((x) => x.type), ['session.update'], 'it does not talk over the moment the line connects')
  const france = await person('+33612345678')
  assert.match(String(await (await tool(france, 'call_person')).run({ reason: 'urgent' })), /can't phone them yet/)
  assert.equal(dialed.length, 1)
})

test('Impulse speaks English in the accent of the person\'s country, and of the business it rings', opts, async () => {
  const { accentFor, voiceNoteStyle } = await import('../src/voice/accent.ts')
  assert.equal(accentFor('IN'), 'a North Indian')
  assert.equal(accentFor('gb'), 'a British')
  assert.equal(accentFor(null, '+919800000140'), 'a North Indian', 'worked out from the number when the country is not known')
  assert.equal(accentFor('CA', '+14165550140'), 'a Canadian', 'the country they gave comes before the dial code')
  assert.equal(accentFor(null, '+33612345678'), undefined, 'no guess where English has no local accent we know')
  // A voice note with no style asked for: the accent is for English only, so a Hindi note is not spoken like an American.
  assert.match(voiceNoteStyle('IN')!, /^If the words are English, speak them with a North Indian accent, as a well-spoken person from Delhi does\. Otherwise speak the language as its own speakers do\.$/)
  assert.equal(voiceNoteStyle(null, '+33612345678'), undefined)

  // A person in India hears Indian English, when they call and when Impulse calls them.
  const india = await person('+919800000141')
  await q(`update users set country = 'IN' where id = $1`, [india.id])
  const inbound = await stream(callId((await ring('+919800000141')).xml))
  assert.match(inbound.model!.session.instructions, /When you speak English, speak it with a North Indian accent, the way a well-spoken person from Delhi does/)
  await (await tool(india, 'call_person')).run({ reason: 'Your flight leaves at 7:40' })
  assert.match((await stream(callId(dialed.at(-1)!.Twiml!))).model!.session.instructions, /speak it with a North Indian accent/)

  // A person in the US hears American English, unless a standing instruction of theirs says otherwise.
  const us = await person('+12025550142')
  await memory.add(us.id, 'rule', 'Speak to me in a British accent on calls')
  const theirs = (await stream(callId((await ring('+12025550142', { StirVerstat: 'TN-Validation-Passed-A' })).xml))).model!.session.instructions
  assert.match(theirs, /speak it with an American accent/)
  assert.match(theirs, /Their standing instructions, which come before the defaults above: Speak to me in a British accent on calls/)
  // A caller the network does not vouch for could be anyone: their instructions are private and stay out.
  const unknown = (await stream(callId((await ring('+12025550142')).xml))).model!.session.instructions
  assert.match(unknown, /speak it with an American accent/)
  assert.doesNotMatch(unknown, /standing instructions|British/)

  // Ringing a business, Impulse sounds local to the business, whoever it is calling for.
  await (await tool(us, 'call_business')).run({ phone: '+912265550143', purpose: 'Book a table', details: '2 people, 8pm' })
  const biz = (await stream(callId(dialed.at(-1)!.Twiml!))).model!.session.instructions
  assert.match(biz, /speak it with a North Indian accent/)
  assert.doesNotMatch(biz, /standing instructions/, 'the person\'s private instructions are not carried into a call with a business')
})

test('on a call with them, Impulse speaks in the voice and accent the person chose in Settings', opts, async () => {
  process.env.IMPULSE_VOICE_ENGINE = 'gemini'
  process.env.IMPULSE_GEMINI_PROJECT = 'impulse-test'
  const u = await person('+919800000151')
  await q(`update users set country = 'IN', proactive = '{"voice":{"id":"kore","accent":"British"}}'::jsonb where id = $1`, [u.id])
  const id = callId((await ring('+919800000151', { StirVerstat: 'TN-Validation-Passed-A' })).xml)
  const phone = new FakePhone()
  let gemini: FakeModel | undefined
  const over = relay(phone, (url) => new FakeModel(url) as unknown as WebSocket, async () => (gemini = new FakeModel('gemini')) as unknown as WebSocket)
  phone.say({ event: 'start', start: { streamSid: 'MZ8', customParameters: { call: id } } })
  await until(() => gemini?.listening, 'Gemini Live to be called')
  gemini!.ready()
  const setup = gemini!.sent[0].setup
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore', 'their chosen voice, not the call voice')
  const text = setup.systemInstruction.parts[0].text
  assert.match(text, /speak it with a British accent/, 'their chosen accent, not the one where they live')
  assert.doesNotMatch(text, /North Indian/)
  assert.match(text, /\n- Your voice on this call is a woman's\./, 'Kore is a woman\'s voice, so the call speaks of itself as a woman')
  phone.say({ event: 'stop' })
  await over
})

test('a call with the person agrees with their chat and voice notes on who Impulse is, and a call to a business keeps the call voice', opts, async () => {
  // Impulse is settled as a man by hand, and the person picked Kore, a woman's voice: with them it is a woman.
  process.env.IMPULSE_VOICE_GENDER = 'male'
  process.env.IMPULSE_CALL_GOODBYE_MS = '20'
  const u = await person('+12025550152', 'Asha Rao')
  await q(`update users set proactive = '{"voice":{"id":"kore"}}'::jsonb where id = $1`, [u.id])
  // On OpenAI's engine: a woman's voice that matches Kore, and words that match it.
  const mine = await stream(callId((await ring('+12025550152', { StirVerstat: 'TN-Validation-Passed-A' })).xml))
  assert.equal(mine.model!.session.audio.output.voice, 'marin')
  assert.match(mine.model!.session.instructions, /\n- Your voice on this call is a woman's\. Wherever a language marks the speaker's own gender, speak of yourself as a woman: in Hindi "main bhej dungi"/)
  mine.phone.say({ event: 'stop' })
  await mine.over
  // On Gemini Live: Kore itself, and the same words.
  process.env.IMPULSE_VOICE_ENGINE = 'gemini'
  process.env.IMPULSE_GEMINI_PROJECT = 'impulse-test'
  const id = callId((await ring('+12025550152', { StirVerstat: 'TN-Validation-Passed-A' })).xml)
  const phone = new FakePhone()
  let gemini: FakeModel | undefined
  const over = relay(phone, (url) => new FakeModel(url) as unknown as WebSocket, async () => (gemini = new FakeModel('gemini')) as unknown as WebSocket)
  phone.say({ event: 'start', start: { streamSid: 'MZ7', customParameters: { call: id } } })
  await until(() => gemini?.listening, 'Gemini Live to be called')
  gemini!.ready()
  const setup = gemini!.sent[0].setup
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore')
  assert.match(setup.systemInstruction.parts[0].text, /\n- Your voice on this call is a woman's\./)
  assert.doesNotMatch(setup.systemInstruction.parts[0].text, /speak of yourself as a man/)
  phone.say({ event: 'stop' })
  await over
  // A business she has Impulse ring hears the call voice, a man's, and Impulse speaks of itself as one.
  delete process.env.IMPULSE_VOICE_ENGINE
  await (await tool(u, 'call_business')).run({ phone: '+14155550152', purpose: 'Book a table', details: '2 people, 8pm' })
  const biz = await stream(callId(dialed.at(-1)!.Twiml!))
  assert.equal(biz.model!.session.audio.output.voice, 'cedar')
  assert.match(biz.model!.session.instructions, /\n- Your voice on this call is a man's\./)
  biz.phone.say({ event: 'stop' })
  await biz.over
})

test('on Gemini Live a call speaks Indian English, hears the caller, runs its tools and keeps the transcript', opts, async () => {
  process.env.IMPULSE_VOICE_ENGINE = 'gemini'
  process.env.IMPULSE_GEMINI_PROJECT = 'impulse-test'
  const u = await person('+919800000150')
  await q(`update users set country = 'IN' where id = $1`, [u.id])
  const id = callId((await ring('+919800000150', { StirVerstat: 'TN-Validation-Passed-A' })).xml)
  const phone = new FakePhone()
  let gemini: FakeModel | undefined
  const over = relay(phone, (url) => new FakeModel(url) as unknown as WebSocket, async () => (gemini = new FakeModel('gemini')) as unknown as WebSocket)
  phone.say({ event: 'start', start: { streamSid: 'MZ9', customParameters: { call: id } } })
  await until(() => gemini?.listening, 'Gemini Live to be called')
  gemini!.ready()
  const setup = gemini!.sent[0].setup
  assert.equal(setup.model, 'projects/impulse-test/locations/us-central1/publishers/google/models/gemini-3.8-live')
  assert.deepEqual(setup.generationConfig.speechConfig, { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Charon' } }, languageCode: 'en-IN' })
  assert.match(setup.systemInstruction.parts[0].text, /speak it with a North Indian accent/)
  // Charon is a man's voice, so the call is told to speak of itself as a man (R12.7).
  assert.match(setup.systemInstruction.parts[0].text, /\n- Your voice on this call is a man's\. Wherever a language marks the speaker's own gender, speak of yourself as a man/)
  assert.deepEqual(setup.tools[0].functionDeclarations.map((t: { name: string }) => t.name).sort(), ['hand_off', 'lookup'])
  assert.deepEqual(setup.inputAudioTranscription, {})
  // Audio before the session is ready is not sent; after it, phone μ-law goes in as 8 kHz PCM.
  phone.say({ event: 'media', media: { payload: Buffer.from([0xff, 0x7f]).toString('base64') } })
  assert.equal(gemini!.sent.length, 1)
  await gemini!.emit({ setupComplete: {} })
  assert.deepEqual(gemini!.sent[1], { clientContent: { turns: [{ role: 'user', parts: [{ text: '(The call has just connected. Speak first.)' }] }], turnComplete: true } }, 'they rang: Impulse answers first')
  phone.say({ event: 'media', media: { payload: Buffer.from([0xff, 0x7f, 0x00]).toString('base64') } })
  const sent = gemini!.sent.at(-1).realtimeInput.audio
  assert.equal(sent.mimeType, 'audio/pcm;rate=8000')
  assert.equal(Buffer.from(sent.data, 'base64').length, 6, 'one 16-bit sample per μ-law byte')
  // Impulse speaks: 24 kHz PCM comes back to the phone as 8 kHz μ-law, a third as many bytes as samples.
  await gemini!.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(12).toString('base64') } }] }, outputTranscription: { text: 'Hello Sam, ' } } })
  await gemini!.emit({ serverContent: { outputTranscription: { text: 'Impulse here.' }, turnComplete: true } })
  const media = phone.sent.filter((m) => m.event === 'media')
  assert.equal(media.length, 1)
  assert.equal(Buffer.from(media[0].media.payload, 'base64').length, 2)
  assert.equal(media[0].streamSid, 'MZ9')
  // They talk over Impulse: what was queued on the phone is cleared.
  await gemini!.emit({ serverContent: { interrupted: true } })
  assert.deepEqual(phone.sent.at(-1), { event: 'clear', streamSid: 'MZ9' })
  await gemini!.emit({ serverContent: { inputTranscription: { text: 'Book me a table ' } } })
  await gemini!.emit({ serverContent: { inputTranscription: { text: 'at Saffron for eight.' } } })
  await gemini!.emit({ toolCall: { functionCalls: [{ id: 'g1', name: 'hand_off', args: { request: 'Book a table at Saffron at 8pm' } }] } })
  assert.deepEqual(gemini!.sent.at(-1).toolResponse.functionResponses[0].id, 'g1')
  await gemini!.emit({ serverContent: { outputTranscription: { text: 'On it.' }, turnComplete: true } })
  const evs = await events.take(u.id)
  assert.deepEqual(evs.map((e) => (e.payload as { text: string }).text), ['(said on a phone call) Book a table at Saffron at 8pm'])
  phone.say({ event: 'stop' })
  await over
  assert.equal(gemini!.closed, true)
  const [c] = await q<{ summary: string }>(`SELECT summary FROM calls WHERE id = $1`, [id])
  assert.equal(c!.summary, 'Impulse: Hello Sam, Impulse here.\nThem: Book me a table at Saffron for eight.\nImpulse: On it.')
})

test('if Gemini Live cannot start, the call goes on with the OpenAI voice instead of staying silent', opts, async () => {
  process.env.IMPULSE_VOICE_ENGINE = 'gemini'
  await person('+12025550151')
  const id = callId((await ring('+12025550151', { StirVerstat: 'TN-Validation-Passed-A' })).xml)
  const phone = new FakePhone()
  const before = FakeModel.open.length
  const over = relay(phone, (url) => new FakeModel(url) as unknown as WebSocket, async () => { throw new Error('no Google credentials') })
  phone.say({ event: 'start', start: { streamSid: 'MZ8', customParameters: { call: id } } })
  await until(() => FakeModel.open.slice(before).some((m) => m.url.includes('api.openai.com')), 'the OpenAI voice to be called')
  const openai = FakeModel.open.slice(before).find((m) => m.url.includes('api.openai.com'))
  assert.ok(openai, 'the OpenAI voice took the call')
  openai!.ready()
  assert.equal(openai!.sent[0].type, 'session.update')
  phone.say({ event: 'stop' })
  await over
})

test('if Gemini Live connects but never finishes setting up, the call goes on with the OpenAI voice instead of a silent line', opts, async () => {
  process.env.IMPULSE_VOICE_ENGINE = 'gemini'
  process.env.IMPULSE_GEMINI_SETUP_MS = '60'
  await person('+12025550164')
  const id = callId((await ring('+12025550164', { StirVerstat: 'TN-Validation-Passed-A' })).xml)
  const phone = new FakePhone()
  let gemini: FakeModel | undefined
  const over = relay(phone, (url) => new FakeModel(url) as unknown as WebSocket, async () => (gemini = new FakeModel('gemini')) as unknown as WebSocket)
  phone.say({ event: 'start', start: { streamSid: 'MZ7', customParameters: { call: id } } })
  await until(() => gemini?.listening, 'Gemini Live to be called')
  gemini!.ready()
  // Gemini takes the setup and then says nothing.
  await until(() => FakeModel.open.some((m) => m.url.includes('api.openai.com')), 'the OpenAI voice to take over')
  assert.equal(gemini!.closed, true, 'the silent Gemini session is closed')
  const openai = FakeModel.open.find((m) => m.url.includes('api.openai.com'))!
  openai.ready()
  assert.deepEqual(openai.sent.map((x) => x.type), ['session.update', 'response.create'], 'and Impulse answers at once on the other voice')
  // A setup that comes after the switch is ignored.
  await gemini!.emit({ setupComplete: {} })
  assert.equal(gemini!.sent.length, 1)
  phone.say({ event: 'stop' })
  await over
})

test('a Gemini Live sign-in that hangs is given up on too, and its socket closed if it comes late', opts, async () => {
  process.env.IMPULSE_VOICE_ENGINE = 'gemini'
  process.env.IMPULSE_GEMINI_SETUP_MS = '60'
  await person('+12025550165')
  const id = callId((await ring('+12025550165', { StirVerstat: 'TN-Validation-Passed-A' })).xml)
  const phone = new FakePhone()
  let release!: () => void
  const late = new FakeModel('gemini-late')
  const over = relay(phone, (url) => new FakeModel(url) as unknown as WebSocket, () => new Promise((r) => (release = () => r(late as unknown as WebSocket))))
  phone.say({ event: 'start', start: { streamSid: 'MZ6', customParameters: { call: id } } })
  await until(() => FakeModel.open.some((m) => m.url.includes('api.openai.com')), 'the OpenAI voice to take over')
  release()
  await tick()
  assert.equal(late.closed, true)
  phone.say({ event: 'stop' })
  await over
})

test('on a call Impulse placed it waits for a hello, and speaks anyway if the line stays silent', opts, async () => {
  const u = await person('+12025550130')
  process.env.IMPULSE_CALL_HELLO_WAIT_MS = '60'
  const place = async () => {
    dialed = []
    await (await tool(u, 'call_person')).run({ reason: 'Your flight leaves at 7:40' })
    return stream(callId(dialed[0]!.Twiml!))
  }
  // They say hello: Impulse lets them finish (the voice model answers a speaker by itself) and does not cut in.
  const spoke = await place()
  await spoke.model!.emit({ type: 'input_audio_buffer.speech_started' })
  await tick(120)
  assert.deepEqual(spoke.model!.sent.map((x) => x.type), ['session.update'], 'no forced opening once they have spoken')
  // They pick up and say nothing: after the wait, Impulse speaks.
  const silent = await place()
  assert.deepEqual(silent.model!.sent.map((x) => x.type), ['session.update'])
  await tick(120)
  assert.deepEqual(silent.model!.sent.map((x) => x.type), ['session.update', 'response.create'])
  // A call that ends before the wait is over does not speak into a closed line.
  const gone = await place()
  gone.phone.close()
  await tick(120)
  assert.deepEqual(gone.model!.sent.map((x) => x.type), ['session.update'])
})

test('a call is ended when it reaches the time ceiling', opts, async () => {
  await person('+12025550117')
  process.env.IMPULSE_CALL_MINUTES = '0.001'
  const { phone, model, over } = await stream(callId((await ring('+12025550117')).xml))
  await over
  assert.deepEqual([phone.closed, model!.closed], [true, true])
})

test('if the voice model drops the connection, the phone call is ended too', opts, async () => {
  await person('+12025550120')
  const { phone, model, over } = await stream(callId((await ring('+12025550120')).xml))
  model!.close()
  await over
  assert.equal(phone.closed, true)
})

test('a WhatsApp call is answered with the voice model\'s own answer, and Impulse speaks first so the sound starts', opts, async () => {
  const u = await person('+12025550121')
  const accepted: string[] = []
  await onWhatsAppCall(u, 'wacid.1', 'v=0 OFFER', async (answer) => void accepted.push(answer))
  assert.deepEqual(webrtc.map((w) => w.sdp), ['v=0 OFFER'], 'WhatsApp\'s offer goes to the voice model unchanged')
  assert.deepEqual(accepted, ['v=0 ANSWER'], 'and its answer goes back to WhatsApp')
  assert.deepEqual(webrtc[0]!.session.tools.map((t) => t.name).sort(), ['hand_off', 'lookup'], 'WhatsApp vouches for the caller, so nothing is held back')
  const model = FakeModel.open.at(-1) as FakeModel
  assert.match(model.url, /call_id=rtc_42$/)
  assert.equal(model.sent.length, 0)
  model.ready()
  assert.deepEqual(model.sent, [{ type: 'response.create' }], 'it greets without waiting for the caller')
  const [c] = await q<{ medium: string; status: string; purpose: string }>(`SELECT medium, status, purpose FROM calls WHERE user_id = $1`, [u.id])
  assert.deepEqual([c!.medium, c!.status, c!.purpose], ['whatsapp', 'connected', 'wa:wacid.1 oa:rtc_42'])
})

test('if the connection that runs a WhatsApp call\'s tools drops, the call is hung up rather than left running unwatched', opts, async () => {
  const u = await person('+12025550166')
  await onWhatsAppCall(u, 'wacid.2', 'v=0 OFFER', async () => {})
  const model = FakeModel.open.at(-1) as FakeModel
  model.ready()
  model.close()
  await until(() => hungUp.length, 'the call to be hung up')
  assert.deepEqual(hungUp, ['rtc_42'])
})

test('a long call keeps how it started and how it ended, and a Concierge result keeps its outcome first', opts, async () => {
  const u = await person('+12025550167')
  const { phone, model, over } = await stream(callId((await ring('+12025550167')).xml))
  await model!.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'FIRST thing I said' })
  for (let i = 0; i < 400; i++) await model!.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: `line ${i} of a long talk about plans` })
  await model!.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'LAST thing: book it for Friday' })
  phone.say({ event: 'stop' })
  await over
  const [c] = await q<{ summary: string }>(`SELECT summary FROM calls WHERE user_id = $1`, [u.id])
  assert.ok(c!.summary.length <= 8000, `kept to 8000 characters, was ${c!.summary.length}`)
  assert.match(c!.summary, /^Them: FIRST thing I said\n/)
  assert.match(c!.summary, /\nThem: LAST thing: book it for Friday$/, 'the end, where what was agreed usually is, is kept')
  assert.match(c!.summary, /\n…\n/, 'and the cut is marked')
  // Concierge: the outcome stays at the top, and the end of the call too.
  await (await tool(u, 'call_business')).run({ phone: '+14155550167', purpose: 'Book', details: 'x' })
  const biz = await stream(callId(dialed.at(-1)!.Twiml!))
  for (let i = 0; i < 400; i++) await biz.model!.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: `line ${i} of a long hold message` })
  await biz.model!.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'BOOKED for Friday' })
  biz.phone.close()
  await biz.over
  const [b] = await q<{ summary: string }>(`SELECT summary FROM calls WHERE peer = '+14155550167'`)
  assert.ok(b!.summary.length <= 8000)
  assert.match(b!.summary, /^The call ended before an outcome was reached\.\n\n/)
  assert.match(b!.summary, /BOOKED for Friday$/)
})

test('a call counts as live until its record is written, so a stopping copy waits for it; WhatsApp calls count too', opts, async () => {
  await person('+12025550168')
  const before = liveCalls()
  const { phone, model, over } = await stream(callId((await ring('+12025550168')).xml))
  assert.ok(model)
  assert.equal(liveCalls(), before + 1)
  phone.close()
  assert.equal(liveCalls(), before + 1, 'the line has closed but what was said is still being written')
  await over
  assert.equal(liveCalls(), before)
  // A WhatsApp call is carried by the voice model, but this copy runs its tools and writes its record.
  const u = await person('+12025550169')
  await onWhatsAppCall(u, 'wacid.3', 'v=0 OFFER', async () => {})
  assert.equal(liveCalls(), before + 1)
  ;(FakeModel.open.at(-1) as FakeModel).close()
  await until(() => liveCalls() === before, 'the WhatsApp call to be written and let go')
  assert.equal((await q<{ status: string }>(`SELECT status FROM calls WHERE user_id = $1`, [u.id]))[0]!.status, 'ended')
})

test('a live call writes what has been said, and that it is still going, every half a minute', opts, async () => {
  process.env.IMPULSE_CALL_BEAT_MS = '20'
  const u = await person('+12025550170')
  const { phone, model, over } = await stream(callId((await ring('+12025550170')).xml))
  const row = async () => (await q<{ status: string; summary: string | null; ended_at: Date | null }>(`SELECT status, summary, ended_at FROM calls WHERE user_id = $1`, [u.id]))[0]!
  assert.ok((await row()).ended_at, 'connecting is its first sign of life')
  const first = (await row()).ended_at!.getTime()
  await model!.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Book the dentist for Tuesday' })
  let seen: Awaited<ReturnType<typeof row>> | undefined
  const by = Date.now() + 5000
  while (!(seen = await row()).summary && Date.now() < by) await tick(10)
  assert.deepEqual([seen.status, seen.summary], ['connected', 'Them: Book the dentist for Tuesday'], 'written while the call goes on')
  assert.ok(seen.ended_at!.getTime() >= first, 'and the sign of life moves on')
  phone.say({ event: 'stop' })
  await over
  assert.deepEqual([(await row()).status, (await row()).summary], ['ended', 'Them: Book the dentist for Tuesday'])
})

test('a call whose copy died mid-call is closed at its last sign of life, and a Concierge call is reported cut off, once', opts, async () => {
  const { closeStaleCalls } = await import('../src/voice/calls.ts')
  const u = await person('+12025550171')
  const row = (status: string, direction: string, purpose: string, beatMinutesAgo: number | null, startedMinutesAgo = 10, summary: string | null = null) =>
    q<{ id: string }>(`INSERT INTO calls (id, user_id, medium, direction, peer, purpose, status, summary, started_at, ended_at) VALUES (gen_random_uuid(), $1, 'pstn', $2, '+1', $3, $4, $5, now() - ($6::int * interval '1 minute'), now() - ($7::float * interval '1 minute')) RETURNING id`,
      [u.id, direction, purpose, status, summary, startedMinutesAgo, beatMinutesAgo]).then((r) => r[0]!.id)
  const theyRang = await row('connected', 'in', '{"verified":true}', 5, 10, 'Them: hello')
  const urgent = await row('connected', 'out', '{"person":true,"reason":"flight"}', 3)
  const concierge = await row('connected', 'out', '{"purpose":"Book a table","details":"2","replyTo":"m3"}', 4, 10, 'Them: Saffron, how can I help?\nImpulse: A table for two at eight, please.')
  const waConnecting = await q<{ id: string }>(`INSERT INTO calls (id, user_id, medium, direction, peer, status, started_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', '+1', 'connecting', now() - interval '5 minutes') RETURNING id`, [u.id]).then((r) => r[0]!.id)
  const alive = await row('connected', 'in', '{"verified":true}', 0.2)
  // Before: the dead call counted as live minutes, and the app said they were already on a call.
  assert.equal(await closeStaleCalls(), 4)
  const status = async (id: string) => (await q<{ status: string; beat: number }>(`SELECT status, extract(epoch from now() - ended_at) / 60 AS beat FROM calls WHERE id = $1`, [id]))[0]!
  assert.deepEqual([(await status(theyRang)).status, (await status(urgent)).status, (await status(concierge)).status, (await status(waConnecting)).status, (await status(alive)).status], ['ended', 'ended', 'failed', 'failed', 'connected'])
  assert.ok(Math.abs((await status(theyRang)).beat - 5) < 0.2, 'closed at its last sign of life, not at the sweep')
  const evs = await events.take(u.id)
  assert.deepEqual(evs.map((e) => [e.kind, (e.payload as { title: string }).title, (e.payload as { replyTo: string }).replyTo]), [['task_failed', 'Call: Book a table', 'm3']])
  assert.match((evs[0]!.payload as { error: string }).error, /^The call was cut off before it finished\. What was said before it dropped:\nThem: Saffron, how can I help\?\nImpulse: A table for two at eight, please\.$/)
  assert.equal(await closeStaleCalls(), 0, 'closed once')
  const { ticks } = await import('../src/ticks.ts')
  assert.equal(ticks.find((t) => t.name === 'stale-calls')?.everyMs, 60_000, 'the leading copy sweeps every minute')
  assert.deepEqual(await events.take(u.id), [])
  // Their minutes stop at the last sign of life: 5 and 7 minutes of the two closed calls with them, and the live
  // call's 10 so far (a Concierge call that did not succeed is not counted, as before).
  const used = (await callTime(u)).used
  assert.ok(Math.abs(used - 22) < 0.5, `minutes counted: ${used}`)
})

test('a Concierge call the sweep already reported is not reported again when its copy comes back to finish it', opts, async () => {
  const { closeStaleCalls } = await import('../src/voice/calls.ts')
  const u = await person('+12025550172')
  await (await tool(u, 'call_business')).run({ phone: '+14155550172', purpose: 'Book a table', details: '2 people' })
  const id = callId(dialed[0]!.Twiml!)
  const { phone, over } = await stream(id)
  await q(`UPDATE calls SET ended_at = now() - interval '5 minutes' WHERE id = $1`, [id])
  assert.equal(await closeStaleCalls(), 1)
  phone.close()
  await over
  assert.deepEqual((await events.take(u.id)).map((e) => e.kind), ['task_failed'], 'told once')
})

/** WhatsApp calling is set up, and this person has a WhatsApp number on their account. */
async function onWhatsApp(phone: string, wa = phone) {
  process.env.TWILIO_WA_SIP_DOMAIN_SID = 'SDtest'
  process.env.WHATSAPP_SIP_PASSWORD = 'Meta-Issued-Pw-1'
  process.env.WHATSAPP_DISPLAY_NUMBER = '+15551560517'
  const u = await person(phone)
  await identities.upsert(u.id, 'whatsapp', wa)
  return u
}

test('Impulse rings the person on their phone number, not on WhatsApp, even when WhatsApp would allow it', opts, async () => {
  const wa = new FakeChannel('whatsapp')
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  const u = await onWhatsApp('+919800000481')
  mayCall.add('919800000481')
  const checks = permissionChecks.length
  assert.match(String(await (await tool(u, 'call_person')).run({ reason: 'Your 7:40 flight was cancelled' })), /Calling them/)
  assert.deepEqual([dialed[0]!.To, dialed[0]!.From], ['+919800000481', config.twilio.from], 'an ordinary call from the phone number')
  assert.equal(dialed[0]!.SipAuthUsername, undefined)
  assert.equal(permissionChecks.length, checks, 'WhatsApp is not asked anything')
  assert.deepEqual(await q(`SELECT medium FROM calls WHERE id = $1`, [callId(dialed[0]!.Twiml!)]), [{ medium: 'pstn' }])
  // No request for permission to call on WhatsApp either: there is nothing to permit.
  assert.equal(await askCallPermission(u, 'whatsapp'), false)
  assert.equal(wa.sent.length, 0)
  // Someone WhatsApp could reach but the phone network (as set up) cannot: no call, said plainly.
  const france = await onWhatsApp('+33612345681')
  mayCall.add('33612345681')
  assert.match(String(await (await tool(france, 'call_person')).run({ reason: 'urgent' })), /can't phone them yet/)
  assert.equal(dialed.length, 1)
})

test('Impulse rings the person on WhatsApp when they use it and allow it, from its WhatsApp number with encrypted audio', opts, async () => {
  process.env.IMPULSE_CALL_OVER_WHATSAPP = '1' // off by default: Impulse rings the phone number
  const u = await onWhatsApp('+919800000471')
  mayCall.add('919800000471')
  assert.match(String(await (await tool(u, 'call_person')).run({ reason: 'Your 7:40 flight was cancelled' })), /Calling them/)
  assert.deepEqual(permissionChecks.at(-1), '919800000471', 'WhatsApp is asked first whether a call is allowed')
  assert.equal(dialed.length, 1)
  assert.deepEqual([dialed[0]!.To, dialed[0]!.From, dialed[0]!.SipAuthUsername, dialed[0]!.SipAuthPassword], ['sip:+919800000471@wa.meta.vc;transport=tls;secure=true', '+15551560517', '15551560517', 'Meta-Issued-Pw-1'])
  const id = callId(dialed[0]!.Twiml!)
  assert.deepEqual(await q(`SELECT medium, direction, peer, status FROM calls WHERE id = $1`, [id]), [{ medium: 'whatsapp', direction: 'out', peer: '+919800000471', status: 'dialing' }])
  const { model } = await stream(id)
  assert.match(model!.session.instructions, /You called them because: Your 7:40 flight was cancelled/)
  await model!.emit({ type: 'response.function_call_arguments.done', call_id: 'f1', name: 'hand_off', arguments: '{"request":"Rebook me"}' })
  assert.match(((await events.take(u.id))[0]!.payload as { text: string }).text, /^\(said on a WhatsApp call\) Rebook me$/)
})

test('the permission to call can never be lost to unanswered calls: after one missed call Impulse stops ringing on WhatsApp until a call connects', opts, async () => {
  process.env.IMPULSE_CALL_OVER_WHATSAPP = '1' // off by default: Impulse rings the phone number
  const { whatsappRingAllowed } = await import('../src/voice/calls.ts')
  const u = await onWhatsApp('+919800000477')
  mayCall.add('919800000477')
  const call = await tool(u, 'call_person')
  const wa = () => dialed.filter((d) => d.To!.startsWith('sip:')).length
  /** A WhatsApp call with them that connected, in the given direction, just now. */
  const connected = (direction: 'in' | 'out') => q(`INSERT INTO calls (id, user_id, medium, direction, peer, status, started_at, ended_at) VALUES (gen_random_uuid(), $1, 'whatsapp', $2, '+919800000477', 'ended', now(), now())`, [u.id, direction])
  await call.run({ reason: 'first' })
  assert.equal(wa(), 1, 'the first urgent call goes to WhatsApp')
  // Nobody picked up: the call stays as dialed. The next urgent call must not ring WhatsApp again.
  await call.run({ reason: 'second' })
  await call.run({ reason: 'third' })
  assert.equal(wa(), 1, 'no second WhatsApp call after one that went unanswered')
  assert.deepEqual(dialed.slice(1).map((d) => d.To), ['+919800000477', '+919800000477'], 'they are rung on their phone number instead')
  assert.equal(await whatsappRingAllowed(u.id), false)
  // They ring Impulse on WhatsApp: a call has connected, so WhatsApp calls are safe again.
  await connected('in')
  assert.equal(await whatsappRingAllowed(u.id), true)
  await call.run({ reason: 'fourth' })
  assert.equal(wa(), 2)
  assert.equal(await whatsappRingAllowed(u.id), false, 'and it stops again when that one is missed too')
})

test('even on the strictest reading of WhatsApp\'s rule, a fourth unanswered call in a row is never placed', opts, async () => {
  const { whatsappRingAllowed, MAX_UNANSWERED_IN_A_ROW } = await import('../src/voice/calls.ts')
  assert.equal(MAX_UNANSWERED_IN_A_ROW, 3, 'WhatsApp revokes at four')
  const u = await onWhatsApp('+919800000478')
  const row = (direction: string, status: string, minutesAgo: number) => q(`INSERT INTO calls (id, user_id, medium, direction, peer, status, started_at) VALUES (gen_random_uuid(), $1, 'whatsapp', $2, '+919800000478', $3, now() - ($4::int * interval '1 minute'))`, [u.id, direction, status, minutesAgo])
  // Three of ours went unanswered, each time after they had rung Impulse themselves in between.
  await row('out', 'dialing', 60); await row('in', 'ended', 50)
  await row('out', 'dialing', 40); await row('in', 'ended', 30)
  await row('out', 'dialing', 20); await row('in', 'ended', 10)
  assert.equal(await whatsappRingAllowed(u.id), false, 'their own calls may not count for WhatsApp, so a fourth is not risked')
  // Only a call of ours that they answer clears it for certain.
  await row('out', 'ended', 5)
  assert.equal(await whatsappRingAllowed(u.id), true)
  // A call the provider refused to place never reached WhatsApp, so it is not counted as unanswered.
  await row('out', 'failed', 4)
  assert.equal(await whatsappRingAllowed(u.id), true)
})

test('without their permission on WhatsApp, or without WhatsApp on their account, it rings their phone number instead', opts, async () => {
  const noPermission = await onWhatsApp('+919800000472')
  await (await tool(noPermission, 'call_person')).run({ reason: 'urgent' })
  assert.deepEqual([dialed[0]!.To, dialed[0]!.From, dialed[0]!.SipAuthPassword], ['+919800000472', config.twilio.from, undefined])
  const noWhatsApp = await person('+12025550124')
  await (await tool(noWhatsApp, 'call_person')).run({ reason: 'urgent' })
  assert.equal(dialed[1]!.To, '+12025550124')
  assert.deepEqual((await q<{ medium: string }>(`SELECT medium FROM calls ORDER BY started_at`)).map((c) => c.medium), ['pstn', 'pstn'])
})

test('WhatsApp reaches people in countries Impulse cannot dial by phone', opts, async () => {
  process.env.IMPULSE_CALL_OVER_WHATSAPP = '1' // off by default: Impulse rings the phone number
  const u = await onWhatsApp('+33612345679')
  assert.match(String(await (await tool(u, 'call_person')).run({ reason: 'urgent' })), /can't phone them yet/, 'not before they allow it')
  mayCall.add('33612345679')
  assert.match(String(await (await tool(u, 'call_person')).run({ reason: 'urgent' })), /Calling them/)
  assert.match(dialed[0]!.To!, /^sip:\+33612345679@wa\.meta\.vc/)
})

test('a WhatsApp call the provider will not place falls back to the phone number, and the failed attempt is recorded', opts, async () => {
  process.env.IMPULSE_CALL_OVER_WHATSAPP = '1' // off by default: Impulse rings the phone number
  const u = await onWhatsApp('+919800000473')
  mayCall.add('919800000473')
  const stub = globalThis.fetch
  globalThis.fetch = (async (input: any, init?: any) => {
    if (String(input).endsWith('/Calls.json') && String(init.body).includes('wa.meta.vc')) return new Response('{"code":21212,"message":"refused"}', { status: 400 })
    return stub(input, init)
  }) as typeof fetch
  assert.match(String(await (await tool(u, 'call_person')).run({ reason: 'urgent' })), /Calling them/)
  assert.deepEqual(dialed.map((d) => d.To), ['+919800000473'])
  // Both rows, then their order apart: the two can start within the same millisecond, the most a start time
  // holds, and ordered by it alone such a tie came back either way round.
  const rows = await q<{ medium: string; status: string; started_at: Date }>(`SELECT medium, status, started_at FROM calls ORDER BY medium DESC`)
  assert.deepEqual(rows.map(({ medium, status }) => ({ medium, status })), [{ medium: 'whatsapp', status: 'failed' }, { medium: 'pstn', status: 'dialing' }])
  assert.ok(rows[0]!.started_at <= rows[1]!.started_at, 'the WhatsApp call was tried first')
})

/** A finished call of this many minutes, this long ago. */
const hadCall = (userId: string, minutes: number, hoursAgo: number, status = 'ended') =>
  q(`INSERT INTO calls (id, user_id, medium, direction, peer, status, started_at, ended_at) VALUES (gen_random_uuid(), $1, 'pstn', 'in', '+1', $4, now() - ($3::float * interval '1 hour'), now() - ($3::float * interval '1 hour') + ($2::float * interval '1 minute'))`, [userId, minutes, hoursAgo, status])

test('calls have a daily allowance of minutes, in and out together, that resets at the person\'s midnight', opts, async () => {
  const u = await users.create('+12025550126', { status: 'active', country: 'US', timeZone: 'UTC', agentEmail: 'c0126@mail.impulse.you' })
  const noon = new Date(new Date().toISOString().slice(0, 10) + 'T12:00:00Z')
  await q(`INSERT INTO calls (id, user_id, medium, direction, peer, status, started_at, ended_at) VALUES
    (gen_random_uuid(), $1, 'pstn', 'in', '+1', 'ended', $2::timestamptz - interval '3 hours', $2::timestamptz - interval '3 hours' + interval '4 minutes'),
    (gen_random_uuid(), $1, 'whatsapp', 'out', '+1', 'done', $2::timestamptz - interval '2 hours', $2::timestamptz - interval '2 hours' + interval '2 minutes'),
    (gen_random_uuid(), $1, 'pstn', 'in', '+1', 'ended', $2::timestamptz - interval '20 hours', $2::timestamptz - interval '20 hours' + interval '25 minutes'),
    (gen_random_uuid(), $1, 'pstn', 'in', '+1', 'ringing', $2::timestamptz - interval '1 hour', NULL),
    (gen_random_uuid(), $1, 'whatsapp', 'out', '+1', 'failed', $2::timestamptz - interval '1 hour', $2::timestamptz - interval '1 hour' + interval '9 minutes')`, [u.id, noon])
  const t = await callTime(u, noon)
  assert.deepEqual([Math.round(t.used), t.allowance, Math.round(t.left), t.over], [6, 10, 4, false], 'today\'s connected calls only: not yesterday\'s, not one that never connected')
  assert.equal(t.resetsAt.toISOString(), new Date(noon.getTime() + 12 * 3600_000).toISOString(), 'at their midnight')
  process.env.IMPULSE_CALL_MINUTES_PER_DAY = '6'
  assert.equal((await callTime(u, noon)).over, true)
  delete process.env.IMPULSE_CALL_MINUTES_PER_DAY
  // A call still in progress counts for as long as it has run so far.
  await q(`INSERT INTO calls (id, user_id, medium, direction, peer, status, started_at) VALUES (gen_random_uuid(), $1, 'pstn', 'in', '+1', 'connected', $2::timestamptz - interval '3 minutes')`, [u.id, noon])
  assert.equal(Math.round((await callTime(u, noon)).used), 9)
})

test('past the calling allowance calls stop altogether until it resets: in, to a business, and to the person', opts, async () => {
  const u = await person('+12025550127')
  await hadCall(u.id, 11, 0.01) // moments ago, so it is today in the person's zone whatever the clock says
  const r = await ring('+12025550127')
  assert.match(r.xml, /^<Response><Say>You have used today's 10 minutes of calls with Impulse\. They reset at (midnight|\d\d:\d\d)\. You can still message me\.<\/Say><Hangup\/><\/Response>$/)
  await assert.rejects((await tool(u, 'call_business')).run({ phone: '+14155550127', purpose: 'Book', details: 'x' }), /No call was placed: they have used today's 10 minutes of calls, which reset at (midnight|\d\d:\d\d); message them instead/)
  await assert.rejects((await tool(u, 'call_person')).run({ reason: 'urgent' }), /they have used today's 10 minutes of calls/)
  assert.equal(dialed.length, 0, 'nothing was dialed')
  assert.equal((await q(`SELECT 1 FROM calls WHERE status IN ('ringing','dialing')`)).length, 0)
  const fresh = await person('+12025550128')
  await hadCall(fresh.id, 9, 0.01)
  assert.match((await ring('+12025550128')).xml, /<Stream /, 'someone with time left is put through')
})

test('after Impulse first answers someone on WhatsApp, it asks whether it may call them, and not again straight away', opts, async () => {
  process.env.IMPULSE_CALL_OVER_WHATSAPP = '1' // off by default: Impulse rings the phone number
  const wa = new FakeChannel('whatsapp')
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  const u = await onWhatsApp('+919800000474')
  const reply = async (body: string, id: string) => {
    await handleInbound({ id, channel: 'whatsapp', from: '+919800000474', threadId: '+919800000474', at: new Date(), kind: 'text', text: body } as never, { channel: () => wa })
    return agentTurn(u.id, new Date(), (async (o: { tools: Array<{ name: string; run: (i: Record<string, unknown>) => Promise<unknown> }> }) => {
      await o.tools.find((t) => t.name === 'send_message')!.run({ text: 'Hi! What can I do for you?' })
      return { text: '', stopReason: 'end_turn', turns: 1, usd: 0 }
    }) as never)
  }
  await reply('hello', 'p1')
  assert.deepEqual(asked, [{ to: '919800000474', type: 'call_permission_request', text: 'May I call you on WhatsApp when something is urgent, like a flight change or a reminder you asked for?' }])
  const kept = await q<{ body: string; notice: string; provider_id: string }>(`SELECT body, meta->>'notice' AS notice, provider_id FROM messages WHERE user_id = $1 AND meta->>'notice' = 'call_permission'`, [u.id])
  assert.deepEqual(kept, [{ body: asked[0]!.text, notice: 'call_permission', provider_id: 'wamid.P1' }], 'it is kept in the conversation')
  await reply('thanks', 'p2')
  assert.equal(asked.length, 1, 'not again on the next reply')
  setChannels(undefined)
})

test('until they allow calls for good it asks again: after 7 days, then 15, then every 30', opts, async () => {
  process.env.IMPULSE_CALL_OVER_WHATSAPP = '1' // off by default: Impulse rings the phone number
  const { askAgainAfterDays } = await import('../src/voice/wire.ts')
  assert.deepEqual([1, 2, 3, 4, 9].map(askAgainAfterDays), [7, 15, 30, 30, 30])
  const u = await onWhatsApp('+919800000476')
  const day = 86400_000
  const t0 = new Date('2027-01-01T10:00:00Z')
  /** Asks on the given day; each request that goes out is dated then. */
  const on = async (days: number) => {
    const at = new Date(t0.getTime() + days * day)
    const sent = await askCallPermission(u, 'whatsapp', at)
    if (sent) await q(`UPDATE messages SET created_at = $2 WHERE user_id = $1 AND meta->>'notice' = 'call_permission' AND created_at > now() - interval '1 minute'`, [u.id, at])
    return sent
  }
  assert.equal(await on(0), true, 'the first time')
  assert.deepEqual([await on(1), await on(6.9)], [false, false], 'not within a week')
  assert.equal(await on(7), true, 'a week later')
  assert.deepEqual([await on(8), await on(21.9)], [false, false], 'then not for fifteen days')
  assert.equal(await on(22), true)
  assert.deepEqual([await on(40), await on(51.9)], [false, false], 'then not for thirty')
  assert.equal(await on(52), true)
  assert.equal(await on(81.9), false)
  assert.equal(await on(82), true, 'and every thirty days after that')
  assert.equal(asked.length, 5)
  always.add('919800000476')
  assert.equal(await on(200), false, 'never again once they allow calls for good')
})

test('the request is not sent where it has no use or is not allowed', opts, async () => {
  process.env.IMPULSE_CALL_OVER_WHATSAPP = '1' // off by default: Impulse rings the phone number
  const u = await onWhatsApp('+919800000475')
  assert.equal(await askCallPermission(u, 'telegram'), false, 'only in a WhatsApp chat')
  always.add('919800000475')
  assert.equal(await askCallPermission(u, 'whatsapp'), false, 'they already allow calls for good')
  always.clear()
  mayNotAsk.add('919800000475')
  assert.equal(await askCallPermission(u, 'whatsapp'), false, 'WhatsApp would refuse it')
  mayNotAsk.clear()
  delete process.env.WHATSAPP_SIP_PASSWORD
  assert.equal(await askCallPermission(u, 'whatsapp'), false, 'WhatsApp calling is not set up')
  const other = await person('+12025550129')
  process.env.WHATSAPP_SIP_PASSWORD = 'Meta-Issued-Pw-1'
  assert.equal(await askCallPermission(other, 'whatsapp'), false, 'no WhatsApp number on the account')
  assert.equal(asked.length, 0)
  assert.equal(await askCallPermission(u, 'whatsapp'), true, 'otherwise it goes out')
})

test('the voice is told which accounts are connected, not to promise what it cannot know, and who is speaking', opts, async () => {
  const u = await person('+12025550125', 'Sam Rao')
  const none = (await stream(callId((await ring('+12025550125')).xml))).model!
  assert.match(none.session.instructions, /They have not connected any account to Impulse yet, so it cannot see their email or calendar/)
  assert.match(none.session.instructions, /Don't promise a result you can't be sure of/)
  assert.equal(none.session.audio.input.transcription.prompt, 'A phone call with Sam and their assistant, Impulse. They usually speak English. Their English is likely to have an American accent.')
  await q(`INSERT INTO connectors (id, user_id, provider, sealed) VALUES (gen_random_uuid(), $1, 'google', '\\x00')`, [u.id])
  await q(`UPDATE users SET language = 'Hindi' WHERE id = $1`, [u.id])
  const some = (await stream(callId((await ring('+12025550125')).xml))).model!
  assert.match(some.session.instructions, /Accounts they have connected to Impulse: google\./)
  assert.match(some.session.audio.input.transcription.prompt, /They usually speak Hindi\./)
})

test('on a call with the person, the voice knows what the chat knows: who they are, what is remembered, the recent chat and their tasks', opts, async () => {
  const u = await person('+12025550160', 'Sam Rao')
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'text', 'Order Balaji masala wafers from Blinkit'), (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', 'Sure. Can I log in to Blinkit with your number?')`, [u.id])
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body) VALUES (gen_random_uuid(), $1, 'email', 'in', 'text', 'A newsletter that is not chat')`, [u.id])
  await memory.add(u.id, 'fact', 'Prefers a window seat')
  await memory.add(u.id, 'howto', 'How to log in to a shop', 'shop.example')
  await q(`INSERT INTO tasks (id, user_id, title, status, waiting_for) VALUES (gen_random_uuid(), $1, 'Order wafers on Blinkit', 'waiting_on_user', 'their OK to log in')`, [u.id])
  await q(`INSERT INTO tasks (id, user_id, title, status, result) VALUES (gen_random_uuid(), $1, 'Order Maggi on Zepto', 'failed', 'Could not log in to Zepto.')`, [u.id])

  const theirs = (await stream(callId((await ring('+12025550160', { StirVerstat: 'TN-Validation-Passed-A' })).xml))).model!.session.instructions
  assert.match(theirs, /WHAT YOU KNOW ABOUT THEM\..*Never say you have no data on them/s)
  assert.match(theirs, /Who they are: Sam Rao/)
  assert.match(theirs, /What you remember about them:\n- Prefers a window seat/)
  assert.doesNotMatch(theirs, /How to log in to a shop/, 'notes on how sites work are not about the person')
  assert.match(theirs, /Your recent chat with them, oldest first.*Them: Order Balaji masala wafers from Blinkit\n\[[^\]]+\] You: Sure\. Can I log in to Blinkit with your number\?/s)
  assert.doesNotMatch(theirs, /newsletter/)
  assert.match(theirs, /Tasks you are working on for them:\n- Order wafers on Blinkit: waiting for them: their OK to log in/)
  assert.match(theirs, /Tasks that ended recently:\n- Order Maggi on Zepto: did not work\. Could not log in to Zepto\./)

  // A call Impulse places to them carries it too.
  await (await tool(u, 'call_person')).run({ reason: 'Your flight leaves at 7:40' })
  assert.match((await stream(callId(dialed.at(-1)!.Twiml!))).model!.session.instructions, /Them: Order Balaji masala wafers from Blinkit/)

  // A caller the network does not vouch for could be anyone: none of it is given.
  const unknown = (await stream(callId((await ring('+12025550160')).xml))).model!.session.instructions
  assert.doesNotMatch(unknown, /WHAT YOU KNOW|Blinkit|window seat|Zepto/)

  // Nor is it carried into a call with a business.
  await (await tool(u, 'call_business')).run({ phone: '+14155550161', purpose: 'Book a table', details: '2 people, 8pm' })
  assert.doesNotMatch((await stream(callId(dialed.at(-1)!.Twiml!))).model!.session.instructions, /WHAT YOU KNOW|Blinkit|window seat/)
})

test('what was said on a call is known to chat afterwards, and to the next call', opts, async () => {
  const { buildContext } = await import('../src/agent/context.ts')
  const u = await person('+12025550170', 'Sam Rao')
  // A call with the person, where they mention something without asking for anything.
  const first = await stream(callId((await ring('+12025550170', { StirVerstat: 'TN-Validation-Passed-A' })).xml))
  await first.model!.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'My sister Asha is visiting from Pune next weekend.' })
  await first.model!.emit({ type: 'response.output_audio_transcript.done', transcript: 'Lovely. I will keep next weekend light for you.' })
  first.phone.say({ event: 'stop' })
  await first.over
  // A call to a business is not part of the conversation with them.
  await (await tool(u, 'call_business')).run({ phone: '+14155550171', purpose: 'Book a table', details: '2 people, 8pm' })
  const biz = await stream(callId(dialed.at(-1)!.Twiml!))
  await biz.model!.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Saffron restaurant, how can I help?' })
  biz.phone.say({ event: 'stop' })
  await biz.over

  // Chat: the call is in what the agent is shown.
  const ctx = await buildContext((await users.byId(u.id))!, [])
  assert.match(ctx, /## Recent phone calls with them.*\n\[[^\]]+\] phone call, they rang you:\nThem: My sister Asha is visiting from Pune next weekend\.\nImpulse: Lovely\. I will keep next weekend light for you\./s)
  assert.doesNotMatch(ctx, /Saffron restaurant/)

  // The next call: the voice is told about the earlier one.
  const next = (await stream(callId((await ring('+12025550170', { StirVerstat: 'TN-Validation-Passed-A' })).xml))).model!.session.instructions
  assert.match(next, /Your earlier calls with them, oldest first.*Them: My sister Asha is visiting from Pune next weekend\./s)
  // A caller the network does not vouch for is told nothing of it.
  const unknown = (await stream(callId((await ring('+12025550170')).xml))).model!.session.instructions
  assert.doesNotMatch(unknown, /Asha|Pune/)
})

test('a WhatsApp call that arrives through the phone provider is put through like a phone call, and its caller is trusted', opts, async () => {
  process.env.TWILIO_WA_SIP_DOMAIN_SID = 'SDtest'
  const u = await person('+919800000456', 'Asha')
  const sip = { SipDomainSid: 'SDtest', SipDomain: 'impulse-wa.sip.twilio.com', SipCallId: 'wacid.X' }
  const r = await ring('sip:+919800000456@wa.meta.vc', sip)
  assert.match(r.xml, /<Stream /)
  assert.deepEqual(await q(`SELECT user_id, medium, direction, peer, purpose FROM calls`), [{ user_id: u.id, medium: 'whatsapp', direction: 'in', peer: '+919800000456', purpose: '{"verified":true}' }])
  const { model } = await stream(callId(r.xml))
  assert.deepEqual(model!.session.tools.map((t) => t.name).sort(), ['hand_off', 'lookup'], 'WhatsApp vouches for the caller, so nothing is held back')
  assert.equal(model!.sent.at(-1).type, 'response.create', 'Impulse greets first')
  await model!.emit({ type: 'response.function_call_arguments.done', call_id: 'f1', name: 'hand_off', arguments: '{"request":"Order milk"}' })
  assert.match(((await events.take(u.id))[0]!.payload as { text: string }).text, /^\(said on a WhatsApp call\) Order milk$/)
})

test('a WhatsApp caller is matched by a linked WhatsApp number or by their WhatsApp user id, and strangers are not put through', opts, async () => {
  process.env.TWILIO_WA_SIP_DOMAIN_SID = 'SDtest'
  const sip = { SipDomainSid: 'SDtest' }
  const u = await person('+12025550122')
  await identities.upsert(u.id, 'whatsapp', '+919800000457', { bsuid: 'IN.777' })
  assert.match((await ring('sip:919800000457@wa.meta.vc', sip)).xml, /<Stream /, 'a second WhatsApp number linked to the account')
  assert.match((await ring('sip:IN.777@wa.meta.vc', sip)).xml, /<Stream /, 'someone who goes by a WhatsApp username')
  assert.match((await ring('sip:someone@wa.meta.vc', { ...sip, 'SipHeader_X-WA-Meta-User-Id': 'IN.777' })).xml, /<Stream /, 'the user id Meta sends in a header')
  assert.deepEqual((await q<{ user_id: string }>(`SELECT DISTINCT user_id FROM calls`)).map((c) => c.user_id), [u.id])
  assert.match((await ring('sip:+919800009999@wa.meta.vc', sip)).xml, /<Say>This number is for people who use Impulse\./)
})

test('a SIP call that did not come through the WhatsApp address is not treated as WhatsApp', opts, async () => {
  process.env.TWILIO_WA_SIP_DOMAIN_SID = 'SDtest'
  await person('+919800000458')
  const other = await ring('sip:+919800000458@wa.meta.vc', { SipDomainSid: 'SDother' })
  assert.doesNotMatch(other.xml, /<Stream /, 'the caller it names is not believed')
  delete process.env.TWILIO_WA_SIP_DOMAIN_SID
  assert.doesNotMatch((await ring('sip:+919800000458@wa.meta.vc', { SipDomainSid: 'SDtest' })).xml, /<Stream /, 'nor when the route is not set up')
})

test('the number to phone is shown once the phone line and the voice model are both set up', opts, async () => {
  assert.equal(callNumber(), config.twilio.from)
  const key = process.env.OPENAI_API_KEY
  delete process.env.OPENAI_API_KEY
  assert.equal(callNumber(), undefined)
  process.env.OPENAI_API_KEY = key
})

test('over a real connection: the stream address accepts a WebSocket and drops one that names no call; other addresses refuse it', opts, async () => {
  process.env.IMPULSE_WORKER = '0'
  const live = await start(0)
  const port = (live.address() as AddressInfo).port
  const closed = (path: string) => new Promise<string>((resolve) => {
    const ws = new WebSocketClient(`ws://127.0.0.1:${port}${path}`)
    ws.on('open', () => ws.send(JSON.stringify({ event: 'start', start: { streamSid: 'MZ9', customParameters: { call: 'nope' } } })))
    ws.on('close', () => resolve('opened, then closed by the server'))
    ws.on('error', () => resolve('refused'))
  })
  assert.equal(await closed(STREAM_PATH), 'opened, then closed by the server')
  assert.equal(await closed('/api/me'), 'refused')
  await new Promise((r) => live.close(r))
})
