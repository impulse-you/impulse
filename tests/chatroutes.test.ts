// Chat's own routes (src/web/chat.ts), through the server as the screen uses them: what the chat shows for each
// kind of stored message, a page at a time; writing, reacting, searching, keeping, forwarding; groups; and that
// nobody can see or act on a message of another person's or of a group they are not in.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { api, at, group, hasDb, limited, opts, person, q, row, spent, start, stop, uuid, wipe } from './helpers/chat.ts'
import { config } from '../src/config.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { AppChannel } from '../src/gateway/adapters/app.ts'
import { setSender } from '../src/web/push.ts'
import { mediaUrl } from '../src/storage/media.ts'
import { lineOf, PAGE, type ChatItem } from '../src/web/chat.ts'

const pushed: Array<{ endpoint: string; body: Record<string, any> }> = []
before(async () => {
  config.push.publicKey = 'BOrLKyMiYRrc6mCDbP3RHI1tMkpAWQbdqA6QVc8fh1Np6ZKpoSoXFgHHLFd6uXXEP0DGwzPp9ld4c4hnhUZ5H7A'
  config.push.privateKey = 'test-private-key'
  setSender(async (sub, payload) => (pushed.push({ endpoint: sub.endpoint, body: JSON.parse(payload) }), 201))
  await start()
})
beforeEach(async () => {
  pushed.length = 0
  const wa = new FakeChannel('whatsapp')
  const app = new AppChannel()
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'app' ? app : undefined) })
  if (hasDb) await wipe()
})
after(stop)

type Item = ChatItem & Record<string, any>
const items = async (cookie: string, thread?: string): Promise<Item[]> => (await api(`/api/chat${thread ? `?thread=${thread}` : ''}`, cookie)).data.items
const find = (list: Item[], text: string) => list.find((i) => i.text === text)
async function subscribe(cookie: string) {
  const r = await api('/api/push/subscribe', cookie, { endpoint: `https://fcm.googleapis.com/fcm/send/${uuid()}`, keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } })
  assert.equal(r.status, 200)
}
const count = async (sql: string, args: unknown[] = []) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, args))[0]!.n
/** A key in this person's own upload folder, as /api/chat/upload makes them. */
const ownKey = (userId: string, ext: string) => `inbound/${userId}/${uuid()}.${ext}`

const POSTS = ['send', 'react', 'away', 'read', 'state', 'star', 'delete', 'forward', 'groups', 'join', 'leave', 'diag']

// ---- Who may ask ------------------------------------------------------------------------------------------

test('every Chat route is for signed-in people only, and a cookie that names no session is no one', opts, async () => {
  const gets = ['/api/chat', '/api/chats', '/api/chat/unread', '/api/chat/search?q=hello', '/api/chat/starred']
  for (const cookie of [undefined, 'imp_s=tok-nobody']) {
    for (const path of gets) assert.deepEqual([(await api(path, cookie)).status, (await api(path, cookie)).data], [401, { error: 'Please sign in.' }], path)
    for (const path of POSTS) assert.equal((await api(`/api/chat/${path}`, cookie, {})).status, 401, path)
  }
  assert.equal(await count('messages'), 0)
  assert.equal(await count('groups'), 0)
})

test('a body that is not a JSON object is a bad request, not a server error', opts, async () => {
  const { cookie } = await person()
  for (const path of POSTS.filter((p) => p !== 'away' && p !== 'diag')) {
    for (const body of ['not json', 'null']) assert.equal((await api(`/api/chat/${path}`, cookie, body)).status, 400, `${path} with ${body}`)
  }
})

// ---- What the chat shows ----------------------------------------------------------------------------------

test("a link's card shows only what is kept in our storage, and a card without a title is none", opts, async () => {
  const { u, cookie } = await person()
  await row({ userId: u.id, direction: 'out', body: 'See https://bistro.example/menu.', minutesAgo: 5, meta: { preview: { url: 'https://bistro.example/menu', title: 'Menu', site: 'Bistro', image: 'r2:previews/menu.jpg', icon: 'r2:previews/icon.png', description: 'Dinner from six' } } })
  await row({ userId: u.id, direction: 'out', body: 'and https://other.example/a', minutesAgo: 4, meta: { preview: { url: 'https://other.example/a', title: 'Other', image: 'https://other.example/pic.jpg', icon: 'https://other.example/favicon.ico', description: '' } } })
  await row({ userId: u.id, direction: 'out', body: 'then https://blank.example/', minutesAgo: 3, meta: { preview: { url: 'https://blank.example/' } } })
  await row({ userId: u.id, direction: 'out', body: 'no card https://none.example/', minutesAgo: 2, meta: { preview: 'none' } })
  await row({ userId: u.id, direction: 'out', body: 'not yet https://later.example/', minutesAgo: 1 })
  const list = await items(cookie)
  const menu = find(list, 'See https://bistro.example/menu.')!
  assert.equal(menu.link, 'https://bistro.example/menu', 'the full stop is not part of the link')
  assert.deepEqual(menu.preview, { url: 'https://bistro.example/menu', title: 'Menu', site: 'Bistro', image: mediaUrl('previews/menu.jpg'), icon: mediaUrl('previews/icon.png'), description: 'Dinner from six' })
  assert.deepEqual(find(list, 'and https://other.example/a')!.preview, { url: 'https://other.example/a', title: 'Other', site: '', image: 'https://other.example/pic.jpg' }, "an icon on the linked site is never shown: the reader's phone would ask that site for it")
  assert.equal(find(list, 'then https://blank.example/')!.preview, null)
  assert.equal(find(list, 'no card https://none.example/')!.preview, null)
  const later = find(list, 'not yet https://later.example/')!
  assert.ok(!('preview' in later), 'not made yet')
  assert.equal(later.link, 'https://later.example/')
})

test("files show from our storage or a link we sent, with their size, shape, preview and length; a provider's id cannot be shown", opts, async () => {
  const { u, cookie } = await person()
  const pic = ownKey(u.id, 'jpg'), clip = ownKey(u.id, 'mp4'), poster = ownKey(u.id, 'jpg'), raw = ownKey(u.id, 'bin')
  const thumb = `data:image/jpeg;base64,${'A'.repeat(40)}`
  await row({ userId: u.id, body: 'files', minutesAgo: 1, meta: { attachments: [
    { url: `r2:${pic}`, mime: 'image/jpeg', name: 'beach.jpg', size: 2048, w: 1600, h: 1200, thumb, doc: true },
    { url: 'https://cdn.example/menu.pdf', mime: 'application/pdf' },
    { url: 'wamid.HBgLMTIwMjU1NTAxMDEVAgASGBQ', mime: 'image/png' },
    { url: `r2:${clip}`, mime: 'video/mp4', w: 0, h: 10, thumb: 'data:image/png;base64,AAAAAAAAAAAAAAAAAAAAAAAA', seconds: 12, poster: `r2:${poster}` },
    { url: `r2:${raw}`, mime: 5, name: 7, size: 0, poster: 'https://elsewhere.example/p.jpg' },
  ] } })
  const files = find(await items(cookie), 'files')!.files!
  assert.deepEqual(files, [
    { url: mediaUrl(pic), mime: 'image/jpeg', name: 'beach.jpg', size: 2048, w: 1600, h: 1200, thumb, doc: true },
    { url: 'https://cdn.example/menu.pdf', mime: 'application/pdf' },
    { url: mediaUrl(clip), mime: 'video/mp4', seconds: 12, poster: mediaUrl(poster) },
    { url: mediaUrl(raw), mime: 'application/octet-stream' },
  ])
})

