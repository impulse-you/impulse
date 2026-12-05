// Signature checks at their edges, sending through each real adapter when the provider says "too fast" or
// "cannot reach them", what a reply turns into on each channel, and which address each channel uses.
// No database, no network: every provider is a stand-in.
import { blocked, reply, standIn } from './helpers/offline.ts'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { verifyMeta, verifyStandardWebhook, verifyTelegram, verifyTwilio } from '../src/gateway/verify.ts'
import { deliver, fit, pacing, splitText } from '../src/gateway/deliver.ts'
import { CAPABILITIES, type Channel, type Outbound } from '../src/gateway/types.ts'
import { WhatsAppChannel } from '../src/gateway/adapters/whatsapp.ts'
import { TelegramChannel } from '../src/gateway/adapters/telegram.ts'
import { TwilioChannel } from '../src/gateway/adapters/twilio.ts'
import { LinqChannel } from '../src/gateway/adapters/linq.ts'
import { EmailChannel } from '../src/gateway/adapters/email.ts'
import { AppChannel } from '../src/gateway/adapters/app.ts'
import { channels, setChannels } from '../src/gateway/channels.ts'
import { callNumber, chatLink, providers } from '../src/gateway/numbers.ts'
import { config } from '../src/config.ts'

after(() => {
  setChannels(undefined)
  assert.deepEqual(blocked, [], 'nothing tried to reach a real provider')
})

// ---- Signatures ---------------------------------------------------------------------------------------------

test('Meta signatures: a missing, mislabelled, short or wrongly keyed header is refused without throwing', () => {
  const body = '{"object":"whatsapp_business_account","entry":[]}'
  const hex = createHmac('sha256', 'app-secret').update(body).digest('hex')
  assert.equal(verifyMeta(body, `sha256=${hex}`, 'app-secret'), true)
  for (const h of [undefined, null, '', hex, `sha1=${hex}`, 'sha256=', 'sha256=abc', `sha256=${hex}00`, `sha256=${createHmac('sha256', 'other').update(body).digest('hex')}`]) {
    assert.equal(verifyMeta(body, h, 'app-secret'), false, String(h))
  }
})

test('Telegram secret: missing, empty, shorter, longer or different is refused without throwing', () => {
  assert.equal(verifyTelegram('tg-secret-123', 'tg-secret-123'), true)
  for (const h of [undefined, null, '', 'tg-secret-12', 'tg-secret-1234', 'tg-secret-124']) assert.equal(verifyTelegram(h, 'tg-secret-123'), false, String(h))
})

test('Twilio signatures: the order fields arrive in does not matter; a field added or changed after signing does', () => {
  const url = 'https://app.impulse.you/api/webhooks/twilio/sms'
  const params = { MessageSid: 'SM1', From: '+15550001111', To: '+16592157624', Body: 'hi', NumMedia: '0' }
  const sign = (p: Record<string, string>, token = 'tw-token') => createHmac('sha1', token).update(url + Object.keys(p).sort().map((k) => k + p[k]).join('')).digest('base64')
  const sig = sign(params)
  const reordered = { Body: 'hi', To: '+16592157624', NumMedia: '0', From: '+15550001111', MessageSid: 'SM1' }
  assert.equal(verifyTwilio(url, reordered, sig, 'tw-token'), true)
  assert.equal(verifyTwilio(url, { ...params, Body: 'hi, send money' }, sig, 'tw-token'), false, 'changed')
  assert.equal(verifyTwilio(url, { ...params, MediaUrl0: 'https://evil.example/x' }, sig, 'tw-token'), false, 'added')
  assert.equal(verifyTwilio(url, params, sign(params, 'other'), 'tw-token'), false, 'another account')
  assert.equal(verifyTwilio(url, params, undefined, 'tw-token'), false)
  assert.equal(verifyTwilio(url, params, '', 'tw-token'), false)
  assert.equal(verifyTwilio(`${url}?x=1`, params, sig, 'tw-token'), false, 'another address')
})

