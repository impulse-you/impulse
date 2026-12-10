import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { failedStatuses, parseWhatsApp, WhatsAppChannel } from './adapters/whatsapp.ts'
import { parseTelegram, TelegramChannel } from './adapters/telegram.ts'
import { parseTwilio } from './adapters/twilio.ts'
import { parseLinq, LinqChannel } from './adapters/linq.ts'
import { agentRecipients, emailToInbound } from './adapters/email.ts'
import { verifyMeta, verifyStandardWebhook, verifyTelegram, verifyTwilio } from './verify.ts'

const waBody = (msg: Record<string, unknown>, contact: Record<string, unknown>) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'pn1' }, contacts: [contact], messages: [msg] } }] }],
})

test('WhatsApp: a text with phone number and BSUID; a reply carries its context (R3.1)', () => {
  const [e] = parseWhatsApp(waBody(
    { from: '917405000000', from_user_id: 'IN.123', id: 'wamid.1', timestamp: '1795669149', type: 'text', text: { body: 'hi' }, context: { id: 'wamid.0' } },
    { profile: { name: 'Sam' }, wa_id: '917405000000', user_id: 'IN.123' },
  ))
  assert.equal(e!.kind, 'text')
  assert.equal(e!.from, '+917405000000')
  assert.equal(e!.bsuid, 'IN.123')
  assert.equal(e!.profileName, 'Sam')
  assert.equal(e!.threadId, '+917405000000')
  assert.equal(e!.kind === 'text' && e!.replyTo, 'wamid.0')
})

test('WhatsApp: a username user without a phone number is threaded by BSUID', () => {
  const [e] = parseWhatsApp(waBody(
    { from_user_id: 'US.999', id: 'wamid.2', timestamp: '1795669149', type: 'text', text: { body: 'yo' } },
    { profile: { name: 'Sam', username: 'sam' }, user_id: 'US.999' },
  ))
  assert.equal(e!.from, '')
  assert.equal(e!.threadId, 'bsuid:US.999')
})

test('WhatsApp: voice notes, reactions, locations and number changes', () => {
  const contact = { wa_id: '15550001111', user_id: 'US.1' }
  const voice = parseWhatsApp(waBody({ from: '15550001111', id: 'a', timestamp: '1', type: 'audio', audio: { id: 'm1', mime_type: 'audio/ogg', voice: true } }, contact))[0]!
  assert.equal(voice.kind, 'voice_note')
  const r = parseWhatsApp(waBody({ from: '15550001111', id: 'b', timestamp: '1', type: 'reaction', reaction: { message_id: 'wamid.9', emoji: '👍' } }, contact))[0]!
  assert.deepEqual(r.kind === 'reaction' && [r.emoji, r.target], ['👍', 'wamid.9'])
  const loc = parseWhatsApp(waBody({ from: '15550001111', id: 'c', timestamp: '1', type: 'location', location: { latitude: 1.5, longitude: 2.5 } }, contact))[0]!
  assert.deepEqual(loc.kind === 'location' && [loc.lat, loc.lon], [1.5, 2.5])
  const changed = parseWhatsApp(waBody({ from: '15550002222', id: 'd', timestamp: '1', type: 'system', system: { type: 'user_changed_number', wa_id: '15550002222', user_id: 'US.2', previous_user_id: 'US.1' } }, contact))[0]!
  assert.equal(changed.kind, 'identity_changed')
  assert.equal(changed.kind === 'identity_changed' && changed.previousBsuid, 'US.1')
})

test('WhatsApp: sends to a BSUID with `recipient`, to a number with `to`, threaded with context', async () => {
  const calls: Array<Record<string, any>> = []
  const fake = (async (_url: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.out' }] }))
  }) as typeof fetch
  const ch = new WhatsAppChannel({ token: 't', phoneNumberId: 'pn1', fetch: fake })
  assert.deepEqual(await ch.send('bsuid:US.9', { kind: 'text', text: 'hello', replyTo: 'wamid.in' }), { messageId: 'wamid.out' })
  await ch.send('+15550001111', { kind: 'reaction', emoji: '👍', target: 'wamid.in' })
  assert.equal(calls[0]!.recipient, 'US.9')
  assert.equal(calls[0]!.to, undefined)
  assert.deepEqual(calls[0]!.context, { message_id: 'wamid.in' })
  assert.equal(calls[1]!.to, '15550001111')
  assert.equal(calls[1]!.type, 'reaction')
})