test('voice notes, places, e-mails and a member’s Impulse each show as their own kind', opts, async () => {
  const { u, cookie } = await person()
  const note = ownKey(u.id, 'webm')
  const bars = Array.from({ length: 70 }, (_, i) => i)
  await row({ userId: u.id, kind: 'voice_note', body: '[voice note] call me later', minutesAgo: 9, meta: { audio: { url: `r2:${note}`, mime: 'audio/webm', waveform: bars, seconds: 7 } } })
  await row({ userId: u.id, kind: 'voice_note', body: '[voice note] odd shape', minutesAgo: 8, meta: { audio: { url: `r2:${note}`, mime: 'audio/webm', waveform: [1, 'x'], seconds: '7' } } })
  await row({ userId: u.id, kind: 'voice_note', body: '[voice note] sound lost', minutesAgo: 7 })
  await row({ userId: u.id, kind: 'location', body: '[location]', minutesAgo: 6, meta: { lat: 12.97, lon: 77.64, label: 'Cafe', address: '1 Road', forwarded: true } })
  await row({ userId: u.id, kind: 'location', body: '[location]', minutesAgo: 5, meta: { lat: 'north', lon: 1, label: '' } })
  await row({ userId: u.id, kind: 'email', direction: 'out', body: 'To b@y.example: Quote\nPlease see attached.\n', minutesAgo: 4, meta: { attachments: [{ url: 'r2:email/quote.pdf', mime: 'application/pdf', name: 'quote.pdf' }] } })
  await row({ userId: u.id, kind: 'email', body: 'Just a line', minutesAgo: 3 })
  await row({ userId: u.id, kind: 'member_agent', body: "Asha's Impulse: on it", minutesAgo: 2 })
  const list = await items(cookie)
  const voice = list.filter((i) => i.kind === 'voice')
  assert.deepEqual(voice.map((v) => v.text), ['call me later', 'odd shape', 'sound lost'])
  assert.deepEqual(voice[0]!.audio, { url: mediaUrl(note), mime: 'audio/webm', waveform: bars.slice(0, 64), seconds: 7 })
  assert.deepEqual(voice[1]!.audio, { url: mediaUrl(note), mime: 'audio/webm' }, 'a shape with something not a number, and a length not a number, are left out')
  assert.ok(!('audio' in voice[2]!))
  const places = list.filter((i) => i.kind === 'location')
  assert.deepEqual([places[0]!.location, places[0]!.forwarded], [{ lat: 12.97, lon: 77.64, label: 'Cafe', address: '1 Road' }, true])
  assert.ok(!('location' in places[1]!), 'a point that cannot be read is not drawn')
  const [sent, line] = list.filter((i) => i.kind === 'email')
  assert.deepEqual([sent!.channel, sent!.from, sent!.email, sent!.text], ['email', 'impulse', { subject: 'Quote', who: 'b@y.example' }, 'Please see attached.'])
  assert.deepEqual(sent!.files, [{ url: mediaUrl('email/quote.pdf'), mime: 'application/pdf', name: 'quote.pdf' }])
  assert.deepEqual([line!.email, line!.text], [{ subject: 'Just a line', who: '' }, ''])
  const agent = find(list, "Asha's Impulse: on it")!
  assert.deepEqual([agent.kind, agent.from], ['text', 'impulse'])
})

// ---- A page at a time, and quoted replies -------------------------------------------------------------------

async function call(userId: string, minutesAgo: number, direction: 'in' | 'out' = 'in') {
  await q(`INSERT INTO calls (id, user_id, medium, direction, peer, purpose, status, summary, started_at, ended_at) VALUES ($1, $2, 'app', $3, $2, $4, 'ended', 'Them: hi', $5, $6)`, [uuid(), userId, direction, direction === 'in' ? '{}' : '{"person":true}', at(minutesAgo), at(minutesAgo - 1)])
}

test('the chat comes a page at a time, and a call older than the first message is on the last page', opts, async () => {
  const { u, cookie } = await person()
  // m0 is the oldest, an hour ago; m54 the newest. The newest answers m0, which is not on its page.
  for (let i = 0; i < PAGE + 5; i++) await row({ userId: u.id, body: `m${i}`, providerId: `p${i}`, minutesAgo: 60 - i, ...(i === PAGE + 4 ? { replyTo: 'p0' } : {}) })
  await call(u.id, 100)
  await call(u.id, 57.5, 'out')
  await call(u.id, 30)
  const first = await api('/api/chat', cookie)
  assert.equal(first.data.more, true)
  assert.equal(first.data.busy, false)
  const texts = (first.data.items as Item[]).filter((i) => i.kind !== 'call').map((i) => i.text)
  assert.deepEqual(texts, Array.from({ length: PAGE }, (_, i) => `m${i + 5}`))
  assert.equal((first.data.items as Item[]).filter((i) => i.kind === 'call').length, 1, 'only the call within this page')
  assert.deepEqual(find(first.data.items, `m${PAGE + 4}`)!.reply, { id: (await q<{ id: string }>(`SELECT id FROM messages WHERE provider_id = 'p0'`))[0]!.id, text: 'm0', from: 'me' }, 'a quote of a message on an older page')
  const oldest = (first.data.items as Item[])[0]!.at
  const rest = await api(`/api/chat?before=${encodeURIComponent(oldest)}`, cookie)
  assert.equal(rest.data.more, false)
  assert.ok(!('busy' in rest.data), 'an older page says nothing about now')
  assert.deepEqual((rest.data.items as Item[]).map((i) => (i.kind === 'call' ? `call ${i.call!.theyCalled ? 'in' : 'out'}` : i.text)), ['call in', 'm0', 'm1', 'm2', 'call out', 'm3', 'm4'])
  assert.equal((await api('/api/chat?before=yesterday', cookie)).status, 400)
})

test("a quoted reply names what it answers, cut short, and never quotes another person's message", opts, async () => {
  const { u, cookie } = await person()
  const other = await person('Ann Lee')
  await row({ userId: u.id, kind: 'voice_note', body: '[voice note] hello', providerId: 'q-voice', minutesAgo: 9 })
  await row({ userId: u.id, kind: 'location', body: '[location 1,2]', providerId: 'q-place', minutesAgo: 9, meta: { lat: 1, lon: 2 } })
  await row({ userId: u.id, body: '', providerId: 'q-photo', minutesAgo: 9, meta: { attachments: [{ url: 'https://cdn.example/p.jpg', mime: 'image/jpeg' }] } })
  await row({ userId: u.id, direction: 'out', body: 'y'.repeat(300), providerId: 'q-long', minutesAgo: 9 })
  await row({ userId: other.u.id, body: "Ann's secret", providerId: 'q-theirs', minutesAgo: 9 })
  for (const [text, to] of [['re voice', 'q-voice'], ['re place', 'q-place'], ['re photo', 'q-photo'], ['re long', 'q-long'], ['re theirs', 'q-theirs']]) await row({ userId: u.id, body: text, replyTo: to, minutesAgo: 1 })
  const list = await items(cookie)
  const quote = (t: string) => find(list, t)!.reply
  assert.deepEqual([quote('re voice')!.text, quote('re place')!.text, quote('re photo')!.text], ['Voice message', 'Location', 'Photo'])
  assert.deepEqual([quote('re long')!.text, quote('re long')!.from], ['y'.repeat(160), 'impulse'])
  assert.equal(quote('re theirs'), undefined, "another person's message is never quoted")
  assert.ok(!JSON.stringify(list).includes("Ann's secret"))
})

test("a group's chat names who wrote each message, shows members' reactions, and says when its Impulse is busy", opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a, b)
  await q(`UPDATE groups SET picture = '🏖️' WHERE id = $1`, [g.id])
  await api('/api/chat/send', a.cookie, { id: uuid(), text: 'Flights?', thread: g.id })
  await row({ userId: null, groupId: g.id, channel: 'app', body: 'from nobody known', minutesAgo: 0, meta: {} })
  await row({ userId: null, groupId: g.id, channel: 'app', direction: 'out', body: 'Impulse here', minutesAgo: 0 })
  const flights = find(await items(a.cookie, g.id), 'Flights?')!
  assert.equal((await api('/api/chat/react', b.cookie, { id: flights.id, emoji: '👍', thread: g.id })).status, 200)
  const seenByA = await api(`/api/chat?thread=${g.id}`, a.cookie)
  const seenByB = await api(`/api/chat?thread=${g.id}`, b.cookie)
  assert.deepEqual(find(seenByA.data.items, 'Flights?')!.reactions, [{ emoji: '👍', from: b.u.id }])
  assert.deepEqual(find(seenByB.data.items, 'Flights?')!.reactions, [{ emoji: '👍', from: 'me' }])
  assert.equal(find(seenByA.data.items, 'Flights?')!.from, 'me')
  assert.equal(find(seenByB.data.items, 'Flights?')!.from, a.u.id)
  assert.equal(find(seenByA.data.items, 'from nobody known')!.from, 'someone')
  assert.equal(find(seenByA.data.items, 'Impulse here')!.from, 'impulse')
  assert.deepEqual({ ...seenByA.data.info, members: undefined }, { title: 'Trip', picture: '🏖️', isGroup: true, members: undefined, invite: `${config.publicUrl.replace(/\/$/, '')}/chat/join/${g.code}` })
  assert.equal(seenByA.data.busy, true, "the group's Impulse has the message to answer")
  await q(`UPDATE jobs SET done_at = now() WHERE kind = 'group_turn'`)
  assert.equal((await api(`/api/chat?thread=${g.id}`, a.cookie)).data.busy, false)
  // Taking the reaction away takes it off for everyone.
  await api('/api/chat/react', b.cookie, { id: flights.id, emoji: '', thread: g.id })
  assert.equal(find(await items(a.cookie, g.id), 'Flights?')!.reactions, undefined)
  // Someone outside the group sees nothing of it, just as for a group that does not exist.
  const c = await person('Cy Doe')
  const outside = await api(`/api/chat?thread=${g.id}`, c.cookie)
  assert.deepEqual([outside.status, outside.data], [404, { error: 'Not found.' }])
  const missing = await api(`/api/chat?thread=${uuid()}`, c.cookie)
  assert.deepEqual([missing.status, missing.data], [outside.status, outside.data])
  assert.deepEqual([(await api('/api/chat?thread=not-a-group', c.cookie)).status], [404])
})