test('Standard Webhooks: any one valid v1 signature is enough; other versions, missing parts and stale or future times are not', () => {
  const key = Buffer.from('linq-signing-key-bytes')
  const secret = 'whsec_' + key.toString('base64')
  const body = '{"event_type":"message.received"}'
  const now = 1_800_000_000
  const sig = (id: string, ts: number, b = body, k = key) => createHmac('sha256', k).update(`${id}.${ts}.${b}`).digest('base64')
  const good = sig('msg_1', now)
  const check = (h: { id?: string | null; timestamp?: string | null; signature?: string | null }, at = now, s = secret) => verifyStandardWebhook(body, h, s, at)
  const h = { id: 'msg_1', timestamp: String(now), signature: `v1,${good}` }
  assert.equal(check(h), true)
  assert.equal(check({ ...h, signature: `v1,${sig('msg_1', now, body, Buffer.from('old-key'))} v1,${good}` }), true, 'during a key rotation, either signature')
  assert.equal(check({ ...h, signature: `v2,${good}` }), false, 'only v1 is understood')
  assert.equal(check({ ...h, signature: 'v1,' }), false)
  assert.equal(check({ ...h, signature: `v1,${good.slice(0, -2)}` }), false)
  assert.equal(check({ ...h, id: 'msg_2' }), false, 'the id is signed')
  for (const missing of ['id', 'timestamp', 'signature'] as const) assert.equal(check({ ...h, [missing]: null }), false, missing)
  assert.equal(check({ ...h, timestamp: 'yesterday' }), false)
  // A replay: the same signed message five minutes later is refused; just inside is taken.
  assert.equal(check(h, now + 300), true)
  assert.equal(check(h, now + 301), false)
  assert.equal(check(h, now - 301), false, 'a time in the future is refused as well')
  // A secret given without its prefix works the same.
  assert.equal(check(h, now, key.toString('base64')), true)
})

// ---- What a reply becomes on each channel ------------------------------------------------------------------

test('fit: files become links where a channel cannot carry them; effects and threads only where they exist', () => {
  const noFiles = { capabilities: { ...CAPABILITIES.sms, attachments: false } }
  const files = [{ url: 'https://files.impulse.you/a.pdf', mime: 'application/pdf' }, { url: 'https://files.impulse.you/b.jpg', mime: 'image/jpeg' }]
  assert.deepEqual(fit({ kind: 'text', text: 'Your tickets', attachments: files }, noFiles), { kind: 'text', text: 'Your tickets\nhttps://files.impulse.you/a.pdf\nhttps://files.impulse.you/b.jpg' })
  assert.deepEqual(fit({ kind: 'text', text: '', attachments: files.slice(0, 1) }, noFiles), { kind: 'text', text: 'https://files.impulse.you/a.pdf' })
  assert.deepEqual(fit({ kind: 'text', text: 'Booked', attachments: files.slice(0, 1) }, { capabilities: CAPABILITIES.sms }), { kind: 'text', text: 'Booked', attachments: files.slice(0, 1) })
  assert.deepEqual(fit({ kind: 'text', text: 'Done', effect: 'loud', replyTo: 'm1' }, { capabilities: CAPABILITIES.whatsapp }), { kind: 'text', text: 'Done', replyTo: 'm1' })
  assert.deepEqual(fit({ kind: 'text', text: 'Done', effect: 'loud', replyTo: 'm1' }, { capabilities: CAPABILITIES.imessage }), { kind: 'text', text: 'Done', replyTo: 'm1', effect: 'loud' })
  assert.deepEqual(fit({ kind: 'text', text: 'Done', replyTo: 'm1' }, { capabilities: CAPABILITIES.email }), { kind: 'text', text: 'Done', replyTo: 'm1' })
  assert.deepEqual(fit({ kind: 'contact_card' }, { capabilities: CAPABILITIES.sms }), { kind: 'contact_card' })
  const note: Outbound = { kind: 'voice_note', audio: { url: 'https://files.impulse.you/n.ogg', mime: 'audio/ogg' }, transcript: 'Booked for 8' }
  assert.deepEqual(fit(note, { capabilities: CAPABILITIES.telegram }), note)
  assert.deepEqual(fit(note, { capabilities: CAPABILITIES.email }), { kind: 'text', text: 'Booked for 8' })
  assert.deepEqual(fit({ kind: 'reaction', emoji: '👍', target: 'x' }, { capabilities: CAPABILITIES.email }), { kind: 'text', text: '👍' })
})

