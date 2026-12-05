// Notifications and unread counts for Chat: the push routes and sender (src/web/push.ts), how each person keeps
// their chats (src/web/chatstate.ts), and the app as a channel (src/gateway/adapters/app.ts). The push service is
// never called: web-push's own sendNotification is stood in for, so the sender the server really uses is the one
// tested (this file never replaces it with setSender).
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import webpush from 'web-push'
import { api, at, group, hasDb, opts, person, q, row, start, stop, uuid, wipe, withR2 } from './helpers/chat.ts'
import { config } from '../src/config.ts'
import { hasPush, knownService, notify } from '../src/web/push.ts'
import { hide, IMPULSE, isMuted, markRead, messageStates, setStar, setState, unreadIn, unreadTotal } from '../src/web/chatstate.ts'
import { AppChannel, appOpen, appReachable, notificationText, OPEN_MS } from '../src/gateway/adapters/app.ts'
import { deleteObject, putObject } from '../src/storage/r2.ts'

const PUBLIC = 'BOrLKyMiYRrc6mCDbP3RHI1tMkpAWQbdqA6QVc8fh1Np6ZKpoSoXFgHHLFd6uXXEP0DGwzPp9ld4c4hnhUZ5H7A'
const KEYS = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' }
type Sent = { sub: { endpoint: string; keys: { p256dh: string; auth: string } }; payload: Record<string, any>; options: Record<string, any> }
const sent: Sent[] = []
/** What the push service answers next: a status, or an error thrown as web-push throws one. */
let reply: () => Promise<{ statusCode: number }> = async () => ({ statusCode: 201 })
const realSend = webpush.sendNotification

before(async () => {
  webpush.sendNotification = (async (sub: Sent['sub'], payload: string, options: Record<string, any>) => {
    sent.push({ sub, payload: JSON.parse(payload), options })
    return reply()
  }) as unknown as typeof webpush.sendNotification
  await start()
})
beforeEach(async () => {
  config.push.publicKey = PUBLIC
  config.push.privateKey = 'test-private-key'
  sent.length = 0
  reply = async () => ({ statusCode: 201 })
  if (hasDb) await wipe()
})
afterEach(() => {
  config.push.publicKey = PUBLIC
  config.push.privateKey = 'test-private-key'
})
after(async () => {
  webpush.sendNotification = realSend
  await stop()
})

const endpoint = () => `https://fcm.googleapis.com/fcm/send/${uuid()}`
async function subscribe(cookie: string, at = endpoint()) {
  const r = await api('/api/push/subscribe', cookie, { endpoint: at, keys: KEYS })
  assert.equal(r.status, 200)
  return at
}
const subs = async () => q<{ user_id: string; endpoint: string; session_id: string }>(`SELECT user_id, endpoint, session_id FROM push_subscriptions ORDER BY endpoint`)

// ---- The push routes ------------------------------------------------------------------------------------------

test('the push key is given to signed-in people only, and is null while notifications are off', opts, async () => {
  for (const cookie of [undefined, 'imp_s=tok-nobody']) assert.deepEqual([(await api('/api/push/key', cookie)).status], [401])
  for (const path of ['subscribe', 'unsubscribe']) assert.equal((await api(`/api/push/${path}`, undefined, { endpoint: endpoint(), keys: KEYS })).status, 401, path)
  const { cookie } = await person()
  assert.deepEqual((await api('/api/push/key', cookie)).data, { key: PUBLIC })
  config.push.privateKey = undefined
  assert.deepEqual((await api('/api/push/key', cookie)).data, { key: null })
  assert.equal(await subs().then((s) => s.length), 0)
})