// ---- Writing -------------------------------------------------------------------------------------------------

test("a voice note keeps the shape and length measured on the device, held to their bounds; one from another person's folder is refused", opts, async () => {
  const { u, cookie } = await person()
  const other = await person('Ann Lee')
  const key = ownKey(u.id, 'webm')
  const shape = [150, -5, 'x', 50.4, ...Array.from({ length: 70 }, () => 20)]
  const r = await api('/api/chat/send', cookie, { id: uuid(), voice: { key, mime: 'audio/webm', waveform: shape, seconds: 4000.4 } })
  assert.equal(r.status, 200)
  const [m] = await q<{ kind: string; meta: { audio: Record<string, unknown> } }>(`SELECT kind, meta FROM messages WHERE user_id = $1 AND kind = 'voice_note'`, [u.id])
  assert.deepEqual(m!.meta.audio, { url: `r2:${key}`, mime: 'audio/webm', waveform: [100, 0, 0, 50, ...Array.from({ length: 60 }, () => 20)], seconds: 3600 })
  const note = (await items(cookie)).find((i) => i.kind === 'voice')!
  assert.deepEqual([note.audio!.waveform!.length, note.audio!.seconds], [64, 3600])
  // Nothing measured: neither is kept.
  await api('/api/chat/send', cookie, { id: uuid(), voice: { key: ownKey(u.id, 'webm'), mime: 'audio/webm', waveform: 'loud', seconds: 'long' } })
  const plain = await q<{ meta: { audio: Record<string, unknown> } }>(`SELECT meta FROM messages WHERE user_id = $1 AND kind = 'voice_note' ORDER BY created_at DESC LIMIT 1`, [u.id])
  assert.deepEqual(Object.keys(plain[0]!.meta.audio).sort(), ['mime', 'url'])
  const theirs = await api('/api/chat/send', cookie, { id: uuid(), voice: { key: ownKey(other.u.id, 'webm'), mime: 'audio/webm' } })
  assert.deepEqual([theirs.status, theirs.data], [400, { error: 'That voice note could not be found. Record it again.' }])
  assert.equal(await count(`messages WHERE kind = 'voice_note'`), 2)
})

test("a file's name, type, size and shape are taken only as far as they are sound", opts, async () => {
  const { u, cookie } = await person()
  const files = [
    { key: ownKey(u.id, 'pdf'), mime: 'not a type', name: 'a "bad"\nname/with\\slashes' + 'z'.repeat(200), size: -5, w: 30000, h: 10 },
    { key: ownKey(u.id, 'jpg'), mime: 'image/jpeg', size: 1234.6, w: 640.4, h: 480, thumb: 'data:image/jpeg;base64,short', doc: 'yes' },
    { key: ownKey(u.id, 'png'), mime: 'image/png', doc: true, seconds: 5, poster: ownKey(u.id, 'jpg') },
  ]
  assert.equal((await api('/api/chat/send', cookie, { id: uuid(), text: 'three files', files })).status, 200)
  const [m] = await q<{ meta: { attachments: Array<Record<string, unknown>> } }>(`SELECT meta FROM messages WHERE body = 'three files'`)
  assert.deepEqual(m!.meta.attachments, [
    { url: `r2:${files[0]!.key}`, mime: 'application/octet-stream', name: `a  bad  name with slashes${'z'.repeat(95)}` },
    { url: `r2:${files[1]!.key}`, mime: 'image/jpeg', size: 1235, w: 640, h: 480 },
    { url: `r2:${files[2]!.key}`, mime: 'image/png', doc: true },
  ], 'a length and a first frame belong to a video only')
  for (const bad of [{ key: 'inbound/../etc/passwd', mime: 'image/png' }, { key: `inbound/${u.id}/x.png` }, null, 'inbound']) {
    const r = await api('/api/chat/send', cookie, { id: uuid(), text: 'bad file', files: [bad] })
    assert.deepEqual([r.status, r.data], [400, { error: 'That file could not be found. Try attaching it again.' }], JSON.stringify(bad))
  }
})

test('a place keeps a tidy name and address; a point off the globe is not a place, and nothing at all is refused', opts, async () => {
  const { u, cookie } = await person()
  const r = await api('/api/chat/send', cookie, { id: uuid(), location: { lat: -33.86, lon: 151.21, label: '  Opera   House ', address: `${'Bennelong Point '.repeat(20)}`, extra: 'dropped' } })
  assert.equal(r.status, 200)
  const [m] = await q<{ meta: Record<string, unknown> }>(`SELECT meta FROM messages WHERE user_id = $1 AND kind = 'location'`, [u.id])
  assert.deepEqual([m!.meta.lat, m!.meta.lon, m!.meta.label], [-33.86, 151.21, 'Opera House'])
  assert.equal((m!.meta.address as string).length, 200)
  assert.ok(!('extra' in m!.meta))
  await api('/api/chat/send', cookie, { id: uuid(), location: { lat: 1, lon: 2, label: '   ', address: 7 } })
  const bare = (await items(cookie)).filter((i) => i.kind === 'location').at(-1)!
  assert.deepEqual(bare.location, { lat: 1, lon: 2 })
  for (const location of [{ lat: 91, lon: 0 }, { lat: 0, lon: 181 }, { lat: '1', lon: 2 }, { lat: 1 }]) {
    const bad = await api('/api/chat/send', cookie, { id: uuid(), location })
    assert.deepEqual([bad.status, bad.data], [400, { error: 'Write something first.' }], JSON.stringify(location))
  }
  // With words beside it, a point off the globe is dropped and the words are sent.
  await api('/api/chat/send', cookie, { id: uuid(), text: 'meet here', location: { lat: 95, lon: 0 } })
  assert.equal((await items(cookie)).find((i) => i.text === 'meet here')!.kind, 'text')
})

test('a group is alerted with what was sent: words, a voice note, a place, a photo, a file, or how many files', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Goa', a, b)
  await subscribe(b.cookie)
  const send = async (body: Record<string, unknown>) => {
    const r = await api('/api/chat/send', a.cookie, { id: uuid(), thread: g.id, ...body })
    assert.equal(r.data.action, 'group')
    return pushed.at(-1)!.body
  }
  const file = (ext: string, mime: string) => ({ key: ownKey(a.u.id, ext), mime })
  assert.equal((await send({ text: 'Beach at 5?' })).body, 'Asha Rao: Beach at 5?')
  assert.equal((await send({ voice: file('webm', 'audio/webm') })).body, 'Asha Rao: Voice message')
  assert.equal((await send({ location: { lat: 15.5, lon: 73.8 } })).body, 'Asha Rao: Location')
  assert.equal((await send({ files: [file('jpg', 'image/jpeg')] })).body, 'Asha Rao: Photo')
  assert.equal((await send({ files: [file('pdf', 'application/pdf')] })).body, 'Asha Rao: Document')
  const last = await send({ files: [file('jpg', 'image/jpeg'), file('pdf', 'application/pdf')] })
  assert.deepEqual([last.body, last.title, last.tag, last.url], ['Asha Rao: 2 files', 'Goa', g.id, `/chat/${g.id}`])
  assert.equal(pushed.length, 6, 'one alert each, to the one member not looking')
  const list = await items(b.cookie, g.id)
  assert.deepEqual(list.filter((i) => i.from === a.u.id && i.kind !== 'note').map((i) => i.kind), ['text', 'voice', 'location', 'text', 'text', 'text'])
  // While Ben has the chat open, and when he has muted it, he is not alerted.
  await api(`/api/chat?thread=${g.id}`, b.cookie)
  await send({ text: 'seen live' })
  await api('/api/chat/away', b.cookie, {})
  await api('/api/chat/state', b.cookie, { thread: g.id, mute: true })
  await send({ text: 'muted' })
  assert.equal(pushed.length, 6)
})