test('Telegram: messages, voice notes, reactions; replies use reply_parameters', async () => {
  const [t] = parseTelegram({ update_id: 1, message: { message_id: 7, date: 1, chat: { id: 42 }, from: { first_name: 'Sam' }, text: 'hey', reply_to_message: { message_id: 5 } } })
  assert.deepEqual([t!.kind, t!.from, t!.threadId, t!.kind === 'text' && t!.replyTo], ['text', '42', '42', '5'])
  const [v] = parseTelegram({ update_id: 2, message: { message_id: 8, date: 1, chat: { id: 42 }, voice: { file_id: 'f1', mime_type: 'audio/ogg' } } })
  assert.equal(v!.kind, 'voice_note')
  const [r] = parseTelegram({ update_id: 3, message_reaction: { chat: { id: 42 }, message_id: 9, date: 2, new_reaction: [{ type: 'emoji', emoji: '👍' }] } })
  assert.deepEqual(r!.kind === 'reaction' && [r!.emoji, r!.target], ['👍', '9'])
  const sent: Array<[string, Record<string, any>]> = []
  const ch = new TelegramChannel('tok', (async (url: string, init: RequestInit) => {
    sent.push([url.split('/').pop()!, JSON.parse(String(init.body))])
    return new Response(JSON.stringify({ ok: true, result: { message_id: 11 } }))
  }) as typeof fetch)
  assert.deepEqual(await ch.send('42', { kind: 'text', text: 'done', replyTo: '7' }), { messageId: '11' })
  assert.equal(sent[0]![0], 'sendMessage')
  assert.equal(sent[0]![1].reply_parameters.message_id, 7)
})

test('Twilio: SMS with media, and signature checks over the public URL', () => {
  const form = { MessageSid: 'SM1', From: '+15550001111', To: '+16592157624', Body: 'hi', NumMedia: '1', MediaUrl0: 'https://api.twilio.com/x', MediaContentType0: 'image/jpeg' }
  const [e] = parseTwilio(form)
  assert.equal(e!.kind === 'text' && e!.attachments?.[0]?.mime, 'image/jpeg')
  const url = 'https://app.impulse.you/api/webhooks/twilio/sms'
  const sig = createHmac('sha1', 'secret').update(url + Object.keys(form).sort().map((k) => k + form[k as keyof typeof form]).join('')).digest('base64')
  assert.equal(verifyTwilio(url, form, sig, 'secret'), true)
  assert.equal(verifyTwilio('http://localhost:3100/api/webhooks/twilio/sms', form, sig, 'secret'), false, 'signed over the public URL only')
})

test('Linq: inbound message, group, tapback; outbound threaded reply and tapback', async () => {
  const [m] = parseLinq({ event_type: 'message.received', event_id: 'ev1', data: { id: 'msg1', direction: 'inbound', chat: { id: 'chat1', is_group: false, owner_handle: { handle: '+12052611117' } }, sender_handle: { handle: '+15550001111' }, parts: [{ type: 'text', value: 'hi' }] } })
  assert.deepEqual([m!.kind, m!.from, m!.threadId, m!.to], ['text', '+15550001111', 'chat1', '+12052611117'])
  const [g] = parseLinq({ event_type: 'message.received', event_id: 'ev2', data: { id: 'msg2', direction: 'inbound', chat: { id: 'grp1', is_group: true }, sender_handle: { handle: '+1555' }, parts: [{ type: 'text', value: 'trip?' }] } })
  assert.equal(g!.groupId, 'grp1')
  const [r] = parseLinq({ event_type: 'reaction.added', event_id: 'ev3', data: { type: 'like', message_id: 'out1', chat: { id: 'chat1' }, sender_handle: { handle: '+1555' } } })
  assert.deepEqual(r!.kind === 'reaction' && [r!.emoji, r!.target], ['👍', 'out1'])
  const calls: Array<[string, Record<string, any>]> = []
  const ch = new LinqChannel('k', (async (url: string, init: RequestInit) => {
    calls.push([url.replace('https://api.linqapp.com/api/partner/v3', ''), init.body ? JSON.parse(String(init.body)) : {}])
    return new Response(JSON.stringify({ message: { id: 'out2' } }))
  }) as typeof fetch)
  await ch.send('chat1', { kind: 'text', text: 'booked', replyTo: 'msg1', effect: 'confetti' })
  await ch.send('chat1', { kind: 'reaction', emoji: '👍', target: 'msg1' })
  assert.equal(calls[0]![0], '/chats/chat1/messages')
  assert.deepEqual(calls[0]![1].message.reply_to, { message_id: 'msg1' })
  assert.deepEqual(calls[0]![1].message.effect, { type: 'screen', name: 'confetti' })
  assert.deepEqual(calls[1], ['/messages/msg1/reactions', { operation: 'add', type: 'like' }])
})