test('a device subscribes only with a push service browsers use and keys of the right shape', opts, async () => {
  const { cookie } = await person()
  const bad: Array<[string, unknown]> = [
    ['not a link', { endpoint: 'push me', keys: KEYS }],
    ['not https', { endpoint: 'http://fcm.googleapis.com/fcm/send/x', keys: KEYS }],
    ['a port', { endpoint: 'https://fcm.googleapis.com:8443/fcm/send/x', keys: KEYS }],
    ['a look-alike host', { endpoint: 'https://fcm.googleapis.com.evil.example/x', keys: KEYS }],
    ['too long', { endpoint: `https://fcm.googleapis.com/${'x'.repeat(1000)}`, keys: KEYS }],
    ['no keys', { endpoint: endpoint() }],
    ['no endpoint', { keys: KEYS }],
    ['nothing', ''],
    ['a key that is a number', { endpoint: endpoint(), keys: { ...KEYS, p256dh: 1234567890123456789012 } }],
    ['a short key', { endpoint: endpoint(), keys: { ...KEYS, p256dh: 'short' } }],
    ['a key with other characters', { endpoint: endpoint(), keys: { ...KEYS, auth: 'tBHItJI5+vbpez7K/I4CCXg=' } }],
    ['a key not a string', { endpoint: endpoint(), keys: { ...KEYS, auth: 12345678 } }],
  ]
  for (const [what, body] of bad) {
    const r = await api('/api/push/subscribe', cookie, body)
    assert.deepEqual([r.status, r.data], [400, { error: 'Bad request.' }], what)
  }
  assert.equal((await subs()).length, 0)
  for (const ok of ['https://web.push.apple.com/QGuQ', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-db5p.notify.windows.com/w/?token=x']) await subscribe(cookie, ok)
  assert.equal((await subs()).length, 3)
})

test('which push services are taken: their own hosts over https on the usual port, and nothing like them', () => {
  for (const ok of ['https://web.push.apple.com/x', 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/x', 'https://a.notify.windows.com/x']) assert.ok(knownService(ok), ok)
  for (const no of ['', 'nonsense', 'https://push.apple.com/x', 'https://.push.apple.com/x', 'https://notify.windows.com/x', 'https://fcm.googleapis.com.evil.example/x', 'https://evilfcm.googleapis.com/x', 'https://web.push.apple.com:443x/x', 'https://web.push.apple.com:8443/x', 'wss://fcm.googleapis.com/x']) assert.ok(!knownService(no), no)
})

test('a device signed in as someone else since takes its subscription over; unsubscribing touches only one’s own', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const shared = await subscribe(a.cookie)
  const hers = await subscribe(a.cookie)
  await subscribe(b.cookie, shared)
  const rows = await subs()
  assert.deepEqual(rows.find((s) => s.endpoint === shared)!.user_id, b.u.id, 'the device is now his')
  assert.notEqual(rows.find((s) => s.endpoint === shared)!.session_id, rows.find((s) => s.endpoint === hers)!.session_id)
  // Ben cannot turn off Asha's device; an unsubscribe without an endpoint does nothing.
  assert.equal((await api('/api/push/unsubscribe', b.cookie, { endpoint: hers })).status, 200)
  assert.equal((await api('/api/push/unsubscribe', b.cookie, {})).status, 200)
  assert.equal((await api('/api/push/unsubscribe', b.cookie, '')).status, 200)
  assert.equal((await subs()).length, 2)
  await api('/api/push/unsubscribe', a.cookie, { endpoint: hers })
  await api('/api/push/unsubscribe', a.cookie, { endpoint: shared })
  assert.deepEqual((await subs()).map((s) => s.user_id), [b.u.id], 'hers is gone; the one that is now his stays')
})

// ---- Sending -------------------------------------------------------------------------------------------------

test('a notification goes to each device through web-push, with our keys, a day to live and high urgency', opts, async () => {
  const { u, cookie } = await person()
  const one = await subscribe(cookie)
  const two = await subscribe(cookie)
  assert.equal(await notify(u.id, { title: 'Impulse', body: 'Your table is booked', badge: 2 }), 2)
  assert.deepEqual(sent.map((s) => s.sub.endpoint).sort(), [one, two].sort())
  assert.deepEqual(sent[0]!.sub.keys, KEYS)
  assert.deepEqual(sent[0]!.payload, { url: '/chat', title: 'Impulse', body: 'Your table is booked', badge: 2 }, 'opens the chat unless told otherwise')
  assert.deepEqual(sent[0]!.options, { vapidDetails: { subject: config.push.subject, publicKey: PUBLIC, privateKey: 'test-private-key' }, TTL: 86_400, urgency: 'high', timeout: 15_000 })
  await notify(u.id, { title: 'Trip', body: 'Hi', url: '/chat/g1', tag: 'g1' })
  assert.equal(sent.at(-1)!.payload.url, '/chat/g1')
  // Someone with no devices: nothing is sent.
  const other = await person()
  assert.equal(await notify(other.u.id, { title: 'Impulse', body: 'x' }), 0)
})

test('a device the push service says is gone is removed; a failure or an error leaves it, and neither counts as sent', opts, async () => {
  const { u, cookie } = await person()
  await subscribe(cookie)
  const warned: string[] = []
  const warn = console.warn
  console.warn = (...a: unknown[]) => void warned.push(a.map(String).join(' '))
  try {
    reply = async () => ({ statusCode: 500 })
    assert.equal(await notify(u.id, { title: 'Impulse', body: 'x' }), 0)
    reply = async () => { throw new webpush.WebPushError('server error', 503, {}, '', 'x') }
    assert.equal(await notify(u.id, { title: 'Impulse', body: 'x' }), 0)
    reply = async () => { throw new Error('getaddrinfo ENOTFOUND fcm.googleapis.com') }
    assert.equal(await notify(u.id, { title: 'Impulse', body: 'x' }), 0)
    assert.ok(warned.some((w) => w.startsWith('[push]') && w.includes('ENOTFOUND')), 'an error with no status is written to the log')
    assert.equal((await subs()).length, 1, 'still there after all three')
    assert.equal(await hasPush(u.id), true)
    for (const gone of [404, 410]) {
      await subscribe(cookie)
      reply = async () => { throw new webpush.WebPushError('gone', gone, {}, '', 'x') }
      await notify(u.id, { title: 'Impulse', body: 'x' })
      assert.equal((await subs()).length, 0, `${gone}: removed`)
    }
    assert.equal(await hasPush(u.id), false)
  } finally {
    console.warn = warn
  }
})

test('with notifications off nothing is sent and nobody counts as reachable by them', opts, async () => {
  const { u, cookie } = await person()
  await subscribe(cookie)
  assert.equal(await hasPush(u.id), true)
  config.push.publicKey = undefined
  assert.equal(await hasPush(u.id), false)
  assert.equal(await notify(u.id, { title: 'Impulse', body: 'x' }), 0)
  assert.equal(await appReachable(u.id), false)
  assert.equal(sent.length, 0)
})

// ---- Unread counts ----------------------------------------------------------------------------------------------

test("what is unread in a person's chat with Impulse: only what Impulse sent in the app since they last read", opts, async () => {
  const { u } = await person()
  assert.equal(await unreadIn(u.id, IMPULSE), 0, 'never opened: nothing is news')
  await setState(u.id, IMPULSE, { markedUnread: true })
  assert.equal(await unreadIn(u.id, IMPULSE), 1, 'marked unread before ever reading: one')
  await markRead(u.id, IMPULSE, at(10))
  await row({ userId: u.id, channel: 'app', direction: 'out', body: 'new 1', minutesAgo: 5 })
  await row({ userId: u.id, channel: 'app', direction: 'out', body: 'new 2', minutesAgo: 4 })
  await row({ userId: u.id, channel: 'app', direction: 'out', body: 'before', minutesAgo: 20 })
  await row({ userId: u.id, channel: 'whatsapp', direction: 'out', body: 'alerted on WhatsApp', minutesAgo: 3 })
  await row({ userId: u.id, channel: 'app', direction: 'in', body: 'mine', minutesAgo: 3 })
  await row({ userId: u.id, channel: 'app', direction: 'out', kind: 'reaction', body: '👍', minutesAgo: 3 })
  await row({ userId: u.id, channel: 'app', direction: 'out', kind: 'contact_card', minutesAgo: 3 })
  assert.equal(await unreadIn(u.id, IMPULSE), 2)
  await setState(u.id, IMPULSE, { markedUnread: true })
  assert.equal(await unreadIn(u.id, IMPULSE), 2, 'marked unread with two new: still two')
  await markRead(u.id, IMPULSE)
  assert.equal(await unreadIn(u.id, IMPULSE), 0)
  await setState(u.id, IMPULSE, { markedUnread: true })
  assert.equal(await unreadIn(u.id, IMPULSE), 1, 'marked unread with nothing new: one')
})

test("what is unread in a group: what the others and its Impulse wrote, not one's own, not who joined", opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a, b)
  await markRead(a.u.id, g.id, at(10))
  for (const [body, from, direction, kind] of [['from Ben', b.u.id, 'in', 'text'], ['from Impulse', undefined, 'out', 'text'], ['from Asha', a.u.id, 'in', 'text'], ['Cy joined', b.u.id, 'in', 'member_joined'], ['👍', b.u.id, 'in', 'reaction'], ['no sender', undefined, 'in', 'text']] as const) {
    await row({ userId: null, groupId: g.id, channel: 'app', direction, kind, body, minutesAgo: 5, meta: from ? { from } : {} })
  }
  assert.equal(await unreadIn(a.u.id, g.id), 3, "Ben's, Impulse's, and one whose writer is not known")
})

test('the total leaves out muted and archived chats, groups left behind and groups on other apps', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const [g, muted, archived, left] = [await group('One', a, b), await group('Muted', a, b), await group('Archived', a, b), await group('Left', a, b)]
  const [other] = await q<{ id: string }>(`INSERT INTO groups (id, channel, external_id, name) VALUES ($1, 'imessage', 'chat123', 'Old') RETURNING id`, [uuid()])
  await q(`INSERT INTO group_members (group_id, external_id, user_id) VALUES ($1, $2, $2)`, [other!.id, a.u.id])
  for (const t of [IMPULSE, g.id, muted.id, archived.id, left.id, other!.id]) {
    await markRead(a.u.id, t, at(10))
    await row({ userId: t === IMPULSE ? a.u.id : null, groupId: t === IMPULSE ? null : t, channel: 'app', direction: 'out', body: `news in ${t}`, minutesAgo: 5 })
  }
  await setState(a.u.id, muted.id, { muted: true })
  await setState(a.u.id, archived.id, { archived: true })
  await q(`DELETE FROM group_members WHERE group_id = $1 AND user_id = $2`, [left.id, a.u.id])
  assert.equal(await unreadTotal(a.u.id), 2, 'Impulse and One')
  assert.equal(await isMuted(a.u.id, muted.id), true)
  assert.equal(await isMuted(a.u.id, g.id), false)
  assert.equal(await isMuted(a.u.id, uuid()), false)
  // The route says the same.
  assert.equal((await api('/api/chat/unread', a.cookie)).data.unread, 2)
})

