// The channel adapters, from the provider's side: every kind of message each one reads, from payloads shaped
// as the providers document them, and every request each one makes when it sends. No database, no network:
// every provider call goes to a stand-in that records it.
import { blocked } from './helpers/offline.ts'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { parseWhatsApp, WhatsAppChannel } from '../src/gateway/adapters/whatsapp.ts'
import { parseTelegram, TelegramChannel, telegramMessageId } from '../src/gateway/adapters/telegram.ts'
import { parseTwilio, TwilioChannel } from '../src/gateway/adapters/twilio.ts'
import { parseLinq, linqPlaces, LinqChannel } from '../src/gateway/adapters/linq.ts'
import { agentRecipients, bareAddress, emailToInbound, EmailChannel } from '../src/gateway/adapters/email.ts'
import type { Inbound } from '../src/gateway/types.ts'
import { deliver } from '../src/gateway/deliver.ts'

after(() => assert.deepEqual(blocked, [], 'nothing tried to reach a real provider'))

type Sent = { url: string; method: string; headers: Headers; body: any }
/** A stand-in for a provider's API: records each request and answers with `answer`. */
function provider(answer: (s: Sent, n: number) => Response | Promise<Response> = () => Response.json({})) {
  const calls: Sent[] = []
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input)
    const raw = init.body
    const body = raw === undefined ? undefined : raw instanceof URLSearchParams ? Object.fromEntries(raw) : typeof raw === 'string' ? (() => { try { return JSON.parse(raw) } catch { return raw } })() : raw
    const s = { url, method: init.method ?? 'GET', headers: new Headers(init.headers), body }
    calls.push(s)
    return answer(s, calls.length)
  }) as typeof fetch
  return { f, calls }
}

// ---- WhatsApp: inbound --------------------------------------------------------------------------------------

const META_NUMBER_ID = '106540352242922'
/** One messages webhook, as Meta posts it. */
function waHook(messages: unknown[], contacts: unknown[] = [{ profile: { name: 'Sheena Nelson' }, wa_id: '16505551234', user_id: 'US.13491208655302741918' }], extra: Record<string, unknown> = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: '102290129340398', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550783881', phone_number_id: META_NUMBER_ID }, contacts, messages, ...extra } }] }],
  }
}
const waMsg = (m: Record<string, unknown>) => ({ from: '16505551234', id: 'wamid.HBgLMTY1MDM4Nzk0MzkVAgASGBQzQUFERTQ4', timestamp: '1749416383', ...m })
const one = (body: unknown): Inbound => {
  const list = parseWhatsApp(body as never)
  assert.equal(list.length, 1, JSON.stringify(list))
  return list[0]!
}

test('WhatsApp: every event carries who sent it, to which of our numbers, when, and its thread', () => {
  const e = one(waHook([waMsg({ type: 'text', text: { body: 'Does it come in another color?' } })]))
  assert.deepEqual(
    { id: e.id, channel: e.channel, from: e.from, bsuid: e.bsuid, profileName: e.profileName, to: e.to, threadId: e.threadId, at: e.at.toISOString() },
    { id: 'wamid.HBgLMTY1MDM4Nzk0MzkVAgASGBQzQUFERTQ4', channel: 'whatsapp', from: '+16505551234', bsuid: 'US.13491208655302741918', profileName: 'Sheena Nelson', to: META_NUMBER_ID, threadId: '+16505551234', at: '2025-06-08T20:59:43.000Z' },
  )
  assert.equal(e.kind === 'text' && e.text, 'Does it come in another color?')
})

test('WhatsApp: a template button and an interactive button or list choice arrive as the words on it', () => {
  const button = one(waHook([waMsg({ type: 'button', context: { from: '15550783881', id: 'wamid.Q1' }, button: { text: 'Yes, book it', payload: 'BOOK' } })]))
  assert.deepEqual(button.kind === 'text' && [button.text, button.replyTo], ['Yes, book it', 'wamid.Q1'])
  const pressed = one(waHook([waMsg({ type: 'interactive', context: { id: 'wamid.Q2' }, interactive: { type: 'button_reply', button_reply: { id: 'yes', title: 'Yes' } } })]))
  assert.deepEqual(pressed.kind === 'text' && [pressed.text, pressed.replyTo], ['Yes', 'wamid.Q2'])
  const picked = one(waHook([waMsg({ type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'row2', title: 'Tomorrow 8pm', description: 'Table for two' } } })]))
  assert.equal(picked.kind === 'text' && picked.text, 'Tomorrow 8pm')
  assert.equal(picked.kind === 'text' && picked.pick, 'row2', 'the row it picked, by id, whatever its cut title')
  assert.equal(picked.kind === 'text' && picked.replyTo, undefined)
  // An interactive reply of a kind it does not read (a flow's form) is passed over, not guessed at.
  assert.deepEqual(parseWhatsApp(waHook([waMsg({ type: 'interactive', interactive: { type: 'nfm_reply', nfm_reply: { response_json: '{}' } } })]) as never), [])
})

test('WhatsApp: photos, videos, documents and stickers are text with the file; a plain audio file is not a voice note', () => {
  const photo = one(waHook([waMsg({ type: 'image', image: { caption: 'this one?', mime_type: 'image/jpeg', sha256: 'abc', id: '1003383421387256' } })]))
  assert.deepEqual(photo.kind === 'text' && [photo.text, photo.attachments], ['this one?', [{ url: 'wa-media:1003383421387256', mime: 'image/jpeg' }]])
  const video = one(waHook([waMsg({ type: 'video', video: { mime_type: 'video/mp4', id: 'v1' } })]))
  assert.deepEqual(video.kind === 'text' && [video.text, video.attachments], ['', [{ url: 'wa-media:v1', mime: 'video/mp4' }]])
  const doc = one(waHook([waMsg({ type: 'document', document: { caption: 'June bill', filename: 'invoice.pdf', mime_type: 'application/pdf', id: 'd1' } })]))
  assert.deepEqual(doc.kind === 'text' && [doc.text, doc.attachments], ['June bill', [{ url: 'wa-media:d1', mime: 'application/pdf', name: 'invoice.pdf' }]])
  const sticker = one(waHook([waMsg({ type: 'sticker', sticker: { mime_type: 'image/webp', id: 's1', animated: false } })]))
  assert.deepEqual(sticker.kind === 'text' && sticker.attachments, [{ url: 'wa-media:s1', mime: 'image/webp' }])
  const song = one(waHook([waMsg({ type: 'audio', audio: { mime_type: 'audio/mpeg', id: 'a1', voice: false } })]))
  assert.deepEqual(song.kind === 'text' && [song.text, song.attachments], ['', [{ url: 'wa-media:a1', mime: 'audio/mpeg' }]])
  const note = one(waHook([waMsg({ type: 'audio', audio: { mime_type: 'audio/ogg; codecs=opus', id: 'a2', voice: true } })]))
  assert.deepEqual(note.kind === 'voice_note' && note.audio, { url: 'wa-media:a2', mime: 'audio/ogg; codecs=opus' })
  // A file without a type named is still a file.
  const bare = one(waHook([waMsg({ type: 'document', document: { id: 'd2' } })]))
  assert.equal(bare.kind === 'text' && bare.attachments?.[0]?.mime, 'application/octet-stream')
})

test('WhatsApp: a location is its point; a reaction taken back is nothing', () => {
  const at = one(waHook([waMsg({ type: 'location', location: { latitude: 37.483307, longitude: -122.148981, name: 'Philz Coffee', address: '101 Forest Ave, Palo Alto' } })]))
  assert.deepEqual(at.kind === 'location' && [at.lat, at.lon], [37.483307, -122.148981])
  const put = one(waHook([waMsg({ type: 'reaction', reaction: { message_id: 'wamid.OUT1', emoji: '❤️' } })]))
  assert.deepEqual(put.kind === 'reaction' && [put.emoji, put.target], ['❤️', 'wamid.OUT1'])
  // Meta sends a removed reaction with no emoji.
  assert.deepEqual(parseWhatsApp(waHook([waMsg({ type: 'reaction', reaction: { message_id: 'wamid.OUT1' } })]) as never), [])
  assert.deepEqual(parseWhatsApp(waHook([waMsg({ type: 'reaction', reaction: { message_id: 'wamid.OUT1', emoji: '' } })]) as never), [])
})