test('Email: finds the agent address among recipients, and becomes a text event', () => {
  assert.deepEqual(agentRecipients({ to: ['Shop <orders@shop.com>', 'Sam\'s Impulse <AB12CD@mail.impulse.you>'], cc: [] }, 'mail.impulse.you'), ['ab12cd@mail.impulse.you'])
  const e = emailToInbound({ id: 'e1', from: 'Shop <orders@shop.com>', to: [], cc: [], subject: 'Your order', text: 'Shipped', messageId: '<m1>', attachments: [] }, 'ab12cd@mail.impulse.you')
  assert.equal(e.kind === 'text' && e.text.includes('Subject: Your order'), true)
  assert.equal(e.threadId, 'orders@shop.com')
})

test('signatures: Meta, Telegram and Standard Webhooks (Linq, Resend) accept good and refuse forged', () => {
  const body = '{"a":1}'
  assert.equal(verifyMeta(body, 'sha256=' + createHmac('sha256', 's').update(body).digest('hex'), 's'), true)
  assert.equal(verifyMeta(body + ' ', 'sha256=' + createHmac('sha256', 's').update(body).digest('hex'), 's'), false)
  assert.equal(verifyTelegram('abc', 'abc'), true)
  assert.equal(verifyTelegram('abd', 'abc'), false)
  const secret = 'whsec_' + Buffer.from('key-bytes').toString('base64')
  const now = 1_800_000_000
  const sig = createHmac('sha256', Buffer.from('key-bytes')).update(`id1.${now}.${body}`).digest('base64')
  assert.equal(verifyStandardWebhook(body, { id: 'id1', timestamp: String(now), signature: `v1,${sig}` }, secret, now), true)
  assert.equal(verifyStandardWebhook(body, { id: 'id1', timestamp: String(now), signature: `v1,${sig}` }, secret, now + 400), false, 'stale')
  assert.equal(verifyStandardWebhook('{"a":2}', { id: 'id1', timestamp: String(now), signature: `v1,${sig}` }, secret, now), false, 'tampered')
})

test('Telegram: replies and reactions use Telegram\'s message number, whatever id we stored', async () => {
  const { telegramMessageId } = await import('./adapters/telegram.ts')
  assert.equal(telegramMessageId('9187581228:9'), 9)
  assert.equal(telegramMessageId('9187581228:9:e'), 9)
  assert.equal(telegramMessageId('30'), 30)
  const sent: Array<Record<string, any>> = []
  const ch = new TelegramChannel('tok', (async (_u: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({ ok: true, result: { message_id: 31 } }))
  }) as typeof fetch)
  await ch.send('9187581228', { kind: 'text', text: 'Yes, from a browser.', replyTo: '9187581228:15' })
  await ch.send('9187581228', { kind: 'reaction', emoji: '👍', target: '9187581228:15' })
  assert.equal(sent[0]!.reply_parameters.message_id, 15)
  assert.equal(sent[1]!.message_id, 15)
})