test('stars and deletions are per person; nothing named changes nothing', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const m = await row({ userId: a.u.id, body: 'x', minutesAgo: 1 })
  assert.deepEqual(await messageStates(a.u.id, []), new Map())
  await hide(a.u.id, [])
  await setStar(a.u.id, m, true)
  assert.deepEqual(await messageStates(a.u.id, [m]), new Map([[m, { starred: true, hidden: false }]]))
  await setStar(a.u.id, m, false)
  assert.deepEqual(await messageStates(a.u.id, [m]), new Map([[m, { starred: false, hidden: false }]]))
  await setStar(a.u.id, m, true)
  await hide(a.u.id, [m])
  assert.deepEqual(await messageStates(a.u.id, [m]), new Map([[m, { starred: false, hidden: true }]]), 'deleting takes its star away')
  assert.deepEqual(await messageStates(b.u.id, [m]), new Map(), "Asha's keeping is not Ben's")
})

// ---- The app as a channel -------------------------------------------------------------------------------------

test("a notification's words: the text on one line, cut as a messenger cuts it, or what was sent when there are none", () => {
  const file = (mime: string) => ({ url: 'r2:x', mime })
  assert.equal(notificationText({ kind: 'text', text: 'Your  table\nis   booked' }), 'Your table is booked')
  assert.equal(notificationText({ kind: 'text', text: 'x'.repeat(140) }), 'x'.repeat(140))
  const cut = notificationText({ kind: 'text', text: `${'word '.repeat(27)}and more` })!
  assert.equal(cut, `${'word '.repeat(27)}and…`, 'cut to 139 characters, the space at the end dropped, and an ellipsis')
  assert.ok(cut.length <= 140)
  assert.equal(notificationText({ kind: 'text', text: '', attachments: [file('image/jpeg')] }), 'Photo')
  // One label everywhere (labelOf): a document without a name is a Document.
  assert.equal(notificationText({ kind: 'text', text: '', attachments: [file('application/pdf')] }), 'Document')
  assert.equal(notificationText({ kind: 'text', text: '', attachments: [file('image/jpeg'), file('image/png')] }), '2 files')
  assert.equal(notificationText({ kind: 'text', text: 'look', attachments: [file('image/jpeg')] }), 'look')
  assert.equal(notificationText({ kind: 'text', text: '' }), undefined)
  assert.equal(notificationText({ kind: 'voice_note', audio: file('audio/ogg'), transcript: 'call me' } as never), 'Voice message: call me')
  assert.equal(notificationText({ kind: 'reaction', emoji: '👍', target: 'x' }), undefined)
  assert.equal(notificationText({ kind: 'contact_card' } as never), undefined)
})