test('WhatsApp: a number change and a user-id change both carry the new identity', () => {
  const renumbered = one(waHook([waMsg({ type: 'system', system: { body: 'User A changed from 16505551234 to 16505559999', wa_id: '16505559999', type: 'user_changed_number', user_id: 'US.NEW', previous_user_id: 'US.OLD' } })]))
  assert.deepEqual(renumbered.kind === 'identity_changed' && [renumbered.bsuid, renumbered.previousBsuid, renumbered.newFrom], ['US.NEW', 'US.OLD', '+16505559999'])
  const newId = one(waHook([waMsg({ type: 'system', system: { type: 'user_changed_user_id', user_id: 'US.NEWER', previous_user_id: 'US.NEW' } })]))
  assert.deepEqual(newId.kind === 'identity_changed' && [newId.bsuid, newId.previousBsuid, newId.newFrom], ['US.NEWER', 'US.NEW', undefined])
  // Other system notices (a security code change) are not identity changes.
  assert.deepEqual(parseWhatsApp(waHook([waMsg({ type: 'system', system: { type: 'customer_identity_changed', body: 'security code changed' } })]) as never), [])
})

test('WhatsApp: a call offered by the person is a call event with its SDP; anything else on the calls field is not', () => {
  const calls = (list: unknown[]) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'calls', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: META_NUMBER_ID }, calls: list } }] }] })
  const offer = { id: 'wacid.ABGGFlA5', to: '15550783881', from: '16505551234', from_user_id: 'US.1', event: 'connect', timestamp: '1749416383', direction: 'USER_INITIATED', session: { sdp_type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' } }
  const [c] = parseWhatsApp(calls([offer]) as never)
  assert.deepEqual(c, { id: 'call:wacid.ABGGFlA5', channel: 'whatsapp', from: '16505551234', bsuid: 'US.1', threadId: '16505551234', at: new Date(1749416383000), kind: 'call', callId: 'wacid.ABGGFlA5', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' })
  // A caller with a username and no number shared is threaded by their user id.
  const [hidden] = parseWhatsApp(calls([{ ...offer, from: undefined, session: undefined }]) as never)
  assert.deepEqual([hidden!.threadId, hidden!.kind === 'call' && hidden!.sdp], ['bsuid:US.1', undefined])
  // The end of a call, and a call Impulse placed, are not calls arriving.
  assert.deepEqual(parseWhatsApp(calls([{ ...offer, event: 'terminate', status: 'COMPLETED' }, { ...offer, direction: 'BUSINESS_INITIATED' }]) as never), [])
})

test('WhatsApp: delivery receipts, unknown kinds, other fields and empty bodies produce nothing', () => {
  const receipts = waHook([], [], { statuses: [{ id: 'wamid.OUT1', status: 'delivered', timestamp: '1749416383', recipient_id: '16505551234' }] })
  assert.deepEqual(parseWhatsApp(receipts as never), [])
  for (const m of [
    { type: 'unsupported', errors: [{ code: 131051, title: 'Message type unknown' }] },
    { type: 'contacts', contacts: [{ name: { formatted_name: 'Ravi' }, phones: [{ phone: '+919800000000' }] }] },
    { type: 'order', order: { catalog_id: '1', product_items: [] } },
  ]) assert.deepEqual(parseWhatsApp(waHook([waMsg(m)]) as never), [], m.type)
  assert.deepEqual(parseWhatsApp({ object: 'whatsapp_business_account', entry: [{ id: 'x', changes: [{ field: 'account_update', value: { event: 'VERIFIED_ACCOUNT' } }] }] } as never), [])
  assert.deepEqual(parseWhatsApp({} as never), [])
  assert.deepEqual(parseWhatsApp({ entry: [{ id: 'x' }] } as never), [])
  assert.deepEqual(parseWhatsApp({ entry: [{ changes: [{ field: 'messages' }] }] } as never), [])
})

test('WhatsApp: a webhook carrying several people\'s messages matches each to its own contact', () => {
  const body = waHook(
    [waMsg({ from: '16505551234', id: 'w1', type: 'text', text: { body: 'one' } }), waMsg({ from: '447700900123', id: 'w2', type: 'text', text: { body: 'two' } }), waMsg({ from: undefined, from_user_id: 'GB.77', id: 'w3', type: 'text', text: { body: 'three' } })],
    [{ profile: { name: 'Sheena' }, wa_id: '16505551234' }, { profile: { name: 'Ollie' }, wa_id: '447700900123' }, { profile: { name: 'Hidden' }, user_id: 'GB.77' }],
  )
  const list = parseWhatsApp(body as never)
  assert.deepEqual(list.map((e) => [e.id, e.from, e.profileName, e.threadId]), [['w1', '+16505551234', 'Sheena', '+16505551234'], ['w2', '+447700900123', 'Ollie', '+447700900123'], ['w3', '', 'Hidden', 'bsuid:GB.77']])
})

// ---- WhatsApp: outbound -------------------------------------------------------------------------------------

const waOut = (answer?: Parameters<typeof provider>[0]) => {
  const p = provider(answer ?? (() => Response.json({ messaging_product: 'whatsapp', contacts: [{ input: '16505551234', wa_id: '16505551234' }], messages: [{ id: 'wamid.OUT' }] })))
  return { ...p, ch: new WhatsAppChannel({ token: 'test-token', phoneNumberId: META_NUMBER_ID, fetch: p.f }) }
}

test('WhatsApp: sends text with link previews, files by link with their caption and name, voice notes as audio', async () => {
  const { ch, calls } = waOut()
  assert.deepEqual(await ch.send('+16505551234', { kind: 'text', text: 'See https://impulse.you' }), { messageId: 'wamid.OUT' })
  await ch.send('+16505551234', { kind: 'text', text: 'Your ticket', attachments: [{ url: 'https://files.impulse.you/t.pdf', mime: 'application/pdf', name: 'ticket.pdf' }], replyTo: 'wamid.IN' })
  await ch.send('+16505551234', { kind: 'text', text: 'Here', attachments: [{ url: 'https://files.impulse.you/p.jpg', mime: 'image/jpeg' }] })
  await ch.send('+16505551234', { kind: 'text', text: '', attachments: [{ url: 'https://files.impulse.you/v.mp4', mime: 'video/mp4' }] })
  await ch.send('+16505551234', { kind: 'voice_note', audio: { url: 'https://files.impulse.you/n.ogg', mime: 'audio/ogg' }, transcript: 'Booked' })
  assert.equal(calls[0]!.url, `https://graph.facebook.com/v23.0/${META_NUMBER_ID}/messages`)
  assert.equal(calls[0]!.method, 'POST')
  assert.equal(calls[0]!.headers.get('authorization'), 'Bearer test-token')
  assert.deepEqual(calls[0]!.body, { messaging_product: 'whatsapp', recipient_type: 'individual', to: '16505551234', type: 'text', text: { body: 'See https://impulse.you', preview_url: true } })
  assert.deepEqual(calls[1]!.body.document, { link: 'https://files.impulse.you/t.pdf', caption: 'Your ticket', filename: 'ticket.pdf' })
  assert.deepEqual(calls[1]!.body.context, { message_id: 'wamid.IN' })
  assert.deepEqual([calls[2]!.body.type, calls[2]!.body.image], ['image', { link: 'https://files.impulse.you/p.jpg', caption: 'Here' }])
  assert.deepEqual([calls[3]!.body.type, calls[3]!.body.video], ['video', { link: 'https://files.impulse.you/v.mp4' }], 'no empty caption')
  assert.deepEqual([calls[4]!.body.type, calls[4]!.body.audio], ['audio', { link: 'https://files.impulse.you/n.ogg', voice: true }], 'a voice message, not a plain audio file')
})

test('WhatsApp: a text sent with an audio file keeps its words', async () => {
  const { ch, calls } = waOut()
  // Every reply goes out through deliver(), which sends the words a channel's file cannot carry.
  await deliver(ch, '+16505551234', { kind: 'text', text: 'The recording from the call', attachments: [{ url: 'https://files.impulse.you/r.mp3', mime: 'audio/mpeg' }] })
  assert.ok(calls.some((c) => JSON.stringify(c.body).includes('The recording from the call')), 'the words go out with or beside the audio')
  // The words come first, as a caption would read, then the audio.
  assert.deepEqual(calls.map((c) => c.body.type), ['text', 'audio'])
})

test('WhatsApp: a contact card goes nowhere; read receipts and typing never throw; a refusal names the error', async () => {
  const { ch, calls } = waOut((_s, n) => (n === 1 ? Response.json({ error: { message: 'boom' } }, { status: 500 }) : Response.json({ error: { message: '(#131047) Re-engagement message', code: 131047 } }, { status: 400 })))
  assert.deepEqual(await ch.send('+16505551234', { kind: 'contact_card' }), { messageId: '' })
  assert.equal(calls.length, 0)
  await ch.typing('wamid.IN')
  assert.deepEqual(calls[0]!.body, { messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.IN', typing_indicator: { type: 'text' } })
  await assert.rejects(ch.send('+16505551234', { kind: 'text', text: 'hi' }), { message: `WhatsApp ${META_NUMBER_ID}/messages 400: (#131047) Re-engagement message` })
  // An error with no message is still told in full.
  const { ch: odd } = waOut(() => Response.json({ weird: true }, { status: 502 }))
  await assert.rejects(odd.send('+16505551234', { kind: 'text', text: 'hi' }), /502: \{"weird":true\}/)
})

test('WhatsApp: downloads media in two steps with the token, and answers, rejects and codes calls', async () => {
  const { ch, calls } = waOut((s) => {
    if (s.url.endsWith('/1003383421387256')) return Response.json({ url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1003383421387256', mime_type: 'image/jpeg', file_size: 4, id: '1003383421387256' })
    if (s.url.startsWith('https://lookaside.fbsbx.com/')) return new Response(new Uint8Array([1, 2, 3, 4]))
    return Response.json({ messages: [{ id: 'wamid.CODE' }], success: true })
  })
  const got = await ch.media('wa-media:1003383421387256')
  assert.deepEqual([Array.from(got.data), got.mime], [[1, 2, 3, 4], 'image/jpeg'])
  assert.deepEqual(calls.slice(0, 2).map((c) => [c.url.split('?')[0], c.headers.get('authorization')]), [['https://graph.facebook.com/v23.0/1003383421387256', 'Bearer test-token'], ['https://lookaside.fbsbx.com/whatsapp_business/attachments/', 'Bearer test-token']])
  calls.length = 0
  await ch.acceptCall('wacid.1', 'v=0 answer')
  assert.deepEqual(calls.map((c) => [c.url.split('/').pop(), c.body.action, c.body.session]), [['calls', 'pre_accept', { sdp_type: 'answer', sdp: 'v=0 answer' }], ['calls', 'accept', { sdp_type: 'answer', sdp: 'v=0 answer' }]])
  calls.length = 0
  await ch.rejectCall('wacid.2')
  assert.deepEqual(calls[0]!.body, { messaging_product: 'whatsapp', call_id: 'wacid.2', action: 'reject' })
  calls.length = 0
  assert.equal(await ch.sendCode('+16505551234', '482913', 'impulse_signin', 'en'), 'wamid.CODE')
  assert.deepEqual(calls[0]!.body, {
    messaging_product: 'whatsapp', to: '16505551234', type: 'template',
    template: { name: 'impulse_signin', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: '482913' }] }, { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '482913' }] }] },
  })
  // Rejecting a call that already ended is not an error.
  const { ch: gone } = waOut(() => Response.json({ error: { message: 'call not found' } }, { status: 404 }))
  await gone.rejectCall('wacid.3')
})