test('a reply in a group quotes a message of that group only', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a, b)
  const h = await group('Other', b)
  await api('/api/chat/send', a.cookie, { id: uuid(), text: 'Hotel booked', thread: g.id })
  await api('/api/chat/send', b.cookie, { id: uuid(), text: 'Elsewhere', thread: h.id })
  const hotel = find(await items(b.cookie, g.id), 'Hotel booked')!
  const elsewhere = find(await items(b.cookie, h.id), 'Elsewhere')!
  await api('/api/chat/send', b.cookie, { id: uuid(), text: 'Great', thread: g.id, replyTo: hotel.id })
  await api('/api/chat/send', b.cookie, { id: uuid(), text: 'Wrong chat', thread: g.id, replyTo: elsewhere.id })
  await api('/api/chat/send', b.cookie, { id: uuid(), text: 'Not an id', thread: g.id, replyTo: 'p0' })
  const list = await items(a.cookie, g.id)
  assert.deepEqual(find(list, 'Great')!.reply, { id: hotel.id, text: 'Hotel booked', from: 'me' })
  assert.equal(find(list, 'Wrong chat')!.reply, undefined)
  assert.equal(find(list, 'Not an id')!.reply, undefined)
})

test("a reaction is refused unless it is an emoji on a message of the person's own chat or group", opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a, b)
  const h = await group('Private', b)
  const mine = await row({ userId: a.u.id, direction: 'out', body: 'Shall I?', providerId: 'r-mine', minutesAgo: 2 })
  await api('/api/chat/send', b.cookie, { id: uuid(), text: 'secret plan', thread: h.id })
  const secret = find(await items(b.cookie, h.id), 'secret plan')!
  const before = await count(`messages WHERE kind = 'reaction'`)
  for (const emoji of ['ok', '<3', '😀'.repeat(9), 'a👍']) {
    const r = await api('/api/chat/react', a.cookie, { id: mine, emoji })
    assert.deepEqual([r.status, r.data], [400, { error: 'Bad request.' }], emoji)
  }
  const cannot = { error: 'That message cannot take a reaction.' }
  for (const [what, body] of [
    ["another group's message", { id: secret.id, emoji: '👍' }],
    ["another group's message named in her own group", { id: secret.id, emoji: '👍', thread: g.id }],
    ['her own chat’s message named in a group', { id: mine, emoji: '👍', thread: g.id }],
    ['no id', { emoji: '👍' }],
  ] as const) {
    const r = await api('/api/chat/react', a.cookie, body)
    assert.deepEqual([r.status, r.data], [400, cannot], what)
  }
  const outside = await api('/api/chat/react', a.cookie, { id: secret.id, emoji: '👍', thread: h.id })
  assert.deepEqual([outside.status, outside.data], [404, { error: 'Not found.' }], 'a group she is not in is not found')
  assert.equal(await count(`messages WHERE kind = 'reaction'`), before, 'nothing was stored for any of them')
  assert.equal((await api('/api/chat/react', a.cookie, { id: mine, emoji: ' 👍 ' })).status, 200)
  assert.deepEqual(find(await items(a.cookie), 'Shall I?')!.reactions, [{ emoji: '👍', from: 'me' }])
})

// ---- Searching, reading, keeping ------------------------------------------------------------------------------

test("a search finds words in the person's own chat and their groups, newest first, and nothing of anyone else's", opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a, b)
  const h = await group('Private', b)
  await row({ userId: a.u.id, body: 'Dinner at 8', minutesAgo: 9 })
  await row({ userId: a.u.id, direction: 'out', body: 'Booked DINNER for two', minutesAgo: 8 })
  await row({ userId: a.u.id, kind: 'email', body: 'From Ola <o@x.example>: Dinner plans\nSee you there', minutesAgo: 7 })
  await row({ userId: a.u.id, kind: 'reaction', body: 'dinner', minutesAgo: 6 })
  const gone = await row({ userId: a.u.id, body: 'dinner deleted', minutesAgo: 5 })
  await row({ userId: null, groupId: g.id, channel: 'app', body: 'dinner in Goa', minutesAgo: 4, meta: { from: b.u.id } })
  await row({ userId: null, groupId: h.id, channel: 'app', body: 'dinner elsewhere', minutesAgo: 3, meta: { from: b.u.id } })
  await row({ userId: b.u.id, body: "Ben's dinner", minutesAgo: 2 })
  await api('/api/chat/delete', a.cookie, { ids: [gone] })
  const search = async (text: string, cookie = a.cookie) => (await api(`/api/chat/search?q=${encodeURIComponent(text)}`, cookie)).data.items as Array<{ text: string; chat: string; thread: string; from: string }>
  const found = await search('  dinner ')
  assert.deepEqual(found.map((i) => [i.text, i.chat, i.thread]), [
    ['dinner in Goa', 'Trip', g.id],
    ['Dinner plans See you there', 'Impulse', 'impulse'],
    ['Booked DINNER for two', 'Impulse', 'impulse'],
    ['Dinner at 8', 'Impulse', 'impulse'],
  ], 'any case, e-mails by subject and words, no reaction, nothing deleted, no group she is not in, nothing of Ben’s own chat')
  assert.equal(found[0]!.from, b.u.id)
  assert.deepEqual(await search('d'), [], 'one letter is not a search')
  assert.deepEqual(await search(''), [])
  // What is typed is looked for as it is: % and _ are not wildcards.
  await row({ userId: a.u.id, body: '50% off today', minutesAgo: 1 })
  await row({ userId: a.u.id, body: '500 off today', minutesAgo: 1 })
  await row({ userId: a.u.id, body: 'file_a.txt and fileXa.txt', minutesAgo: 1 })
  assert.deepEqual((await search('0% off')).map((i) => i.text), ['50% off today'])
  assert.deepEqual((await search('e_a')).map((i) => i.text), ['file_a.txt and fileXa.txt'])
  assert.deepEqual(await search('\\'), [])
  // After leaving the group its messages are no longer hers to search; Ben, in no group of hers, finds only his own.
  await api('/api/chat/leave', a.cookie, { thread: g.id })
  assert.ok(!(await search('dinner')).some((i) => i.chat === 'Trip'))
  const c = await person('Cy Doe')
  await row({ userId: c.u.id, body: 'dinner for one', minutesAgo: 0 })
  assert.deepEqual((await search('dinner', c.cookie)).map((i) => i.text), ['dinner for one'])
})

test("reading, pinning, muting, archiving and marking unread work on a group the person is in, and on nothing else", opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a, b)
  const h = await group('Private', b)
  const row0 = async () => (await api('/api/chats', a.cookie)).data.chats.find((c: { id: string }) => c.id === g.id)
  await api('/api/chat/read', a.cookie, { thread: g.id })
  await api('/api/chat/send', b.cookie, { id: uuid(), text: 'one', thread: g.id })
  await api('/api/chat/send', b.cookie, { id: uuid(), text: 'two', thread: g.id })
  assert.equal((await row0()).unread, 2)
  assert.equal((await api('/api/chat/read', a.cookie, { thread: g.id })).status, 200)
  assert.equal((await row0()).unread, 0)
  await api('/api/chat/state', a.cookie, { thread: g.id, pin: true, mute: true, archive: true, unread: true })
  assert.deepEqual(await row0().then((r) => [r.pinned, r.muted, r.archived, r.unread]), [true, true, true, 1])
  await api('/api/chat/state', a.cookie, { thread: g.id, pin: false, mute: false, archive: false, unread: false })
  const after = await row0()
  assert.deepEqual([after.pinned, after.pinnedAt, after.muted, after.archived, after.unread], [false, undefined, false, false, 0])
  const [s] = await q<{ read_at: Date | null }>(`SELECT read_at FROM chat_state WHERE user_id = $1 AND thread = $2`, [a.u.id, g.id])
  assert.ok(Date.now() - s!.read_at!.getTime() < 60_000, 'marked read: read now')
  const nothing = await api('/api/chat/state', a.cookie, { thread: g.id, pin: 'yes', mute: 1 })
  assert.deepEqual([nothing.status, nothing.data], [400, { error: 'Bad request.' }])
  const states = await count('chat_state WHERE user_id = $1', [a.u.id])
  for (const path of ['read', 'state']) {
    const r = await api(`/api/chat/${path}`, a.cookie, { thread: h.id, pin: true })
    assert.deepEqual([r.status, r.data], [404, { error: 'Not found.' }], path)
  }
  assert.equal(await count('chat_state WHERE user_id = $1', [a.u.id]), states, 'nothing was kept for a group she is not in')
})