test('a message in the app alerts the person only when the chat is closed and not muted, with the unread count', opts, async () => {
  const { u, cookie } = await person()
  await subscribe(cookie)
  const app = new AppChannel()
  await markRead(u.id, IMPULSE, at(10))
  await row({ userId: u.id, channel: 'app', direction: 'out', body: 'unread already', minutesAgo: 5 })
  const { messageId } = await app.send(u.id, { kind: 'text', text: 'Booked' })
  assert.match(messageId, /^[0-9a-f-]{36}$/)
  assert.deepEqual(sent.map((s) => s.payload), [{ url: '/chat', title: 'Impulse', body: 'Booked', tag: u.id, badge: 2 }])
  await app.send(u.id, { kind: 'reaction', emoji: '👍', target: 'x' })
  assert.equal(sent.length, 1, 'a reaction never alerts')
  // Open on screen: it just appears.
  await api('/api/chat', cookie)
  assert.equal(await appOpen(u.id), true)
  assert.equal(await appOpen(u.id, new Date(Date.now() + OPEN_MS + 1)), false, 'a minute without a look: closed')
  await app.send(u.id, { kind: 'text', text: 'seen live' })
  assert.equal(sent.length, 1)
  await api('/api/chat/away', cookie, {})
  await setState(u.id, IMPULSE, { muted: true })
  await app.send(u.id, { kind: 'text', text: 'quietly' })
  assert.equal(sent.length, 1, 'muted')
  assert.equal(await appOpen(uuid()), false, 'nobody by that id')
})