test('a reply that itself carries a photo, document or voice note keeps the message it answers, on every channel', () => {
  const contact = { wa_id: '15550001111', profile: { name: 'Sam' } }
  const reply = (e: ReturnType<typeof parseWhatsApp>[number] | undefined) => (e && (e.kind === 'text' || e.kind === 'voice_note') ? e.replyTo : undefined)
  const wa = (msg: Record<string, unknown>) => parseWhatsApp(waBody({ from: '15550001111', id: 'x', timestamp: '1', context: { id: 'wamid.Q' }, ...msg }, contact))[0]
  assert.equal(reply(wa({ type: 'image', image: { id: 'i1', mime_type: 'image/jpeg', caption: 'this one?' } })), 'wamid.Q')
  assert.equal(reply(wa({ type: 'document', document: { id: 'd1', mime_type: 'application/pdf', filename: 'bill.pdf' } })), 'wamid.Q')
  const waVoice = wa({ type: 'audio', audio: { id: 'a1', mime_type: 'audio/ogg', voice: true } })
  assert.deepEqual([waVoice?.kind, reply(waVoice)], ['voice_note', 'wamid.Q'])
  const tg = (m: Record<string, unknown>) => parseTelegram({ update_id: 1, message: { message_id: 9, date: 1, chat: { id: 42 }, reply_to_message: { message_id: 5 }, ...m } })[0]
  assert.equal(reply(tg({ document: { file_id: 'f2', mime_type: 'application/pdf', file_name: 'bill.pdf' } })), '5')
  assert.equal(reply(tg({ photo: [{ file_id: 'p1' }], caption: 'this?' })), '5')
  const tgVoice = tg({ voice: { file_id: 'f1', mime_type: 'audio/ogg' } })
  assert.deepEqual([tgVoice?.kind, reply(tgVoice)], ['voice_note', '5'])
  const lq = (parts: unknown[]) => parseLinq({ event_type: 'message.received', event_id: 'e', data: { id: 'm', direction: 'inbound', chat: { id: 'c1', is_group: false }, sender_handle: { handle: '+1555' }, reply_to: { message_id: 'out9' }, parts } })[0]
  assert.equal(reply(lq([{ type: 'media', url: 'https://x/a.jpg', mime_type: 'image/jpeg' }])), 'out9')
  const lqVoice = lq([{ type: 'media', url: 'https://x/a.m4a', mime_type: 'audio/mp4' }])
  assert.deepEqual([lqVoice?.kind, reply(lqVoice)], ['voice_note', 'out9'])
})

test('a failed status gives its code and Meta\'s reason in full, the title and the details', () => {
  const body = (errors: unknown[]) => ({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '111' }, statuses: [{ id: 'wamid.x', status: 'failed', recipient_id: '15550001111', errors }, { id: 'wamid.y', status: 'delivered' }] } }] }] })
  const details = 'Message failed to send because more than 24 hours have passed since the customer last replied to this number.'
  assert.deepEqual(failedStatuses(body([{ code: 131047, title: 'Re-engagement message', message: 'Re-engagement message', error_data: { details } }])), [{ providerId: 'wamid.x', code: '131047', why: `Re-engagement message. ${details}`, to: '+15550001111', line: '111' }])
  // With no details the title stands alone, and with nothing at all it is still a failure with a code.
  assert.equal(failedStatuses(body([{ code: 131042, title: 'Business eligibility payment issue' }]))[0]!.why, 'Business eligibility payment issue')
  assert.deepEqual([failedStatuses(body([]))[0]!.code, failedStatuses(body([]))[0]!.why], ['unknown', 'failed'])
})

test('a text on the Messages line says how it came: iMessage from an iPhone, SMS or RCS from any other phone', () => {
  const got = (service: unknown) => parseLinq({ event_type: 'message.received', event_id: 'ev9', data: { id: 'msg9', direction: 'inbound', chat: { id: 'chat9', is_group: false }, sender_handle: { handle: '+919800000001', service }, parts: [{ type: 'text', value: 'Hiii' }], ...(service === undefined ? {} : { service }) } })[0] as { service?: string }
  assert.deepEqual([got('iMessage').service, got('SMS').service, got('RCS').service], ['iMessage', 'SMS', 'RCS'])
  // Nothing said, or something else: not guessed.
  assert.deepEqual([got(undefined).service, got('carrier pigeon').service, got(null).service], [undefined, undefined, undefined])
})