test('a star is taken off again, a deleted message loses its star, and a star on something no longer hers is not listed', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a, b)
  const mine = await row({ userId: a.u.id, body: 'keep this', minutesAgo: 3 })
  const other = await row({ userId: a.u.id, body: 'and this', minutesAgo: 2 })
  await api('/api/chat/send', b.cookie, { id: uuid(), text: 'group plan', thread: g.id })
  const plan = find(await items(a.cookie, g.id), 'group plan')!
  const starred = async () => ((await api('/api/chat/starred', a.cookie)).data.items as Item[]).map((i) => [i.text, i.chat, i.thread])
  for (const id of [mine, other, plan.id]) assert.equal((await api('/api/chat/star', a.cookie, { id })).status, 200)
  assert.deepEqual(await starred(), [['group plan', 'Trip', g.id], ['and this', 'Impulse', 'impulse'], ['keep this', 'Impulse', 'impulse']])
  await api('/api/chat/star', a.cookie, { id: mine, on: false })
  assert.equal(find(await items(a.cookie), 'keep this')!.starred, undefined)
  await api('/api/chat/delete', a.cookie, { ids: [other] })
  const [st] = await q<{ starred_at: Date | null; hidden: boolean }>(`SELECT starred_at, hidden FROM message_state WHERE user_id = $1 AND message_id = $2`, [a.u.id, other])
  assert.deepEqual(st, { starred_at: null, hidden: true })
  assert.deepEqual(await starred(), [['group plan', 'Trip', g.id]])
  // Left the group: its starred message is no longer listed. A star kept on another person's message never is.
  await api('/api/chat/leave', a.cookie, { thread: g.id })
  const bens = await row({ userId: b.u.id, body: "Ben's own", minutesAgo: 1 })
  await q(`INSERT INTO message_state (user_id, message_id, starred_at) VALUES ($1, $2, now())`, [a.u.id, bens])
  assert.deepEqual(await starred(), [])
})

test("deleting takes only the person's own messages, and naming none of theirs is not found", opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const mine = await row({ userId: a.u.id, body: 'mine', minutesAgo: 2 })
  const theirs = await row({ userId: b.u.id, body: 'theirs', minutesAgo: 1 })
  for (const ids of [undefined, 'mine', [], ['not-an-id', uuid()], [theirs]]) {
    const r = await api('/api/chat/delete', a.cookie, { ids })
    assert.deepEqual([r.status, r.data], [404, { error: 'Not found.' }], JSON.stringify(ids))
  }
  assert.equal(await count('message_state'), 0)
  const r = await api('/api/chat/delete', a.cookie, { ids: [mine, theirs] })
  assert.deepEqual(r.data, { ok: true, deleted: 1 }, 'her own message only')
  assert.equal(await count('message_state WHERE message_id = $1', [theirs]), 0)
  assert.ok(find(await items(b.cookie), 'theirs'), 'his is untouched')
  assert.equal((await api('/api/chat/star', a.cookie, { id: theirs })).status, 404)
})

test('a message named twice in one delete is deleted once', opts, async () => {
  const { u, cookie } = await person()
  const mine = await row({ userId: u.id, body: 'twice', minutesAgo: 1 })
  const r = await api('/api/chat/delete', cookie, { ids: [mine, mine] })
  assert.equal(r.status, 200)
  assert.deepEqual(r.data, { ok: true, deleted: 1 })
  assert.equal(find(await items(cookie), 'twice'), undefined)
})

// ---- Forwarding ---------------------------------------------------------------------------------------------

const newest = async (where: string, args: unknown[]) => (await q<{ kind: string; body: string; meta: Record<string, any>; group_id: string | null }>(`SELECT kind, body, meta, group_id FROM messages WHERE ${where} ORDER BY created_at DESC LIMIT 1`, args))[0]!

test('a forward carries files kept in our storage, by key or by their link, and leaves out what is not ours', opts, async () => {
  const { u, cookie } = await person()
  const own = ownKey(u.id, 'jpg')
  const shared = `inbound/someone/${uuid()}.pdf`
  const id = await row({ userId: u.id, body: 'the files', minutesAgo: 2, meta: { attachments: [
    { url: `r2:${own}`, mime: 'image/jpeg', name: 'a.jpg', w: 10, h: 10 },
    { url: mediaUrl(shared), name: 'b.pdf' },
    { url: 'https://cdn.example/c.png', mime: 'image/png' },
    { url: 'not a link', mime: 'image/png' },
    { mime: 'image/png', name: 'no link at all' },
  ] } })
  const r = await api('/api/chat/forward', cookie, { id, to: ['impulse'] })
  assert.deepEqual(r.data, { ok: true, sent: 1 })
  const m = await newest(`user_id = $1 AND meta->>'forwarded' = 'true'`, [u.id])
  assert.equal(m.body, 'the files')
  assert.deepEqual(m.meta.attachments, [{ url: `r2:${own}`, mime: 'image/jpeg', name: 'a.jpg', w: 10, h: 10 }, { url: `r2:${shared}`, mime: 'application/octet-stream', name: 'b.pdf' }])
})

test('a voice note, a place and an e-mail are forwarded as what they are, and an empty message cannot be', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a, b)
  await subscribe(b.cookie)
  const note = ownKey(a.u.id, 'webm')
  const voice = await row({ userId: a.u.id, kind: 'voice_note', body: '[voice note] see you', minutesAgo: 4, meta: { audio: { url: `r2:${note}`, mime: 'audio/webm', seconds: 3 } } })
  const silent = await row({ userId: a.u.id, kind: 'voice_note', body: '[voice note]', minutesAgo: 4, meta: { audio: { url: `r2:${note}`, mime: 'audio/webm' } } })
  const place = await row({ userId: a.u.id, kind: 'location', body: '[location]', minutesAgo: 3, meta: { lat: 15.5, lon: 73.8, label: 'Baga Beach', address: 'Goa' } })
  const email = await row({ userId: a.u.id, kind: 'email', body: 'From Ola <o@x.example>: Tickets\nAttached.', minutesAgo: 2 })
  const empty = await row({ userId: a.u.id, body: '', minutesAgo: 1 })
  assert.deepEqual((await api('/api/chat/forward', a.cookie, { id: voice, to: [g.id] })).data, { ok: true, sent: 1 })
  const v = await newest('group_id = $1', [g.id])
  assert.deepEqual([v.kind, v.meta.audio.url, v.meta.forwarded, v.meta.from], ['voice_note', `r2:${note}`, true, a.u.id])
  assert.equal(pushed.at(-1)!.body.body, 'Asha Rao: see you', 'the words of a voice note alert the group')
  await api('/api/chat/forward', a.cookie, { id: silent, to: [g.id] })
  assert.equal(pushed.at(-1)!.body.body, 'Asha Rao: Forwarded message', 'with no words, it says what it is')
  await api('/api/chat/forward', a.cookie, { id: place, to: [g.id] })
  const p = await newest('group_id = $1', [g.id])
  assert.deepEqual([p.kind, p.meta.lat, p.meta.lon, p.meta.label, p.meta.address], ['location', 15.5, 73.8, 'Baga Beach', 'Goa'])
  await api('/api/chat/forward', a.cookie, { id: email, to: ['impulse'] })
  const e = await newest(`user_id = $1 AND meta->>'forwarded' = 'true'`, [a.u.id])
  assert.deepEqual([e.kind, e.body], ['text', 'From Ola <o@x.example>: Tickets\nAttached.'])
  const nothing = await api('/api/chat/forward', a.cookie, { id: empty, to: ['impulse', g.id] })
  assert.deepEqual([nothing.status, nothing.data], [400, { error: 'That message cannot be forwarded.' }])
})