test("a message from a group's Impulse alerts each member who is not looking and has not muted it", opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const c = await person('Cy Doe')
  const g = await group('Goa', a, b, c)
  for (const p of [a, b, c]) await subscribe(p.cookie)
  await api(`/api/chat?thread=${g.id}`, a.cookie) // Asha is looking
  await setState(c.u.id, g.id, { muted: true })
  await new AppChannel().send(g.code, { kind: 'text', text: 'Flights are cheaper on Tuesday' })
  assert.deepEqual(sent.map((s) => s.payload), [{ url: `/chat/${g.id}`, title: 'Goa', body: 'Impulse: Flights are cheaper on Tuesday', tag: g.id, badge: 1 }])
  assert.equal(sent.length, 1, 'Ben only')
  await new AppChannel().send('g_unknowngroup1', { kind: 'text', text: 'nobody' })
  assert.equal(sent.length, 1, 'a group that does not exist has nobody to alert')
})

test('a person can be alerted in the app when the chat is open or notifications are on', opts, async () => {
  const { u, cookie } = await person()
  assert.equal(await appReachable(u.id), false)
  await subscribe(cookie)
  assert.equal(await appReachable(u.id), true)
  await q(`DELETE FROM push_subscriptions`)
  await api('/api/chat', cookie)
  assert.equal(await appReachable(u.id), true)
})

test("the app channel reads a file the person put in the chat from storage, and says when it is not there", withR2, async () => {
  const key = `inbound/test-${uuid()}/${uuid()}.txt`
  await putObject(key, new Uint8Array(Buffer.from('hello')), 'text/plain')
  try {
    const got = await new AppChannel().media(`r2:${key}`)
    assert.deepEqual([Buffer.from(got.data).toString(), got.mime], ['hello', 'text/plain'])
    await assert.rejects(new AppChannel().media(`r2:inbound/test-${uuid()}/missing.txt`), /file not found/)
  } finally {
    await deleteObject(key)
  }
})