test('splitText: a text too long for one message is cut between paragraphs, then sentences, then words, each part within the limit', () => {
  const words = (s: string) => s.split(/\s+/).filter(Boolean)
  assert.deepEqual(splitText('short enough', 20), ['short enough'], 'a text that fits is left exactly as it is')
  const para = `${'a'.repeat(12)}. ${'b'.repeat(10)}\n\n${'c'.repeat(20)}`
  assert.deepEqual(splitText(para, 30), [`${'a'.repeat(12)}. ${'b'.repeat(10)}`, 'c'.repeat(20)], 'at the paragraph')
  assert.deepEqual(splitText('One two three. Four five six seven.', 20), ['One two three.', 'Four five six seven.'], 'at the sentence')
  assert.deepEqual(splitText('one two three four five six', 10), ['one two', 'three four', 'five six'], 'at a word')
  assert.deepEqual(splitText('आज बैंक जाना है। कल डॉक्टर से मिलना है।', 24), ['आज बैंक जाना है।', 'कल डॉक्टर से मिलना है।'], 'at a Devanagari full stop')
  assert.deepEqual(splitText('今日は銀行に行きます。明日は医者に会います。', 12), ['今日は銀行に行きます。', '明日は医者に会います。'], 'at a Japanese full stop, which has no space after it')
  // A break that would leave a part less than half full is passed over for a later, smaller kind of break.
  assert.deepEqual(splitText('Hi.\n\nthis is a longer paragraph', 20), ['Hi.\n\nthis is a', 'longer paragraph'])
  const link = 'https://example.com/' + 'x'.repeat(40)
  assert.deepEqual(splitText(link, 25), [link.slice(0, 25), link.slice(25, 50), link.slice(50)], 'a run with no space is cut at the limit')
  assert.deepEqual(splitText(`see this one: ${link}`, 65), ['see this one:', link], 'a link that fits a part is not cut while a space before it would keep it whole')
  // An emoji is two UTF-16 units: a cut never falls between them.
  const faces = '😀'.repeat(15)
  const cut = splitText(faces, 11)
  assert.ok(cut.every((p) => p.length <= 11 && !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(p)), JSON.stringify(cut))
  assert.equal(cut.join(''), faces)
  // A long reply: every part fits, and nothing is lost or reordered.
  const long = Array.from({ length: 300 }, (_, i) => `Sentence ${i} has a few words in it.${i % 25 === 24 ? '\n\n' : ' '}`).join('')
  const parts = splitText(long, 4096)
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 4096 && p.length > 0))
  assert.deepEqual(words(parts.join(' ')), words(long))
})

// ---- Sending: too fast, and cannot be reached ---------------------------------------------------------------

/** Runs `f` with every wait it asks for recorded and made instant. */
async function waitsOf(f: () => Promise<unknown>): Promise<{ waits: number[]; error?: Error; result?: unknown }> {
  const real = globalThis.setTimeout
  const waits: number[] = []
  globalThis.setTimeout = ((fn: () => void, ms?: number) => (waits.push(ms ?? 0), real(fn, 0))) as typeof setTimeout
  try {
    return { waits, result: await f() }
  } catch (error) {
    return { waits, error: error as Error }
  } finally {
    globalThis.setTimeout = real
  }
}

/** A provider stand-in that answers each call with the next of `answers` (the last repeats). */
function answering(answers: Array<() => Response>) {
  let n = 0
  const f = (async () => answers[Math.min(n++, answers.length - 1)]!()) as unknown as typeof fetch
  return { f, count: () => n }
}
const ok = { wa: () => reply({ messages: [{ id: 'wamid.OK' }] }), tg: () => reply({ ok: true, result: { message_id: 5 } }), tw: () => reply({ sid: 'SMok' }, 201), lq: () => reply({ message: { id: 'lq_ok' } }) }

const adapters: Record<string, (f: typeof fetch) => Channel> = {
  whatsapp: (f) => new WhatsAppChannel({ token: 't', phoneNumberId: 'pn1', fetch: f }),
  telegram: (f) => new TelegramChannel('1:T', f),
  sms: (f) => new TwilioChannel({ sid: 'AC1', token: 't', from: '+16592157624', fetch: f }),
  imessage: (f) => new LinqChannel('k', f),
}