test('WhatsApp: a media download the provider refuses is not passed on as the file', async () => {
  const { ch } = waOut((s) => (s.url.includes('graph.facebook.com') ? Response.json({ url: 'https://lookaside.fbsbx.com/x', mime_type: 'image/jpeg' }) : new Response('<html>Not Found</html>', { status: 404, headers: { 'content-type': 'text/html' } })))
  await assert.rejects(ch.media('wa-media:expired'))
})

// ---- Telegram -----------------------------------------------------------------------------------------------

const tgFrom = { id: 1111111, is_bot: false, first_name: 'Sam', last_name: 'Rao', username: 'samr', language_code: 'en' }
const tgChat = { id: 1111111, first_name: 'Sam', last_name: 'Rao', username: 'samr', type: 'private' }
const tgMessage = (m: Record<string, unknown>, key: 'message' | 'edited_message' = 'message') => ({ update_id: 10000, [key]: { message_id: 1365, from: tgFrom, chat: tgChat, date: 1441645532, ...m } })
const tgOne = (u: unknown): Inbound => {
  const list = parseTelegram(u as never)
  assert.equal(list.length, 1, JSON.stringify(list))
  return list[0]!
}

test('Telegram: a message is threaded by its chat, named by its sender, and timed by Telegram', () => {
  const e = tgOne(tgMessage({ text: 'book a table for two' }))
  assert.deepEqual(
    { id: e.id, channel: e.channel, from: e.from, threadId: e.threadId, profileName: e.profileName, at: e.at.toISOString(), text: e.kind === 'text' && e.text },
    { id: '1111111:1365', channel: 'telegram', from: '1111111', threadId: '1111111', profileName: 'Sam Rao', at: '2015-09-07T17:05:32.000Z', text: 'book a table for two' },
  )
  const noLast = tgOne(tgMessage({ text: 'hi', from: { id: 2, first_name: 'Asha' } }))
  assert.equal(noLast.profileName, 'Asha')
  const anon = tgOne(tgMessage({ text: 'hi', from: undefined }))
  assert.equal(anon.profileName, undefined)
})

test('Telegram: an album photo is its largest size; documents, music and video come with their type', () => {
  const photo = tgOne(tgMessage({ caption: 'which one?', photo: [{ file_id: 'small', file_unique_id: 'a', width: 90, height: 67 }, { file_id: 'large', file_unique_id: 'b', width: 1280, height: 960 }] }))
  assert.deepEqual(photo.kind === 'text' && [photo.text, photo.attachments], ['which one?', [{ url: 'tg-file:large', mime: 'image/jpeg' }]])
  const doc = tgOne(tgMessage({ document: { file_name: 'bill.pdf', mime_type: 'application/pdf', file_id: 'd1', file_unique_id: 'u' } }))
  assert.deepEqual(doc.kind === 'text' && doc.attachments, [{ url: 'tg-file:d1', mime: 'application/pdf', name: 'bill.pdf' }])
  const song = tgOne(tgMessage({ audio: { duration: 200, mime_type: 'audio/mpeg', file_id: 'a1', title: 'Song' } }))
  assert.deepEqual(song.kind === 'text' && song.attachments, [{ url: 'tg-file:a1', mime: 'audio/mpeg' }], 'a song is a file, not a voice note')
  const video = tgOne(tgMessage({ video: { duration: 5, width: 640, height: 480, file_id: 'v1' } }))
  assert.deepEqual(video.kind === 'text' && video.attachments, [{ url: 'tg-file:v1', mime: 'video/mp4' }])
  const untyped = tgOne(tgMessage({ document: { file_id: 'd2', file_name: 'x' }, audio: { file_id: 'a2' } }))
  assert.deepEqual(untyped.kind === 'text' && untyped.attachments?.map((a) => a.mime), ['application/octet-stream', 'audio/mpeg'])
})

test('Telegram: voice notes, locations and venues; a sticker alone is an empty text', () => {
  const voice = tgOne(tgMessage({ voice: { duration: 3, file_id: 'AwAD', file_unique_id: 'x', file_size: 9000 } }))
  assert.deepEqual(voice.kind === 'voice_note' && voice.audio, { url: 'tg-file:AwAD', mime: 'audio/ogg' })
  const loc = tgOne(tgMessage({ location: { latitude: 12.9716, longitude: 77.5946 } }))
  assert.deepEqual(loc.kind === 'location' && [loc.lat, loc.lon], [12.9716, 77.5946])
  const venue = tgOne(tgMessage({ venue: { location: { latitude: 1, longitude: 2 }, title: 'Cafe', address: 'MG Road' }, location: { latitude: 1, longitude: 2 } }))
  assert.equal(venue.kind, 'location')
  // A live location moving on: Telegram sends each new point as an edit. Sent by the phone, not the person.
  const moved = tgOne(tgMessage({ location: { latitude: 12.98, longitude: 77.6, live_period: 900 }, edit_date: 1441645600 }, 'edited_message'))
  assert.deepEqual(moved.kind === 'location' && [moved.lat, moved.auto], [12.98, 'update'])
  assert.equal(loc.kind === 'location' && loc.auto, undefined, 'a location the person sends is theirs')
  const sticker = tgOne(tgMessage({ sticker: { file_id: 's1', type: 'regular', width: 512, height: 512 } }))
  assert.deepEqual(sticker.kind === 'text' && [sticker.text, sticker.attachments], ['', undefined])
})