test("a forward goes once to each chat named, only to the person's own chats, and only so many a day", opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a, b)
  const id = await row({ userId: a.u.id, body: 'pass it on', minutesAgo: 1 })
  const copies = () => count(`messages WHERE body = 'pass it on' AND meta->>'forwarded' = 'true'`)
  assert.deepEqual((await api('/api/chat/forward', a.cookie, { id, to: ['impulse', g.id, 'impulse', g.id] })).data, { ok: true, sent: 2 })
  assert.equal(await copies(), 2)
  for (const body of [{ id, to: [] }, { id, to: 'impulse' }, { id }, { id: uuid(), to: ['impulse'] }, { id: 'x', to: ['impulse'] }]) {
    const r = await api('/api/chat/forward', a.cookie, body)
    assert.deepEqual([r.status, r.data], [404, { error: 'Not found.' }], JSON.stringify(body))
  }
  // Ben cannot forward Asha's own message, even into a group they share.
  assert.equal((await api('/api/chat/forward', b.cookie, { id, to: [g.id] })).status, 404)
  // Past the day's allowance: refused, and nothing goes.
  await spent(`forward:${a.u.id}`, 200)
  const over = await limited(() => api('/api/chat/forward', a.cookie, { id, to: ['impulse'] }))
  assert.deepEqual([over.status, over.data], [429, { error: 'Too many forwards today.' }])
  assert.equal(await copies(), 2)
})

test('a forward naming one chat that is not theirs sends to none, and spends none of the day', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const shared = await group('Trip', a, b)
  const bens = await group('Ben only', b)
  const id = await row({ userId: a.u.id, body: 'all or nothing', minutesAgo: 1 })
  const copies = () => count(`messages WHERE body = 'all or nothing' AND meta->>'forwarded' = 'true'`)
  // The good chats come first, so a forward that sends as it goes would have sent to them before the bad one.
  for (const to of [['impulse', shared.id, bens.id], ['impulse', shared.id, uuid()], ['impulse', 'not a chat']]) {
    const r = await limited(() => api('/api/chat/forward', a.cookie, { id, to }))
    assert.deepEqual([r.status, r.data], [404, { error: 'Not found.' }], JSON.stringify(to))
  }
  assert.equal(await copies(), 0, 'nothing went to her own chats either')
  assert.equal((await q(`SELECT 1 FROM limits WHERE key = $1`, [`forward:${a.u.id}`])).length, 0, 'a refused forward is not counted')
})

// ---- Groups ---------------------------------------------------------------------------------------------------

test('a group needs a name, kept tidy and short, and only so many are made a day', opts, async () => {
  const { u, cookie } = await person()
  for (const name of [undefined, '', '   ', 42]) {
    const r = await api('/api/chat/groups', cookie, { name })
    assert.deepEqual([r.status, r.data], [400, { error: 'Give the group a name.' }], String(name))
  }
  const made = await api('/api/chat/groups', cookie, { name: `  Goa \n  trip ${'x'.repeat(80)}` })
  const [g] = await q<{ name: string; external_id: string }>(`SELECT name, external_id FROM groups WHERE id = $1`, [made.data.id])
  assert.equal(g!.name, `Goa trip ${'x'.repeat(51)}`)
  assert.match(g!.external_id, /^g_[A-Za-z0-9_-]{16}$/)
  assert.equal(made.data.invite, `${config.publicUrl.replace(/\/$/, '')}/chat/join/${g!.external_id}`)
  await spent(`groups:${u.id}`, 20)
  const over = await limited(() => api('/api/chat/groups', cookie, { name: 'One more' }))
  assert.deepEqual([over.status, over.data], [429, { error: 'Too many new groups today.' }])
  assert.equal(await count('groups'), 1)
})

test('an invite works only as it was given, joining twice is joining once, and tries are limited', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a)
  for (const code of [undefined, 42, 'g_short', `x_${g.code.slice(2)}`, `g_${'A'.repeat(12)}`, `${g.code}!`]) {
    const r = await api('/api/chat/join', b.cookie, { code })
    assert.deepEqual([r.status, r.data], [404, { error: 'This invite link is not valid.' }], String(code))
  }
  assert.deepEqual((await api('/api/chat/join', b.cookie, { code: g.code })).data, { id: g.id, name: 'Trip' })
  assert.deepEqual((await api('/api/chat/join', b.cookie, { code: g.code })).data, { id: g.id, name: 'Trip' })
  assert.equal(await count(`messages WHERE group_id = $1 AND body = 'Ben joined'`, [g.id]), 1)
  assert.equal(await count('group_members WHERE group_id = $1', [g.id]), 2)
  const c = await person('Cy Doe')
  await spent(`join:${c.u.id}`, 50)
  const over = await limited(() => api('/api/chat/join', c.cookie, { code: g.code }))
  assert.deepEqual([over.status, over.data], [429, { error: 'Too many tries today.' }])
  assert.equal(await count('group_members WHERE group_id = $1', [g.id]), 2)
})

test('leaving needs a group the person is in', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a)
  for (const thread of [undefined, 'impulse', uuid(), g.id]) {
    const r = await api('/api/chat/leave', b.cookie, { thread })
    assert.deepEqual([r.status, r.data], [404, { error: 'Not found.' }], String(thread))
  }
  assert.equal(await count(`messages WHERE body LIKE '% left'`), 0)
  assert.equal(await count('group_members WHERE group_id = $1', [g.id]), 1)
})

test('when the last person exits a group it is deleted with everything said in it, and its invite link stops working', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Trip', a, b)
  const rows = async () => ({
    groups: await count('groups WHERE id = $1', [g.id]),
    members: await count('group_members WHERE group_id = $1', [g.id]),
    messages: await count('messages WHERE group_id = $1', [g.id]),
    states: await count('chat_state WHERE thread = $1', [g.id]),
    stars: await count('message_state s JOIN messages m ON m.id = s.message_id WHERE m.group_id = $1', [g.id]),
    versions: await count('chat_versions WHERE owner = $1 OR thread = $1', [g.id]),
    schedules: await count(`schedules WHERE kind = 'group' AND payload->>'groupId' = $1`, [g.id]),
  })
  const listed = async (cookie: string) => ((await api('/api/chats', cookie)).data.chats as Array<{ id: string; alone?: boolean }>).find((c) => c.id === g.id)
  await api('/api/chat/send', a.cookie, { id: uuid(), text: 'dinner on Friday?', thread: g.id })
  await api('/api/chat/send', b.cookie, { id: uuid(), text: 'yes, at eight', thread: g.id })
  const said = find(await items(a.cookie, g.id), 'yes, at eight')!
  await api('/api/chat/star', a.cookie, { id: said.id })
  await api('/api/chat/state', a.cookie, { thread: g.id, pin: true })
  await q(`INSERT INTO schedules (id, user_id, kind, title, next_run_at, payload) VALUES (gen_random_uuid()::text, $1, 'group', 'Ask who is coming', now() + interval '1 day', $2::jsonb)`, [a.u.id, JSON.stringify({ groupId: g.id })])
  assert.equal((await listed(a.cookie))?.alone, undefined, 'with two in it, exiting is only exiting')
  // Ben exits: Asha is still in it, so the group stays, and she sees that he left.
  const first = await api('/api/chat/leave', b.cookie, { thread: g.id })
  assert.deepEqual([first.status, first.data], [200, { ok: true }])
  assert.equal((await rows()).groups, 1)
  assert.ok(find(await items(a.cookie, g.id), 'Ben left'))
  assert.equal((await listed(a.cookie))?.alone, true, 'now she is told that exiting deletes it')
  // Asha exits, the last one in it: nothing of the group is left.
  const last = await api('/api/chat/leave', a.cookie, { thread: g.id })
  assert.deepEqual([last.status, last.data], [200, { ok: true, deleted: true }])
  assert.deepEqual(await rows(), { groups: 0, members: 0, messages: 0, states: 0, stars: 0, versions: 0, schedules: 0 })
  assert.equal(await listed(a.cookie), undefined)
  // The link that was shared no longer opens anything, for them or for anyone it was passed to.
  const c = await person('Cy Doe')
  for (const who of [a, c]) {
    const j = await api('/api/chat/join', who.cookie, { code: g.code })
    assert.deepEqual([j.status, j.data], [404, { error: 'This invite link is not valid.' }])
  }
})

test('a person who made a group and exits it alone leaves nothing behind', opts, async () => {
  const a = await person('Asha Rao')
  const g = await group('Just me', a)
  const r = await api('/api/chat/leave', a.cookie, { thread: g.id })
  assert.deepEqual(r.data, { ok: true, deleted: true })
  assert.equal(await count('groups WHERE id = $1', [g.id]), 0)
  assert.equal(await count('messages WHERE group_id = $1', [g.id]), 0)
})