test('each provider\'s "too fast" is waited out and tried again, as that provider words it', async () => {
  const cases: Array<[string, () => Response, () => Response, number[]]> = [
    ['whatsapp', () => reply({ error: { message: '(#130429) Rate limit hit', code: 130429 } }, 429), ok.wa, [1000]],
    ['whatsapp', () => reply({ error: { message: '(#131056) (Business Account, Consumer Account) pair rate limit hit', code: 131056 } }, 400), ok.wa, [1000]],
    ['telegram', () => reply({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 7', parameters: { retry_after: 7 } }, 429), ok.tg, [7000]],
    ['telegram', () => reply({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 999' }, 429), ok.tg, [30_000]],
    ['sms', () => reply({ code: 20429, message: 'Too Many Requests', status: 429 }, 429), ok.tw, [1000]],
    ['imessage', () => reply({ error: { message: 'rate limited' } }, 429), ok.lq, [1000]],
  ]
  for (const [kind, slow, fine, want] of cases) {
    const p = answering([slow, fine])
    const r = await waitsOf(() => deliver(adapters[kind]!(p.f), kind === 'imessage' ? 'chat_1' : '+15550001111', { kind: 'text', text: 'hello' }))
    assert.equal(r.error, undefined, `${kind}: ${r.error}`)
    assert.deepEqual([p.count(), r.waits], [2, want], `${kind} ${want}`)
  }
})

test('a provider that stays "too fast" is tried four times in all, waiting longer each time, then the error is passed on', async () => {
  assert.deepEqual(pacing.waitsMs, [1000, 3000, 9000])
  const p = answering([() => reply({ error: { message: '(#130429) Rate limit hit' } }, 429)])
  const r = await waitsOf(() => deliver(adapters.whatsapp!(p.f), '+15550001111', { kind: 'text', text: 'hello' }))
  assert.deepEqual([p.count(), r.waits], [4, [1000, 3000, 9000]])
  assert.match(String(r.error?.message), /429: \(#130429\) Rate limit hit/)
})

test('when a provider says the person cannot be reached, it is said once and passed on, never retried', async () => {
  const cases: Array<[string, () => Response, RegExp]> = [
    ['whatsapp', () => reply({ error: { message: '(#131047) Re-engagement message', code: 131047, error_data: { details: 'More than 24 hours have passed since the recipient last replied' } } }, 400), /131047/],
    ['whatsapp', () => reply({ error: { message: '(#131026) Message undeliverable', code: 131026 } }, 400), /131026/],
    ['whatsapp', () => reply({ error: { message: '(#131030) Recipient phone number not in allowed list', code: 131030 } }, 400), /not in allowed list/],
    ['telegram', () => reply({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }, 403), /blocked by the user/],
    ['telegram', () => reply({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }, 400), /chat not found/],
    ['sms', () => reply({ code: 21610, message: 'Attempt to send to unsubscribed recipient', status: 400 }, 400), /unsubscribed recipient/],
    ['sms', () => reply({ code: 21211, message: "The 'To' number +1555 is not a valid phone number.", status: 400 }, 400), /not a valid phone number/],
    ['imessage', () => reply({ error: { message: 'Handle is not reachable over iMessage' } }, 422), /not reachable/],
  ]
  for (const [kind, refusal, why] of cases) {
    const p = answering([refusal, kind === 'whatsapp' ? ok.wa : kind === 'telegram' ? ok.tg : kind === 'sms' ? ok.tw : ok.lq])
    const r = await waitsOf(() => deliver(adapters[kind]!(p.f), kind === 'imessage' ? 'chat_1' : '+15550001111', { kind: 'text', text: 'hello' }))
    assert.match(String(r.error?.message), why, kind)
    assert.deepEqual([p.count(), r.waits], [1, []], `${kind}: one try, no wait`)
  }
})

/** A provider stand-in that keeps what each call sent (JSON or a form) and answers the n-th call, from 0, with `answer(n)`. */
function recording(answer: (n: number) => Response) {
  const sent: Array<Record<string, any>> = []
  const f = (async (_u: string, init: RequestInit) => {
    sent.push(init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : JSON.parse(String(init.body)))
    return answer(sent.length - 1)
  }) as unknown as typeof fetch
  return { f, sent }
}

test('"too fast" on a later part of a reply tries that part again, never the parts already sent', async () => {
  // A long Telegram reply in three parts: the second is refused once.
  const tg = recording((n) => (n === 1 ? reply({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 2' }, 429) : reply({ ok: true, result: { message_id: 100 + n } })))
  const long = 'word '.repeat(2000).trim()
  const r = await waitsOf(() => deliver(adapters.telegram!(tg.f), '1111111', { kind: 'text', text: long }))
  assert.equal(r.error, undefined)
  const [a, b, again, c] = tg.sent.map((x) => String(x.text))
  assert.deepEqual([tg.sent.length, b === again, r.waits], [4, true, [2000]], 'the refused part twice, the others once')
  assert.equal([a, b, c].join(' '), long, 'every word once, in order')
  assert.deepEqual(r.result, { messageId: '103' }, 'the last part\'s id')
  // WhatsApp's audio after its words: the audio is refused once, and the words do not go again.
  const wa = recording((n) => (n === 1 ? reply({ error: { message: '(#130429) Rate limit hit', code: 130429 } }, 429) : reply({ messages: [{ id: `wamid.${n}` }] })))
  const s = await waitsOf(() => deliver(adapters.whatsapp!(wa.f), '+15550001111', { kind: 'text', text: 'The recording from the call', attachments: [{ url: 'https://files.impulse.you/r.mp3', mime: 'audio/mpeg' }] }))
  assert.equal(s.error, undefined)
  assert.deepEqual(wa.sent.map((x) => x.type), ['text', 'audio', 'audio'])
  assert.deepEqual(s.result, { messageId: 'wamid.0' }, 'the words\' id: a 👍 on them answers a question in them')
})

// What each provider's documents give as the most one message takes: its text, and a file's caption.
const sentAs: Record<string, { text: number; caption: number; words: (x: Record<string, any>) => string; answers: (x: Record<string, any>) => unknown; id: (n: number) => Response; idOf: (n: number) => string; thread: string }> = {
  whatsapp: { text: 4096, caption: 1024, words: (x) => x.text?.body ?? x[x.type]?.caption ?? '', answers: (x) => x.context, id: (n) => reply({ messages: [{ id: `wamid.${n}` }] }), idOf: (n) => `wamid.${n}`, thread: '+15550001111' },
  telegram: { text: 4096, caption: 1024, words: (x) => x.text ?? x.caption ?? '', answers: (x) => x.reply_parameters, id: (n) => reply({ ok: true, result: { message_id: n } }), idOf: (n) => String(n), thread: '1111111' },
  sms: { text: 1600, caption: 1600, words: (x) => x.Body ?? '', answers: () => undefined, id: (n) => reply({ sid: `SM${n}` }, 201), idOf: (n) => `SM${n}`, thread: '+15550001111' },
  imessage: { text: 10_000, caption: 10_000, words: (x) => x.message.parts.find((p: { type: string }) => p.type === 'text')?.value ?? '', answers: (x) => x.message.reply_to, id: (n) => reply({ message: { id: `lq_${n}` } }), idOf: (n) => `lq_${n}`, thread: 'chat_1' },
}
const prose = (length: number) => Array.from({ length: Math.ceil(length / 24) }, (_, i) => `Line ${String(i).padStart(5, '0')} of the plan.`).join(' ').slice(0, length).trim()
const words = (s: string) => s.split(/\s+/).filter(Boolean)

test('a text longer than a channel takes goes as several messages, each within that channel\'s limit, in order', async () => {
  for (const [kind, k] of Object.entries(sentAs)) {
    const p = recording(k.id)
    const text = prose(k.text * 2.5)
    const r = await deliver(adapters[kind]!(p.f), k.thread, { kind: 'text', text, replyTo: kind === 'telegram' ? '1111111:9' : 'm-in' })
    const said = p.sent.map(k.words)
    assert.equal(said.length, 3, kind)
    assert.ok(said.every((t) => t.length > 0 && t.length <= k.text), `${kind}: each within ${k.text}`)
    assert.deepEqual(words(said.join(' ')), words(text), `${kind}: every word once, in order`)
    if (kind !== 'sms') assert.deepEqual(p.sent.map((x) => !!k.answers(x)), [true, false, false], `${kind}: only the first part answers their message`)
    assert.deepEqual(r, { messageId: k.idOf(2) }, kind)
  }
})

test('words too long for a file\'s caption go as text after the file, so none of it is cut; words that fit stay on it', async () => {
  const files: Record<string, { url: string; mime: string }> = {
    whatsapp: { url: 'https://files.impulse.you/p.jpg', mime: 'image/jpeg' },
    telegram: { url: 'https://files.impulse.you/b.pdf', mime: 'application/pdf' },
    sms: { url: 'https://files.impulse.you/m.jpg', mime: 'image/jpeg' },
    imessage: { url: 'https://files.impulse.you/p.jpg', mime: 'image/jpeg' },
  }
  for (const [kind, k] of Object.entries(sentAs)) {
    const p = recording(k.id)
    const text = prose(k.caption + 500)
    const r = await deliver(adapters[kind]!(p.f), k.thread, { kind: 'text', text, attachments: [files[kind]!], replyTo: kind === 'telegram' ? '1111111:9' : 'm-in' })
    const said = p.sent.map(k.words)
    assert.equal(said[0], '', `${kind}: the file goes first, without words`)
    assert.ok(JSON.stringify(p.sent[0]).includes(files[kind]!.url), kind)
    assert.ok(said.slice(1).every((t) => t.length > 0 && t.length <= k.text), kind)
    assert.deepEqual(words(said.join(' ')), words(text), `${kind}: every word once, after the file`)
    if (kind !== 'sms') assert.deepEqual(p.sent.map((x) => !!k.answers(x)), [true, ...said.slice(1).map(() => false)], `${kind}: the file answers their message`)
    assert.deepEqual(r, { messageId: k.idOf(p.sent.length - 1) }, `${kind}: the words' id`)
    // At the limit, the words stay on the file as its caption.
    const q = recording(k.id)
    const fits = prose(k.caption)
    await deliver(adapters[kind]!(q.f), k.thread, { kind: 'text', text: fits, attachments: [files[kind]!] })
    assert.deepEqual([q.sent.length, k.words(q.sent[0]!)], [1, fits], kind)
  }
})

test('a reply is fitted to the channel before it is sent: a voice note is its words on SMS', async () => {
  const sent: Array<Record<string, string>> = []
  const sms = new TwilioChannel({ sid: 'AC1', token: 't', from: '+16592157624', fetch: (async (_u: string, init: RequestInit) => (sent.push(Object.fromEntries(init.body as URLSearchParams)), reply({ sid: 'SM9' }, 201))) as unknown as typeof fetch })
  assert.deepEqual(await deliver(sms, '+15550001111', { kind: 'voice_note', audio: { url: 'https://files.impulse.you/n.ogg', mime: 'audio/ogg' }, transcript: 'Booked for 8' }), { messageId: 'SM9' })
  assert.deepEqual(sent, [{ To: '+15550001111', From: '+16592157624', Body: 'Booked for 8' }], 'the words, not the sound')
})

// ---- Addresses and channels ---------------------------------------------------------------------------------

test('chatLink: each app\'s own link, with the first message typed, and nothing for a channel with no address', () => {
  const n = { whatsapp: '+1 (555) 010-0200', telegram: 'impulse_bot', imessage: '+12052611117' }
  assert.equal(chatLink('whatsapp', n), 'https://wa.me/15550100200?text=Hey%20Impulse!')
  assert.equal(chatLink('telegram', n), 'https://t.me/impulse_bot')
  assert.equal(chatLink('telegram', n, 'tok_abc'), 'https://t.me/impulse_bot?start=tok_abc')
  assert.equal(chatLink('imessage', n), 'sms:+12052611117&body=Hey%20Impulse!')
  for (const c of ['whatsapp', 'telegram', 'imessage'] as const) assert.equal(chatLink(c, {}), undefined, c)
})

test('callNumber: the phone number is offered only when the line and the voice model are both set up', () => {
  const was = { from: config.twilio.from, token: config.twilio.token, key: process.env.OPENAI_API_KEY }
  try {
    Object.assign(config.twilio, { from: '+16592157624', token: 'tw-token' })
    process.env.OPENAI_API_KEY = 'sk-test'
    assert.equal(callNumber(), '+16592157624')
    process.env.OPENAI_API_KEY = 'REPLACE_ME'
    assert.equal(callNumber(), undefined)
    process.env.OPENAI_API_KEY = 'sk-test'
    config.twilio.token = undefined
    assert.equal(callNumber(), undefined)
    Object.assign(config.twilio, { token: 'tw-token', from: 'REPLACE_ME' })
    assert.equal(callNumber(), undefined)
  } finally {
    Object.assign(config.twilio, { from: was.from, token: was.token })
    if (was.key === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = was.key
  }
})

test('the WhatsApp number is asked of Meta and written as a full international number', async () => {
  const was = { ...config.whatsapp }
  let answer = () => reply({ display_phone_number: '+1 555-010-0200', id: 'pn-test' })
  const asked: string[] = []
  const stop = standIn('graph.facebook.com', (req) => (asked.push(`${req.url} ${req.headers.get('authorization')}`), answer()))
  try {
    Object.assign(config.whatsapp, { token: 'wa-test-token', phoneNumberId: 'pn-test' })
    assert.equal(await providers.whatsapp(), '+15550100200')
    assert.deepEqual(asked, ['https://graph.facebook.com/v23.0/pn-test?fields=display_phone_number Bearer wa-test-token'])
    answer = () => reply({ error: { message: 'Invalid OAuth access token' } }, 401)
    assert.equal(await providers.whatsapp(), undefined)
    answer = () => reply({ id: 'pn-test' })
    assert.equal(await providers.whatsapp(), undefined)
    config.whatsapp.token = undefined
    assert.equal(await providers.whatsapp(), undefined)
    assert.equal(asked.length, 3, 'without a token Meta is not asked')
  } finally {
    stop()
    Object.assign(config.whatsapp, was)
  }
})

test('the Telegram bot\'s name and the active iMessage line are read from their providers', async () => {
  let me: Record<string, unknown> = { id: 1, is_bot: true, first_name: 'Impulse', username: 'impulse_bot' }
  const telegram = new TelegramChannel('1:T', (async () => reply({ ok: true, result: me })) as unknown as typeof fetch)
  const lines = [
    { phone_number: '+15550000001', line_status: 'ACTIVE', line_type: 'SMS' },
    { phone_number: '+15550000002', line_status: 'INACTIVE', line_type: 'iMessage' },
    { phone_number: '+12052611117', line_status: 'ACTIVE', line_type: 'iMessage' },
  ]
  const linq = new LinqChannel('k', (async () => reply({ phone_numbers: lines })) as unknown as typeof fetch)
  setChannels({ telegram, linq, get: () => undefined })
  assert.equal(await providers.telegram(), 'impulse_bot')
  assert.equal(await providers.imessage(), '+12052611117')
  me = { id: 1, is_bot: true, first_name: 'Impulse' }
  lines.pop()
  assert.equal(await providers.telegram(), undefined)
  assert.equal(await providers.imessage(), undefined)
  setChannels({ get: () => undefined })
  assert.equal(await providers.telegram(), undefined)
  assert.equal(await providers.imessage(), undefined)
})

test('channels(): each channel exists only when its keys are set; the app always; email only with an address to send from', () => {
  const was = { whatsapp: { ...config.whatsapp }, telegram: { ...config.telegram }, twilio: { ...config.twilio }, linq: { ...config.linq }, resend: { ...config.resend } }
  try {
    Object.assign(config.whatsapp, { token: 'wa', phoneNumberId: 'pn1', signinPhoneNumberId: 'pn2' })
    Object.assign(config.telegram, { token: '1:T' })
    Object.assign(config.twilio, { sid: 'AC1', token: 'tw', from: '+16592157624' })
    Object.assign(config.linq, { key: 'lq' })
    Object.assign(config.resend, { key: 're' })
    setChannels(undefined)
    const c = channels()
    assert.equal(channels(), c, 'built once')
    assert.ok(c.get('whatsapp') instanceof WhatsAppChannel)
    assert.ok(c.whatsappSignin instanceof WhatsAppChannel)
    assert.notEqual(c.whatsappSignin, c.whatsapp, 'the sign-in number is its own line')
    assert.ok(c.get('telegram') instanceof TelegramChannel)
    assert.ok(c.get('sms') instanceof TwilioChannel)
    assert.ok(c.get('imessage') instanceof LinqChannel)
    assert.ok(c.get('app') instanceof AppChannel)
    assert.equal(c.get('email'), undefined, 'no address to send from')
    assert.ok(c.get('email', { emailFrom: 'Sam\'s Impulse <ab12cd@mail.impulse.you>' }) instanceof EmailChannel)

    for (const k of ['token', 'phoneNumberId', 'signinPhoneNumberId'] as const) config.whatsapp[k] = undefined
    config.telegram.token = undefined
    config.twilio.from = undefined
    config.linq.key = undefined
    config.resend.key = undefined
    setChannels(undefined)
    const none = channels()
    for (const k of ['whatsapp', 'telegram', 'sms', 'imessage'] as const) assert.equal(none.get(k), undefined, k)
    assert.equal(none.whatsappSignin, undefined)
    assert.equal(none.get('email', { emailFrom: 'x@mail.impulse.you' }), undefined)
    assert.ok(none.get('app') instanceof AppChannel)
  } finally {
    for (const [k, v] of Object.entries(was)) Object.assign(config[k as keyof typeof was], v)
    setChannels(undefined)
  }
})