test('Telegram: an edit is a new event, apart from the message it changes', () => {
  const first = tgOne(tgMessage({ text: 'book for 7' }))
  const edit = tgOne(tgMessage({ text: 'book for 8', edit_date: 1441645600 }, 'edited_message'))
  assert.equal(edit.id, '1111111:1365:e1441645600')
  assert.notEqual(edit.id, first.id)
  assert.equal(edit.kind === 'text' && edit.text, 'book for 8')
})

test('Telegram: a second edit of the same message is not taken for a repeat of the first', () => {
  const a = tgOne(tgMessage({ text: 'book for 8', edit_date: 1441645600 }, 'edited_message'))
  const b = tgOne(tgMessage({ text: 'book for 9', edit_date: 1441645700 }, 'edited_message'))
  assert.notEqual(a.id, b.id)
  // A reply or a reaction to an edited message still finds the message itself.
  assert.deepEqual([telegramMessageId(a.id), telegramMessageId(b.id), telegramMessageId('1111111:1365:e')], [1365, 1365, 1365])
})

test('Telegram: a reaction is read from its new emoji; one taken back, or a custom or paid one, is nothing', () => {
  const r = (new_reaction: unknown[]) => parseTelegram({ update_id: 3, message_reaction: { chat: tgChat, message_id: 44, user: tgFrom, date: 1441645600, old_reaction: [], new_reaction } } as never)
  assert.deepEqual(r([{ type: 'emoji', emoji: '🔥' }]), [{ id: '1111111:r:44:1441645600', channel: 'telegram', from: '1111111', threadId: '1111111', at: new Date(1441645600000), kind: 'reaction', emoji: '🔥', target: '44' }])
  assert.deepEqual(r([]), [])
  assert.deepEqual(r([{ type: 'custom_emoji', custom_emoji_id: '5368324170671202286' }]), [])
  assert.deepEqual(r([{ type: 'paid' }]), [])
})

test('Telegram: updates it does not read (button presses, being added to a chat) are nothing; a group is one thread', () => {
  assert.deepEqual(parseTelegram({ update_id: 4, callback_query: { id: 'q', from: tgFrom, data: 'x' } } as never), [])
  assert.deepEqual(parseTelegram({ update_id: 5, my_chat_member: { chat: tgChat, from: tgFrom, date: 1 } } as never), [])
  assert.deepEqual(parseTelegram({ update_id: 6 } as never), [])
  // In a group the chat is the group: every member writes into one thread under the group's id.
  const g = tgOne(tgMessage({ text: 'who is in?', chat: { id: -1001234567890, title: 'Trip', type: 'supergroup' } }))
  assert.deepEqual([g.from, g.threadId, g.groupId], ['-1001234567890', '-1001234567890', undefined])
})

const tgOut = (answer?: Parameters<typeof provider>[0]) => {
  const p = provider(answer ?? (() => Response.json({ ok: true, result: { message_id: 77 } })))
  return { ...p, ch: new TelegramChannel('123:TEST', p.f), method: (i: number) => p.calls[i]!.url.split('/').pop() }
}

test('Telegram: photos go as photos and other files as documents, with the caption and the reply', async () => {
  const { ch, calls, method } = tgOut()
  assert.deepEqual(await ch.send('1111111', { kind: 'text', text: 'Here it is', replyTo: '1111111:1365', attachments: [{ url: 'https://files.impulse.you/p.jpg', mime: 'image/jpeg' }] }), { messageId: '77' })
  await ch.send('1111111', { kind: 'text', text: 'Your bill', attachments: [{ url: 'https://files.impulse.you/b.pdf', mime: 'application/pdf' }] })
  await ch.send('1111111', { kind: 'voice_note', audio: { url: 'https://files.impulse.you/n.ogg', mime: 'audio/ogg' }, transcript: 'Done' })
  await ch.send('1111111', { kind: 'text', text: 'plain', replyTo: 'not-a-number' })
  assert.equal(calls[0]!.url, 'https://api.telegram.org/bot123:TEST/sendPhoto')
  assert.deepEqual(calls[0]!.body, { chat_id: '1111111', photo: 'https://files.impulse.you/p.jpg', caption: 'Here it is', reply_parameters: { message_id: 1365, allow_sending_without_reply: true } })
  assert.deepEqual([method(1), calls[1]!.body.document, calls[1]!.body.caption], ['sendDocument', 'https://files.impulse.you/b.pdf', 'Your bill'])
  // A voice note is uploaded, not linked: Telegram keeps a linked one as a voice note only up to 1 MB.
  assert.deepEqual([calls[2]!.url, calls[2]!.method], ['https://files.impulse.you/n.ogg', 'GET'], 'the file is read first')
  assert.equal(method(3), 'sendVoice')
  const form = calls[3]!.body as unknown as FormData
  assert.equal(form.get('chat_id'), '1111111')
  const voice = form.get('voice') as File
  assert.deepEqual([voice.name, voice.type], ['voice.ogg', 'audio/ogg'])
  assert.equal(await voice.text(), JSON.stringify({ ok: true, result: { message_id: 77 } }), 'the bytes it read')
  assert.deepEqual([method(4), calls[4]!.body], ['sendMessage', { chat_id: '1111111', text: 'plain', link_preview_options: { is_disabled: false } }], 'an id Telegram would not know is not sent as a reply')
  assert.deepEqual(await ch.send('1111111', { kind: 'contact_card' }), { messageId: '' })
  assert.equal(calls.length, 5)
})

test('Telegram: a reply longer than Telegram takes goes out in pieces it accepts', async () => {
  const { ch, calls } = tgOut()
  // Every reply goes out through deliver(), which cuts a text to the channel's limit.
  await deliver(ch, '1111111', { kind: 'text', text: 'word '.repeat(1000), replyTo: '1111111:1365' })
  assert.ok(calls.every((c) => String(c.body.text ?? '').length <= 4096), 'each sendMessage within 4096 characters')
  assert.equal(calls.map((c) => c.body.text).join(' '), 'word '.repeat(1000).trim(), 'every word, in order')
  assert.deepEqual(calls.map((c) => !!c.body.reply_parameters), [true, false], 'only the first part answers their message')
})