// ---- The list of chats --------------------------------------------------------------------------------------

test('the list puts Impulse first, then pinned groups, then the rest by their newest message, each with its last line', opts, async () => {
  const a = await person('Asha Rao')
  const old = await group('Old', a)
  const pinned = await group('Pinned', a)
  const fresh = await group('Fresh', a)
  await q(`UPDATE groups SET picture = '🎉' WHERE id = $1`, [fresh.id])
  await row({ userId: null, groupId: old.id, channel: 'app', kind: 'voice_note', body: '[voice note] hi', minutesAgo: 30, meta: { from: a.u.id, audio: { url: 'https://cdn.example/a.ogg', mime: 'audio/ogg', seconds: 75 } } })
  await row({ userId: null, groupId: pinned.id, channel: 'app', kind: 'location', body: '[location]', minutesAgo: 20, meta: { from: a.u.id, lat: 1, lon: 2, label: 'Baga Beach' } })
  await row({ userId: null, groupId: fresh.id, channel: 'app', body: '', minutesAgo: 10, meta: { from: a.u.id, attachments: [{ url: 'https://cdn.example/v.mp4', mime: 'video/mp4' }] } })
  await api('/api/chat/state', a.cookie, { thread: pinned.id, pin: true })
  const chats = (await api('/api/chats', a.cookie)).data.chats as Array<Record<string, any>>
  assert.deepEqual(chats.map((c) => c.name), ['Impulse', 'Pinned', 'Fresh', 'Old'])
  assert.equal(chats[0]!.last, undefined, 'nothing said with Impulse yet')
  const { at: when, ...line } = chats[1]!.last
  assert.deepEqual(line, { text: 'Baga Beach', kind: 'location', from: 'me' })
  assert.ok(Math.abs(Date.parse(when) - at(20).getTime()) < 5000)
  assert.deepEqual([chats[2]!.picture, chats[2]!.last.text, chats[2]!.last.kind], ['🎉', 'Video', 'video'])
  assert.deepEqual([chats[3]!.last.text, chats[3]!.last.kind, chats[3]!.isGroup], ['1:15', 'voice', true])
  assert.ok(!('picture' in chats[3]!))
})

test("a chat's last line says what kind of thing it was when it has no words", () => {
  const item = (o: Partial<ChatItem>): ChatItem => ({ id: 'x', at: '2026-01-01T00:00:00.000Z', from: 'me', channel: 'app', kind: 'text', text: '', ...o })
  const file = (mime: string, name?: string) => [{ url: 'https://cdn.example/f', mime, ...(name ? { name } : {}) }]
  assert.deepEqual(lineOf(item({ kind: 'voice', audio: { url: 'u', mime: 'audio/ogg', seconds: 9 } })), { text: '0:09', kind: 'voice' })
  assert.deepEqual(lineOf(item({ kind: 'voice', audio: { url: 'u', mime: 'audio/ogg' } })), { text: 'Voice message', kind: 'voice' })
  assert.deepEqual(lineOf(item({ kind: 'voice' })), { text: 'Voice message', kind: 'voice' })
  assert.deepEqual(lineOf(item({ kind: 'location', location: { lat: 1, lon: 2 } })), { text: 'Location', kind: 'location' })
  assert.deepEqual(lineOf(item({ kind: 'email', email: { subject: 'Flight', who: '' } })), { text: 'Flight', kind: 'email' })
  assert.deepEqual(lineOf(item({ kind: 'email' })), { text: 'Email', kind: 'email' })
  assert.deepEqual(lineOf(item({ kind: 'note', text: 'Ben joined' })), { text: 'Ben joined', kind: 'note' })
  assert.deepEqual(lineOf(item({ files: file('image/png') })), { text: 'Photo', kind: 'photo' })
  assert.deepEqual(lineOf(item({ text: 'look', files: file('image/png') })), { text: 'look', kind: 'photo' })
  assert.deepEqual(lineOf(item({ files: file('video/mp4') })), { text: 'Video', kind: 'video' })
  assert.deepEqual(lineOf(item({ files: file('application/pdf', 'menu.pdf') })), { text: 'menu.pdf', kind: 'document' })
  assert.deepEqual(lineOf(item({ files: file('application/pdf') })), { text: 'Document', kind: 'document' })
  assert.deepEqual(lineOf(item({ text: 'hello' })), { text: 'hello', kind: 'text' })
})

// ---- The keyboard report from an owner's phone ----------------------------------------------------------------

async function logged<T>(f: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = []
  const log = console.log
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(' '))
  try {
    return { result: await f(), lines: lines.filter((l) => l.startsWith('[chat-diag]')) }
  } finally {
    console.log = log
  }
}

test("the keyboard report is taken from an owner only, and written to the log cut short", opts, async () => {
  const owner = await person('Owner')
  const someone = await person('Someone')
  const admins = process.env.IMPULSE_ADMIN_PHONES
  process.env.IMPULSE_ADMIN_PHONES = `+19998887777, ${owner.u.phone}`
  try {
    const refused = await logged(() => api('/api/chat/diag', someone.cookie, { h: [1, 2] }))
    assert.deepEqual([refused.result.status, refused.result.data, refused.lines], [404, { error: 'Not found.' }, []])
    const ua = `Phone/${'9'.repeat(300)}`
    const taken = await logged(() => api('/api/chat/diag', owner.cookie, { h: [700, 420], pan: 0 }, { 'user-agent': ua }))
    assert.equal(taken.result.status, 200)
    assert.deepEqual(taken.lines, [`[chat-diag] ${JSON.stringify({ ua: ua.slice(0, 160), h: [700, 420], pan: 0 })}`])
    const empty = await logged(() => api('/api/chat/diag', owner.cookie, ''))
    assert.equal(empty.result.status, 200)
    const big = await logged(() => api('/api/chat/diag', owner.cookie, { samples: 'x'.repeat(15_000) }))
    assert.equal(big.result.status, 200)
    assert.equal(big.lines[0]!.length, '[chat-diag] '.length + 8000, 'a long report is cut at 8,000 characters')
  } finally {
    if (admins === undefined) delete process.env.IMPULSE_ADMIN_PHONES
    else process.env.IMPULSE_ADMIN_PHONES = admins
  }
})

test('a keyboard report longer than 20,000 characters is written cut short, not refused', opts, async () => {
  const owner = await person('Owner')
  const admins = process.env.IMPULSE_ADMIN_PHONES
  process.env.IMPULSE_ADMIN_PHONES = owner.u.phone
  try {
    const r = await logged(() => api('/api/chat/diag', owner.cookie, { samples: 'x'.repeat(25_000) }))
    assert.equal(r.result.status, 200)
    assert.equal(r.lines.length, 1)
  } finally {
    if (admins === undefined) delete process.env.IMPULSE_ADMIN_PHONES
    else process.env.IMPULSE_ADMIN_PHONES = admins
  }
})

// ---- Edges: empty bodies, empty rows, names left out -------------------------------------------------------------

test('a POST with an empty body is answered as one that names nothing', opts, async () => {
  const { u, cookie } = await person()
  const want: Record<string, [number, Record<string, unknown>]> = {
    send: [400, { error: 'Bad request.' }],
    react: [400, { error: 'That message cannot take a reaction.' }],
    read: [200, { ok: true }],
    state: [400, { error: 'Bad request.' }],
    star: [404, { error: 'Not found.' }],
    delete: [404, { error: 'Not found.' }],
    forward: [404, { error: 'Not found.' }],
    groups: [400, { error: 'Give the group a name.' }],
    join: [404, { error: 'This invite link is not valid.' }],
    leave: [404, { error: 'Not found.' }],
  }
  for (const [path, [status, data]] of Object.entries(want)) {
    const r = await api(`/api/chat/${path}`, cookie, '')
    assert.deepEqual([r.status, r.data], [status, data], path)
  }
  assert.equal(await count('messages'), 0)
  assert.deepEqual(await q(`SELECT thread FROM chat_state WHERE user_id = $1`, [u.id]), [{ thread: 'impulse' }], 'read with no thread: their chat with Impulse')
})

test('a row stored with no words and no details shows as an empty message and cannot be forwarded', opts, async () => {
  const { u, cookie } = await person()
  const id = await row({ userId: u.id, body: null, meta: null, minutesAgo: 1 })
  const shown = (await items(cookie)).find((i) => i.id === id)!
  assert.deepEqual({ ...shown, at: undefined }, { id, at: undefined, from: 'me', channel: 'whatsapp', kind: 'text', text: '' })
  const r = await api('/api/chat/forward', cookie, { id, to: ['impulse'] })
  assert.deepEqual([r.status, r.data], [400, { error: 'That message cannot be forwarded.' }])
  // A card with no address, or with no picture or site, and a file with no link.
  await row({ userId: u.id, direction: 'out', body: 'card one', minutesAgo: 0, meta: { preview: { title: 'No address' }, attachments: [{ mime: 'image/png' }] } })
  await row({ userId: u.id, direction: 'out', body: 'card two', minutesAgo: 0, meta: { preview: { url: 'https://plain.example/', title: 'Plain', image: 42 } } })
  const list = await items(cookie)
  assert.equal(find(list, 'card one')!.preview, null)
  assert.ok(!('files' in find(list, 'card one')!))
  assert.deepEqual(find(list, 'card two')!.preview, { url: 'https://plain.example/', title: 'Plain', site: '' })
})

test('calls show how they went: on WhatsApp or by phone, still going, unanswered, or rung by Impulse for something urgent', opts, async () => {
  const { u, cookie } = await person()
  const call = (medium: string, direction: string, status: string, startedMinutesAgo: number, endedMinutesAgo: number | null, purpose = '{}', summary: string | null = null) =>
    q(`INSERT INTO calls (id, user_id, medium, direction, peer, purpose, status, summary, started_at, ended_at) VALUES ($1, $2, $3, $4, 'x', $5, $6, $7, $8, $9)`, [uuid(), u.id, medium, direction, purpose, status, summary, at(startedMinutesAgo), endedMinutesAgo === null ? null : at(endedMinutesAgo)])
  await call('whatsapp', 'in', 'ended', 40, 38, '{}', '  Them: hi  ')
  await call('pstn', 'out', 'no-answer', 30, null, '{"person":true}')
  await call('pstn', 'out', 'ended', 25, 20, '{"purpose":"book a table"}')
  await call('sip', 'in', 'ended', 22, 21)
  await call('app', 'in', 'connected', 2, null)
  await call('app', 'in', 'ringing', 1, null)
  const calls = (await items(cookie)).filter((i) => i.kind === 'call').map((i) => ({ from: i.from, ...i.call! }))
  assert.deepEqual(calls.map((c) => [c.medium, c.from, c.theyCalled, c.answered, c.transcript]), [
    ['whatsapp', 'me', true, true, 'Them: hi'],
    ['phone', 'impulse', false, false, ''],
    ['app', 'me', true, true, ''],
    ['app', 'me', true, false, ''],
  ], 'a call to a business, and one on another line, are not calls with the person')
  assert.deepEqual(calls.map((c) => c.seconds), [120, 0, 120, 0], 'one still going counts up to now; one never answered is no time')
})

test('a person with no name is "Someone" in notes and the last four digits of their number among members', opts, async () => {
  const nameless = await person(null)
  const b = await person('Ben Cole')
  const g = await group('Trip', nameless, b)
  const c = await person(null)
  await api('/api/chat/join', c.cookie, { code: g.code })
  await api('/api/chat/leave', c.cookie, { thread: g.id })
  const seen = await api(`/api/chat?thread=${g.id}`, b.cookie)
  const notes = (seen.data.items as Item[]).filter((i) => i.kind === 'note').map((i) => i.text)
  assert.deepEqual(notes, ['Someone created the group "Trip"', 'Ben joined', 'Someone joined', 'Someone left'])
  assert.deepEqual(seen.data.info.members.map((m: { name: string }) => m.name), [`…${nameless.u.phone.slice(-4)}`, 'Ben Cole'])
})

test('a group without a name is called "Group" wherever it is named', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Ben Cole')
  const g = await group('Soon nameless', a)
  await q(`UPDATE groups SET name = NULL WHERE id = $1`, [g.id])
  assert.deepEqual((await api('/api/chat/join', b.cookie, { code: g.code })).data, { id: g.id, name: 'Group' })
  await subscribe(b.cookie)
  await api('/api/chat/send', a.cookie, { id: uuid(), text: 'unnamed hello', thread: g.id })
  assert.equal(pushed.at(-1)!.body.title, 'Group')
  assert.equal((await api(`/api/chat?thread=${g.id}`, a.cookie)).data.info.title, 'Group')
  assert.equal((await api('/api/chats', a.cookie)).data.chats[1].name, 'Group')
  assert.equal((await api('/api/chat/search?q=unnamed', a.cookie)).data.items[0].chat, 'Group')
  await api('/api/chat/star', a.cookie, { id: find(await items(a.cookie, g.id), 'unnamed hello')!.id })
  assert.equal((await api('/api/chat/starred', a.cookie)).data.items[0].chat, 'Group')
  // An alert whose writer is not known carries the words alone.
  const { alertGroup } = await import('../src/web/chat.ts')
  const [row0] = await q<{ id: string; channel: string; external_id: string; name: string | null }>(`SELECT id, channel, external_id, name FROM groups WHERE id = $1`, [g.id])
  await alertGroup({ id: row0!.id, channel: 'app', externalId: row0!.external_id, name: null, notes: null, picture: null, lastJoinAt: null, createdAt: new Date() }, undefined, 'from nowhere')
  assert.deepEqual([pushed.at(-1)!.body.title, pushed.at(-1)!.body.body], ['Group', 'from nowhere'])
})

test('a reaction with no emoji given takes the person’s away; a search with nothing typed finds nothing', opts, async () => {
  const { u, cookie } = await person()
  const id = await row({ userId: u.id, direction: 'out', body: 'Shall I?', providerId: 'e-1', minutesAgo: 1 })
  await api('/api/chat/react', cookie, { id, emoji: '❤️' })
  assert.deepEqual(find(await items(cookie), 'Shall I?')!.reactions, [{ emoji: '❤️', from: 'me' }])
  assert.equal((await api('/api/chat/react', cookie, { id })).status, 200)
  assert.equal(find(await items(cookie), 'Shall I?')!.reactions, undefined)
  assert.deepEqual((await api('/api/chat/search', cookie)).data, { items: [] })
})

test('a group with nothing said yet sits below the groups with messages, and a sent picture keeps its tiny preview', opts, async () => {
  const a = await person('Asha Rao')
  const quiet = await group('Quiet', a)
  const busy = await group('Busy', a)
  const thumb = `data:image/jpeg;base64,${'Q'.repeat(60)}`
  await api('/api/chat/send', a.cookie, { id: uuid(), thread: busy.id, files: [{ key: ownKey(a.u.id, 'jpg'), mime: 'image/jpeg', thumb }] })
  const chats = (await api('/api/chats', a.cookie)).data.chats as Array<Record<string, any>>
  assert.deepEqual(chats.map((c) => [c.name, c.last?.kind]), [['Impulse', undefined], ['Busy', 'photo'], ['Quiet', undefined]])
  assert.equal(quiet.id, chats[2]!.id)
  const [m] = await q<{ meta: { attachments: Array<{ thumb?: string }> } }>(`SELECT meta FROM messages WHERE group_id = $1 AND kind = 'text'`, [busy.id])
  assert.equal(m!.meta.attachments[0]!.thumb, thumb)
})

test('a keyboard report from a phone that sends no browser name is still written', opts, async () => {
  const owner = await person('Owner')
  const admins = process.env.IMPULSE_ADMIN_PHONES
  process.env.IMPULSE_ADMIN_PHONES = owner.u.phone
  try {
    const { request } = await import('node:http')
    const { base } = await import('./helpers/chat.ts')
    const { result, lines } = await logged(() => new Promise<number>((resolve, reject) => {
      const r = request(`${base}/api/chat/diag`, { method: 'POST', headers: { cookie: owner.cookie, 'content-type': 'application/json' } }, (res) => (res.resume(), resolve(res.statusCode ?? 0)))
      r.on('error', reject)
      r.end('{"h":1}')
    }))
    assert.equal(result, 200)
    assert.deepEqual(lines, ['[chat-diag] {"ua":"","h":1}'])
  } finally {
    if (admins === undefined) delete process.env.IMPULSE_ADMIN_PHONES
    else process.env.IMPULSE_ADMIN_PHONES = admins
  }
})