test('Telegram: refusals are errors with Telegram\'s words; typing never throws; files are fetched by path; the webhook asks for the right updates', async () => {
  const { ch, calls } = tgOut((s) => {
    if (s.url.endsWith('/getFile')) return Response.json({ ok: true, result: { file_id: 'AwAD', file_path: 'voice/file_7.oga' } })
    if (s.url.includes('/file/bot')) return new Response(new Uint8Array([9, 9]), { headers: { 'content-type': 'audio/ogg' } })
    if (s.url.endsWith('/setWebhook')) return Response.json({ ok: true, result: true })
    return Response.json({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' })
  })
  await assert.rejects(ch.send('1111111', { kind: 'text', text: 'hi' }), { message: 'Telegram sendMessage 403: Forbidden: bot was blocked by the user' })
  await ch.typing('1111111')
  assert.deepEqual(calls.at(-1)!.body, { chat_id: '1111111', action: 'typing' })
  const got = await ch.media('tg-file:AwAD')
  assert.deepEqual([Array.from(got.data), got.mime], [[9, 9], 'audio/ogg'])
  assert.deepEqual(calls.at(-2)!.body, { file_id: 'AwAD' })
  assert.equal(calls.at(-1)!.url, 'https://api.telegram.org/file/bot123:TEST/voice/file_7.oga')
  await ch.setWebhook('https://app.impulse.you/api/webhooks/telegram', 'tg-secret')
  assert.deepEqual(calls.at(-1)!.body, { url: 'https://app.impulse.you/api/webhooks/telegram', secret_token: 'tg-secret', allowed_updates: ['message', 'edited_message', 'message_reaction'], drop_pending_updates: false })
})

test('Telegram: a file download Telegram refuses is not passed on as the file', async () => {
  const { ch } = tgOut((s) => (s.url.endsWith('/getFile') ? Response.json({ ok: true, result: { file_path: 'x' } }) : new Response('Not Found', { status: 404 })))
  // Only the status is told: the download address carries the bot's token.
  await assert.rejects(ch.media('tg-file:gone'), { message: 'file download 404' })
})

// ---- Twilio SMS ---------------------------------------------------------------------------------------------

/** The fields Twilio posts for an incoming message. */
const twForm = (extra: Record<string, string> = {}) => ({
  ToCountry: 'US', ToState: 'CA', SmsMessageSid: 'SMa1b2', NumMedia: '0', ToCity: '', FromZip: '', SmsSid: 'SMa1b2', FromState: '', SmsStatus: 'received', FromCity: '',
  Body: 'running late', FromCountry: 'US', To: '+16592157624', ToZip: '', NumSegments: '1', MessageSid: 'SMa1b2', AccountSid: 'ACtest', From: '+15550001111', ApiVersion: '2010-04-01', ...extra,
})

test('Twilio: a text, an MMS with several files, and a shared location', () => {
  const [t] = parseTwilio(twForm())
  assert.deepEqual({ ...t!, at: undefined }, { id: 'SMa1b2', channel: 'sms', from: '+15550001111', to: '+16592157624', threadId: '+15550001111', at: undefined, kind: 'text', text: 'running late' })
  const [mms] = parseTwilio(twForm({ Body: '', NumMedia: '2', MediaUrl0: 'https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages/MM1/Media/ME1', MediaContentType0: 'image/jpeg', MediaUrl1: 'https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages/MM1/Media/ME2' }))
  assert.deepEqual(mms!.kind === 'text' && mms!.attachments, [
    { url: 'https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages/MM1/Media/ME1', mime: 'image/jpeg' },
    { url: 'https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages/MM1/Media/ME2', mime: 'application/octet-stream' },
  ])
  const [loc] = parseTwilio(twForm({ Body: '', Latitude: '37.7749', Longitude: '-122.4194', Address: 'San Francisco' }))
  assert.deepEqual(loc!.kind === 'location' && [loc!.lat, loc!.lon], [37.7749, -122.4194])
  // The older field name for the id, and a count that is not a number.
  const [old] = parseTwilio({ SmsSid: 'SMold', From: '+15550001111', Body: 'x', NumMedia: 'lots' })
  assert.deepEqual([old!.id, old!.kind === 'text' && old!.attachments], ['SMold', undefined])
  const [empty] = parseTwilio({})
  assert.deepEqual([empty!.id, empty!.from, empty!.kind === 'text' && empty!.text], ['', '', ''])
})

const twOut = (answer?: Parameters<typeof provider>[0]) => {
  const p = provider(answer ?? (() => Response.json({ sid: 'SMout', status: 'queued' }, { status: 201 })))
  return { ...p, ch: new TwilioChannel({ sid: 'ACtest', token: 'tw-token', from: '+16592157624', fetch: p.f }) }
}

test('Twilio: sends with the account\'s credentials; reactions and voice notes go as words, with the sound as a file', async () => {
  const { ch, calls } = twOut()
  assert.deepEqual(await ch.send('+15550001111', { kind: 'text', text: 'On my way', attachments: [{ url: 'https://files.impulse.you/m.jpg', mime: 'image/jpeg' }] }), { messageId: 'SMout' })
  await ch.send('+15550001111', { kind: 'reaction', emoji: '👍', target: 'SMa1b2' })
  await ch.send('+15550001111', { kind: 'voice_note', audio: { url: 'https://files.impulse.you/n.mp3', mime: 'audio/mpeg' }, transcript: 'Table booked' })
  assert.deepEqual(await ch.send('+15550001111', { kind: 'contact_card' }), { messageId: '' })
  assert.equal(calls.length, 3)
  assert.equal(calls[0]!.url, 'https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages.json')
  assert.equal(calls[0]!.headers.get('authorization'), 'Basic ' + Buffer.from('ACtest:tw-token').toString('base64'))
  assert.equal(calls[0]!.headers.get('content-type'), 'application/x-www-form-urlencoded')
  assert.deepEqual(calls[0]!.body, { To: '+15550001111', From: '+16592157624', Body: 'On my way', MediaUrl: 'https://files.impulse.you/m.jpg' })
  assert.deepEqual(calls[1]!.body, { To: '+15550001111', From: '+16592157624', Body: '👍' })
  assert.deepEqual(calls[2]!.body, { To: '+15550001111', From: '+16592157624', Body: 'Table booked', MediaUrl: 'https://files.impulse.you/n.mp3' })
})

test('Twilio: a refusal carries Twilio\'s words; media and number setup use the account\'s credentials', async () => {
  const { ch } = twOut(() => Response.json({ code: 21610, message: 'Attempt to send to unsubscribed recipient', status: 400 }, { status: 400 }))
  await assert.rejects(ch.sms('+15550001111', 'hi'), { message: 'Twilio 400: Attempt to send to unsubscribed recipient (#21610)' })
  const { ch: ok, calls } = twOut((s) => (s.url.includes('/Media/') ? new Response(new Uint8Array([7]), { headers: { 'content-type': 'image/png' } }) : Response.json({ sid: 'PN1' })))
  const got = await ok.media('https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages/MM1/Media/ME1')
  assert.deepEqual([Array.from(got.data), got.mime, calls[0]!.headers.get('authorization')], [[7], 'image/png', 'Basic ' + Buffer.from('ACtest:tw-token').toString('base64')])
  await ok.configureNumber('PN1', 'https://app.impulse.you/api/webhooks/twilio/sms', 'https://app.impulse.you/api/webhooks/twilio/voice')
  assert.equal(calls[1]!.url, 'https://api.twilio.com/2010-04-01/Accounts/ACtest/IncomingPhoneNumbers/PN1.json')
  assert.deepEqual(calls[1]!.body, { SmsUrl: 'https://app.impulse.you/api/webhooks/twilio/sms', SmsMethod: 'POST', VoiceUrl: 'https://app.impulse.you/api/webhooks/twilio/voice', VoiceMethod: 'POST' })
  await ok.configureNumber('PN1', 'https://app.impulse.you/api/webhooks/twilio/sms')
  assert.deepEqual(calls[2]!.body, { SmsUrl: 'https://app.impulse.you/api/webhooks/twilio/sms', SmsMethod: 'POST' })
  const { ch: bad } = twOut(() => new Response('{"message":"not found"}', { status: 404 }))
  await assert.rejects(bad.configureNumber('PN9', 'https://x'), /Twilio number config 404/)
})

test('Twilio: a media download Twilio refuses is not passed on as the file', async () => {
  const { ch } = twOut(() => new Response('<TwilioResponse><RestException>Not Found</RestException></TwilioResponse>', { status: 404, headers: { 'content-type': 'application/xml' } }))
  await assert.rejects(ch.media('https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages/MM1/Media/gone'))
})

// ---- Linq (iMessage) ----------------------------------------------------------------------------------------

const lqReceived = (data: Record<string, unknown>) => ({
  event_type: 'message.received', event_id: 'evt_1', created_at: '2026-12-01T10:00:00Z',
  data: { id: 'msg_1', direction: 'inbound', sent_at: '2026-12-01T09:59:58Z', chat: { id: 'chat_1', is_group: false, owner_handle: { handle: '+12052611117' } }, sender_handle: { handle: '+15550001111' }, parts: [{ type: 'text', value: 'hi' }], ...data },
})
const lqOne = (b: unknown): Inbound => {
  const list = parseLinq(b as never)
  assert.equal(list.length, 1, JSON.stringify(list))
  return list[0]!
}

test('Linq: text and links join in order; files keep their names; the time is when it was sent', () => {
  const e = lqOne(lqReceived({ parts: [{ type: 'text', value: 'look at this' }, { type: 'link', value: 'https://example.com/a' }, { type: 'media', url: 'https://cdn.linqapp.com/a.heic', mime_type: 'image/heic', filename: 'IMG_1.HEIC' }, { type: 'media', url: 'https://cdn.linqapp.com/b', content_type: 'image/png' }, { type: 'media', url: 'https://cdn.linqapp.com/c' }] }))
  assert.deepEqual(e.kind === 'text' && [e.text, e.attachments], ['look at this\nhttps://example.com/a', [
    { url: 'https://cdn.linqapp.com/a.heic', mime: 'image/heic', name: 'IMG_1.HEIC' },
    { url: 'https://cdn.linqapp.com/b', mime: 'image/png' },
    { url: 'https://cdn.linqapp.com/c', mime: 'application/octet-stream' },
  ]])
  assert.deepEqual([e.id, e.from, e.to, e.threadId, e.at.toISOString(), e.groupId], ['msg_1', '+15550001111', '+12052611117', 'chat_1', '2026-12-01T09:59:58.000Z', undefined])
  const noTime = lqOne({ ...lqReceived({ sent_at: undefined }) })
  assert.equal(noTime.at.toISOString(), '2026-12-01T10:00:00.000Z', 'the event\'s own time when the message has none')
})

test('Linq: a voice memo alone is a voice note; with words it is a text with the sound attached', () => {
  const memo = lqOne(lqReceived({ parts: [{ type: 'media', url: 'https://cdn.linqapp.com/v.caf', mime_type: 'audio/x-caf' }] }))
  assert.deepEqual(memo.kind === 'voice_note' && memo.audio, { url: 'https://cdn.linqapp.com/v.caf', mime: 'audio/x-caf' })
  const both = lqOne(lqReceived({ parts: [{ type: 'text', value: 'listen' }, { type: 'media', url: 'https://cdn.linqapp.com/v.m4a', mime_type: 'audio/mp4' }] }))
  assert.deepEqual(both.kind === 'text' && [both.text, both.attachments?.length], ['listen', 1])
})

test('Linq: our own messages echoed back, failures and removals are nothing; a member joining a group is', () => {
  assert.deepEqual(parseLinq(lqReceived({ direction: 'outbound' }) as never), [])
  assert.deepEqual(parseLinq({ event_type: 'message.failed', event_id: 'e2', data: { id: 'msg_9', chat: { id: 'chat_1' }, error: 'not delivered' } } as never), [])
  assert.deepEqual(parseLinq({ event_type: 'participant.removed', event_id: 'e3', data: { chat: { id: 'grp_1', is_group: true }, handle: { handle: '+1555' } } } as never), [])
  assert.deepEqual(parseLinq({} as never), [])
  const joined = lqOne({ event_type: 'participant.added', event_id: 'e4', created_at: '2026-12-01T10:00:00Z', data: { chat_id: 'grp_1', handle: { handle: '+15550002222' } } })
  assert.deepEqual({ ...joined, at: undefined }, { id: 'e4', channel: 'imessage', from: '+15550002222', threadId: 'grp_1', at: undefined, kind: 'member_joined', member: '+15550002222', groupId: 'grp_1' })
})

test('Linq: tapbacks become their emoji, a custom emoji stays itself, and a group reaction keeps its group', () => {
  const tap = (d: Record<string, unknown>) => lqOne({ event_type: 'reaction.added', event_id: 'evt_r', created_at: '2026-12-01T10:00:00Z', data: { message_id: 'out_1', chat: { id: 'chat_1' }, sender_handle: { handle: '+15550001111' }, ...d } })
  const want: Record<string, string> = { love: '❤️', like: '👍', dislike: '👎', laugh: '😂', emphasize: '‼️', question: '❓' }
  for (const [type, emoji] of Object.entries(want)) {
    const r = tap({ type })
    assert.deepEqual(r.kind === 'reaction' && [r.emoji, r.target, r.id], [emoji, 'out_1', 'evt_r'], type)
  }
  const custom = tap({ type: 'custom', custom_emoji: '🎉' })
  assert.equal(custom.kind === 'reaction' && custom.emoji, '🎉')
  const unknown = tap({ type: 'sticker' })
  assert.equal(unknown.kind === 'reaction' && unknown.emoji, 'sticker')
  const inGroup = tap({ type: 'like', chat: { id: 'grp_1', is_group: true }, sender_handle: undefined, handle: { handle: '+15550003333' } })
  assert.deepEqual([inGroup.groupId, inGroup.from], ['grp_1', '+15550003333'])
  const byChatId = tap({ type: 'like', chat: undefined, chat_id: 'chat_9' })
  assert.equal(byChatId.threadId, 'chat_9')
})

test('Linq: a place sent as a map link, or by an iPhone arrive or leave automation, is a location; a map link among words stays text', () => {
  const pin = lqOne(lqReceived({ parts: [{ type: 'link', value: 'https://maps.apple.com/?ll=12.9716,77.5946&q=Dropped%20Pin' }] }))
  assert.deepEqual(pin.kind === 'location' && [pin.lat, pin.lon, pin.label, pin.auto, pin.id, pin.threadId], [12.9716, 77.5946, 'Dropped Pin', undefined, 'msg_1', 'chat_1'])
  const google = lqOne(lqReceived({ parts: [{ type: 'text', value: 'https://www.google.com/maps/search/?api=1&query=18.5362,73.8939' }] }))
  assert.deepEqual(google.kind === 'location' && [google.lat, google.lon], [18.5362, 73.8939])
  const at = lqOne(lqReceived({ parts: [{ type: 'link', value: 'https://www.google.com/maps/place/Cafe/@18.5204,73.8567,17z' }] }))
  assert.deepEqual(at.kind === 'location' && [at.lat, at.lon], [18.5204, 73.8567])
  // What the automation on the /shortcut page sends: a word, then the latitude and longitude.
  const arrived = lqOne(lqReceived({ parts: [{ type: 'text', value: 'Arrived 18.5363,73.8940' }] }))
  assert.deepEqual(arrived.kind === 'location' && [arrived.lat, arrived.lon, arrived.auto, arrived.label], [18.5363, 73.894, 'arrive', 'Arrived'])
  const left = lqOne(lqReceived({ parts: [{ type: 'text', value: 'left 18.5363, 73.8940' }] }))
  assert.deepEqual(left.kind === 'location' && [left.auto, left.label], ['leave', 'Left'])
  const comma = lqOne(lqReceived({ parts: [{ type: 'text', value: 'Arrived 18,5363,73,8940' }] }))
  assert.deepEqual(comma.kind === 'location' && [comma.lat, comma.lon], [18.5363, 73.894], 'an iPhone that writes a decimal comma')
  const parked = lqOne(lqReceived({ parts: [{ type: 'text', value: 'Parked -33.8568,151.2153' }] }))
  assert.deepEqual(parked.kind === 'location' && [parked.auto, parked.lat, parked.lon], ['update', -33.8568, 151.2153])
  const inGroup = lqOne(lqReceived({ chat: { id: 'grp_1', is_group: true }, parts: [{ type: 'link', value: 'https://maps.apple.com/?ll=12.9716,77.5946' }] }))
  assert.deepEqual([inGroup.kind, inGroup.groupId], ['location', 'grp_1'])
  // Not a place: words with the link, a link with no coordinates in it, numbers off the globe.
  assert.equal(lqOne(lqReceived({ parts: [{ type: 'text', value: 'meet here?' }, { type: 'link', value: 'https://maps.apple.com/?ll=12.9716,77.5946' }] })).kind, 'text')
  assert.equal(lqOne(lqReceived({ parts: [{ type: 'link', value: 'https://maps.apple.com/?address=MG%20Road' }] })).kind, 'text')
  assert.equal(lqOne(lqReceived({ parts: [{ type: 'text', value: 'Arrived 123,456' }] })).kind, 'text')
  assert.equal(lqOne(lqReceived({ parts: [{ type: 'text', value: 'https://example.com/?ll=12.9716,77.5946' }] })).kind, 'text')
})

test('Linq: a location card (iMessage\'s .loc.vcf) is read for its place; one that cannot be read stays the file it was', async () => {
  const card = 'BEGIN:VCARD\r\nVERSION:3.0\r\nN:;Current Location;;;\r\nFN:Current Location\r\nitem1.URL;type=pref:http://maps.apple.com/?ll=12.971600\\,77.594600&q=12.971600\\,77.594600\r\nitem1.X-ABLabel:map url\r\nEND:VCARD\r\n'
  const sent = (filename = 'CL.loc.vcf') => parseLinq(lqReceived({ parts: [{ type: 'media', url: `https://cdn.linqapp.com/${filename}`, mime_type: 'text/vcard', filename }] }) as never)
  const { f, calls } = provider(() => new Response(card, { headers: { 'content-type': 'text/vcard' } }))
  const [e] = await linqPlaces(sent(), f)
  assert.deepEqual(e!.kind === 'location' && [e!.lat, e!.lon, e!.id, e!.threadId, e!.from], [12.9716, 77.5946, 'msg_1', 'chat_1', '+15550001111'])
  assert.equal(calls[0]!.url, 'https://cdn.linqapp.com/CL.loc.vcf')
  const { f: gone } = provider(() => new Response('', { status: 404 }))
  const [kept] = await linqPlaces(sent(), gone)
  assert.deepEqual(kept!.kind === 'text' && kept!.attachments?.[0]?.name, 'CL.loc.vcf', 'a card that cannot be fetched is kept as the file')
  // A contact card, a photo or a text is not fetched at all.
  const { f: none, calls: asked } = provider()
  await linqPlaces([...sent('Asha.vcf'), ...parseLinq(lqReceived({ parts: [{ type: 'media', url: 'https://cdn.linqapp.com/a.heic', mime_type: 'image/heic' }] }) as never), ...parseLinq(lqReceived({}) as never)], none)
  assert.equal(asked.length, 0)
})

test('Linq: someone starting to share their location with Impulse is read once as where they are', async () => {
  const started = { event_type: 'location.sharing.started', event_id: 'evt_loc', created_at: '2026-12-01T10:00:00Z', data: { shared_by: '+15550001111', shared_with: '+12052611117', began_at: '2026-12-01T10:00:00Z', ends_at: null, chat_id: 'chat_1' } }
  const where = (features: unknown[]) => Response.json({ success: true, data: { type: 'FeatureCollection', features } })
  const them = { type: 'Feature', geometry: { type: 'Point', coordinates: [77.5946, 12.9716] }, properties: { handle: '+15550001111', address: '1 MG Road', locality: 'Bengaluru', updated_at: '2026-12-01T10:00:01Z' } }
  const other = { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: { handle: '+15559990000' } }
  const { ch, path } = lqOut(() => where([other, them]))
  const [e] = await ch.sharedLocation(started)
  assert.deepEqual(path(0), ['GET', '/chats/chat_1/location'])
  assert.deepEqual(e && { ...e, at: e.at.toISOString() }, { id: 'evt_loc', channel: 'imessage', from: '+15550001111', threadId: 'chat_1', at: '2026-12-01T10:00:00.000Z', kind: 'location', lat: 12.9716, lon: 77.5946, address: '1 MG Road', label: 'Bengaluru' })
  const { ch: nobody } = lqOut(() => where([]))
  assert.deepEqual(await nobody.sharedLocation(started), [])
  const { ch: sub, calls } = lqOut(() => Response.json({ signing_secret: 'whsec_x' }))
  await sub.subscribe('https://app.impulse.you/api/webhooks/linq')
  assert.ok(calls[0]!.body.subscribed_events.includes('location.sharing.started'))
})

const lqOut = (answer?: Parameters<typeof provider>[0]) => {
  const p = provider(answer ?? (() => Response.json({ message: { id: 'out_9' } })))
  return { ...p, ch: new LinqChannel('lq-key', p.f), path: (i: number) => [p.calls[i]!.method, p.calls[i]!.url.replace('https://api.linqapp.com/api/partner/v3', '')] }
}

test('Linq: every file of a message goes, effects map to iMessage\'s, voice memos and the contact card have their own calls', async () => {
  const { ch, calls, path } = lqOut()
  assert.deepEqual(await ch.send('chat_1', { kind: 'text', text: 'Both tickets', effect: 'loud', attachments: [{ url: 'https://files.impulse.you/1.pdf', mime: 'application/pdf' }, { url: 'https://files.impulse.you/2.pdf', mime: 'application/pdf' }] }), { messageId: 'out_9' })
  assert.deepEqual(calls[0]!.body, { message: { parts: [{ type: 'text', value: 'Both tickets' }, { type: 'media', url: 'https://files.impulse.you/1.pdf' }, { type: 'media', url: 'https://files.impulse.you/2.pdf' }], effect: { type: 'bubble', name: 'loud' } } })
  assert.equal(calls[0]!.headers.get('authorization'), 'Bearer lq-key')
  await ch.send('chat_1', { kind: 'text', text: '', attachments: [{ url: 'https://files.impulse.you/p.jpg', mime: 'image/jpeg' }] })
  assert.deepEqual(calls[1]!.body.message.parts, [{ type: 'media', url: 'https://files.impulse.you/p.jpg' }], 'no empty text part')
  await ch.send('chat_1', { kind: 'reaction', emoji: '🔥', target: 'msg_1' })
  assert.deepEqual([path(2), calls[2]!.body], [['POST', '/messages/msg_1/reactions'], { operation: 'add', type: 'custom', custom_emoji: '🔥' }])
  await ch.send('chat_1', { kind: 'voice_note', audio: { url: 'https://files.impulse.you/n.m4a', mime: 'audio/mp4' }, transcript: 'x' })
  assert.deepEqual([path(3), calls[3]!.body], [['POST', '/chats/chat_1/voicememo'], { voice_memo_url: 'https://files.impulse.you/n.m4a' }])
  await ch.send('chat_1', { kind: 'contact_card' })
  assert.deepEqual([path(4), calls[4]!.body], [['POST', '/chats/chat_1/share_contact_card'], undefined])
})

test('Linq: opening a chat, typing, naming a group and subscribing; a refusal carries Linq\'s words', async () => {
  const { ch, calls, path } = lqOut((s) => {
    if (s.url.endsWith('/typing')) return new Response('', { status: 204 })
    if (s.url.endsWith('/webhook-subscriptions')) return Response.json({ id: 'sub_1', signing_secret: 'whsec_abc' })
    if (s.method === 'PUT') return new Response('')
    return Response.json({ chat_id: 'chat_new', message: { id: 'msg_new' }, from: '+12052611117' })
  })
  assert.deepEqual(await ch.open('+15550001111', 'Hi, it\'s Impulse'), { chatId: 'chat_new', messageId: 'msg_new', from: '+12052611117' })
  assert.deepEqual(calls[0]!.body, { to: ['+15550001111'], message: { parts: [{ type: 'text', value: 'Hi, it\'s Impulse' }] } })
  await ch.typing('chat_1')
  assert.deepEqual(path(1), ['POST', '/chats/chat_1/typing'])
  await ch.nameGroup('grp_1', 'Goa trip', 'https://files.impulse.you/icon.png')
  assert.deepEqual([path(2), calls[2]!.body], [['PUT', '/chats/grp_1'], { display_name: 'Goa trip', group_chat_icon: 'https://files.impulse.you/icon.png' }])
  assert.equal(await ch.subscribe('https://app.impulse.you/api/webhooks/linq'), 'whsec_abc')
  assert.deepEqual(calls[3]!.body.subscribed_events, ['message.received', 'reaction.added', 'participant.added', 'participant.removed', 'message.failed', 'location.sharing.started'])
  const { ch: bad } = lqOut(() => Response.json({ error: { message: 'chat not found' } }, { status: 404 }))
  await assert.rejects(bad.send('chat_x', { kind: 'text', text: 'hi' }), { message: 'Linq POST /chats/chat_x/messages 404: chat not found' })
  const { ch: rude } = lqOut(() => new Response('', { status: 500 }))
  await assert.rejects(rude.call('GET', '/phone_numbers'), /500: $/)
  // Typing into a chat that is gone is not an error.
  await bad.typing('chat_x')
})

// ---- Email (Resend) -----------------------------------------------------------------------------------------

test('Email: addresses are read bare and lower-case; only our domain\'s, from To and Cc, are the agent\'s', () => {
  assert.equal(bareAddress('  "Shop, Inc." <Orders@Shop.COM> '), 'orders@shop.com')
  assert.equal(bareAddress('Plain@Example.com'), 'plain@example.com')
  assert.deepEqual(agentRecipients({ to: ['Sam <sam@gmail.com>'], cc: ['Sam\'s Impulse <AB12CD@mail.impulse.you>', 'x@mail.impulse.you.evil.com', 'y@notmail.impulse.you'] }, 'mail.impulse.you'), ['ab12cd@mail.impulse.you'])
  assert.deepEqual(agentRecipients({ to: ['a@mail.impulse.you'] }, 'mail.impulse.you'), ['a@mail.impulse.you'])
})

test('Email: a received email becomes a text naming its sender, recipients, subject and thread, with its files by reference', () => {
  const e = emailToInbound({ id: 'em_1', from: 'Shop <orders@shop.com>', to: ['ab12cd@mail.impulse.you'], cc: ['sam@gmail.com'], subject: 'Your order', text: 'It shipped.', messageId: '<m1@shop.com>', attachments: [{ id: 'att_1', filename: 'invoice.pdf', contentType: 'application/pdf' }] }, 'ab12cd@mail.impulse.you')
  assert.deepEqual({ id: e.id, channel: e.channel, from: e.from, to: e.to, threadId: e.threadId }, { id: 'email:em_1', channel: 'email', from: 'orders@shop.com', to: 'ab12cd@mail.impulse.you', threadId: 'orders@shop.com' })
  assert.equal(e.kind === 'text' && e.text, 'Email from Shop <orders@shop.com>\nTo: ab12cd@mail.impulse.you\nCc: sam@gmail.com\nSubject: Your order\nMessage-ID: <m1@shop.com> (to reply in this thread, use agent_email_send with in_reply_to and the other people on cc)\n\nIt shipped.')
  assert.deepEqual(e.kind === 'text' && e.attachments, [{ url: 'resend-att:em_1:att_1', mime: 'application/pdf', name: 'invoice.pdf' }])
  const bare = emailToInbound({ id: 'em_2', from: 'a@b.com', to: [], cc: [], subject: 'Hi', text: '', messageId: '', attachments: [] }, 'x@mail.impulse.you')
  assert.deepEqual(bare.kind === 'text' && [bare.text, bare.attachments], ['Email from a@b.com\nSubject: Hi', undefined])
})

const emOut = (answer?: Parameters<typeof provider>[0]) => {
  const p = provider(answer ?? (() => Response.json({ id: 'em_out' })))
  return { ...p, ch: new EmailChannel('re-key', 'Sam\'s Impulse <ab12cd@mail.impulse.you>', p.f) }
}

test('Email: a reply\'s first line can be its subject; a threaded reply carries In-Reply-To; only text is sent', async () => {
  const { ch, calls } = emOut()
  assert.deepEqual(await ch.send('orders@shop.com', { kind: 'text', text: 'Subject: Order 123 \nPlease cancel it.\nThanks' }), { messageId: 'em_out' })
  assert.deepEqual(calls[0]!.body, { from: 'Sam\'s Impulse <ab12cd@mail.impulse.you>', to: ['orders@shop.com'], subject: 'Order 123', text: 'Please cancel it.\nThanks' })
  assert.equal(calls[0]!.url, 'https://api.resend.com/emails')
  assert.equal(calls[0]!.headers.get('authorization'), 'Bearer re-key')
  await ch.send('orders@shop.com', { kind: 'text', text: 'Thanks, received.', replyTo: '<m1@shop.com>' })
  assert.deepEqual(calls[1]!.body, { from: 'Sam\'s Impulse <ab12cd@mail.impulse.you>', to: ['orders@shop.com'], subject: 'Re: your message', text: 'Thanks, received.', headers: { 'In-Reply-To': '<m1@shop.com>', References: '<m1@shop.com>' } })
  // A subject with no body still sends something.
  await ch.send('orders@shop.com', { kind: 'text', text: 'Subject: Just this' })
  assert.deepEqual([calls[2]!.body.subject, calls[2]!.body.text], ['Just this', 'Subject: Just this'])
  await ch.email('orders@shop.com', 'Re: Order', 'Copying Sam.', { cc: ['sam@gmail.com'] })
  assert.deepEqual(calls[3]!.body.cc, ['sam@gmail.com'])
  for (const m of [{ kind: 'reaction', emoji: '👍', target: 'x' }, { kind: 'contact_card' }] as const) assert.deepEqual(await ch.send('orders@shop.com', m), { messageId: '' })
  assert.equal(calls.length, 4)
  const { ch: bad } = emOut(() => Response.json({ statusCode: 422, message: 'Invalid `to` field.', name: 'validation_error' }, { status: 422 }))
  await assert.rejects(bad.send('not-an-address', { kind: 'text', text: 'x' }), { message: 'Resend /emails 422: Invalid `to` field.' })
})

test('Email: a received email is fetched whole, its HTML read as text when there is no text; attachments are downloaded by their link', async () => {
  const { ch, calls } = emOut((s) => {
    if (s.url.endsWith('/emails/receiving/em_1')) return Response.json({ object: 'email', id: 'em_1', from: 'Shop <orders@shop.com>', to: ['ab12cd@mail.impulse.you'], subject: 'Receipt', html: '<p>Total:</p>\n<b>$12</b>', message_id: '<r1@shop.com>', attachments: [{ id: 'att_1', filename: 'r.pdf', content_type: 'application/pdf', size: 3 }] })
    if (s.url.endsWith('/emails/receiving/em_2')) return Response.json({ object: 'email', id: 'em_2', from: 'a@b.com' })
    if (s.url.endsWith('/attachments/att_1')) return Response.json({ object: 'attachment', id: 'att_1', filename: 'r.pdf', content_type: 'application/pdf', download_url: 'https://inbound-cdn.resend.com/att_1?sig=x' })
    if (s.url.endsWith('/attachments/att_gone')) return Response.json({ id: 'att_gone', download_url: 'https://inbound-cdn.resend.com/gone' })
    if (s.url.startsWith('https://inbound-cdn.resend.com/att_1')) return new Response(new Uint8Array([1, 2, 3]))
    return new Response('expired', { status: 403 })
  })
  assert.deepEqual(await ch.received('em_1'), { id: 'em_1', from: 'Shop <orders@shop.com>', to: ['ab12cd@mail.impulse.you'], cc: [], subject: 'Receipt', text: 'Total: $12', messageId: '<r1@shop.com>', attachments: [{ id: 'att_1', filename: 'r.pdf', contentType: 'application/pdf' }] })
  assert.deepEqual(await ch.received('em_2'), { id: 'em_2', from: 'a@b.com', to: [], cc: [], subject: '', text: '', messageId: '', attachments: [] })
  const got = await ch.media('resend-att:em_1:att_1')
  assert.deepEqual([Array.from(got.data), got.mime], [[1, 2, 3], 'application/pdf'])
  assert.equal(calls.find((c) => c.url.includes('/attachments/'))!.url, 'https://api.resend.com/emails/receiving/em_1/attachments/att_1')
  await assert.rejects(ch.media('resend-att:em_1:att_gone'), /attachment download 403/)
  await assert.rejects(ch.media('wa-media:123'), /not an email attachment/)
})

test('WhatsApp: a choice goes as WhatsApp’s own list, each option with its reason and "Not yet" last', async () => {
  const { ch, calls } = waOut()
  await ch.send('+16505551234', { kind: 'text', text: 'Which slot?\n\n1. Yogesh, Mon 8:20 PM\n2. Nrupul, Tue 8:00 PM', choices: { prompt: 'Which mentor slot should I book for you?', options: [{ id: 'q1:0', title: 'Yogesh, Mon 8:20 PM', description: 'Investor pitch mentor, two days before your call.' }, { id: 'q1:1', title: 'Nrupul, Tuesday at 8:00 in the evening', description: 'x'.repeat(90) }] } })
  const body = calls[0]!.body as Record<string, any>
  assert.equal(body.type, 'interactive')
  assert.equal(body.interactive.type, 'list')
  assert.equal(body.interactive.body.text, 'Which mentor slot should I book for you?')
  const rows = body.interactive.action.sections[0].rows as Array<{ id: string; title: string; description?: string }>
  assert.deepEqual(rows.map((r) => r.id), ['q1:0', 'q1:1', 'not-yet'])
  assert.deepEqual(rows.map((r) => r.title.length <= 24), [true, true, true], 'titles cut to what WhatsApp takes')
  assert.ok(rows[1]!.description!.length <= 72)
  assert.equal(rows[2]!.title, 'Not yet')
})
