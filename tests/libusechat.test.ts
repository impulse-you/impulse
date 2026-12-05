// lib/use-chat.ts: the conversation on screen. Asked for when it opens, when the tab's live stream says it changed
// (an unchanged answer is a 304), and every 10 s only while the stream is down; older pages on scrolling up, and messages written here shown at once and replaced by the stored copy
// when it arrives. Driven without React (tests/helpers/hooks.ts) against a stand-in server.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { clock, FakeEventSource as ES, put, settle, storage, win, lib } from './helpers/browser.ts'
import { mount } from './helpers/hooks.ts'
import type { ChatItem } from '../web/src/lib/chat.ts'

const { useChat } = await lib('use-chat')
const { writeCache, clearCaches } = await lib('chat-cache')

const at = (m: number) => new Date(Date.UTC(2026, 11, 5, 9, 0) + m * 60_000).toISOString()
const item = (id: string, m: number, o: Partial<ChatItem> = {}): ChatItem => ({ id, at: at(m), from: 'impulse', channel: 'app', kind: 'text', text: id, ...o })

/** A server for one chat: what it holds, how it answers, and every call made to it. */
function server(t: TestContext) {
  const s = {
    items: [] as ChatItem[],
    older: [] as ChatItem[],
    more: false,
    busy: false,
    info: undefined as { title: string } | undefined,
    version: 1,
    /** How the next answers go: as normal, refused, signed out, or unreachable. */
    mode: 'ok' as 'ok' | 'error' | 'proxy' | 'signed-out' | 'down',
    sendFails: false,
    calls: [] as Array<{ url: string; method: string; tag?: string; body?: Record<string, unknown> }>,
    assigned: [] as string[],
  }
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const w = win({ location: { assign: (u: string) => void s.assigned.push(u) } })
  ES.made = []
  t.after(
    put({
      EventSource: ES,
      window: w,
      document: doc,
      location: { pathname: '/chat/abc' },
      localStorage: storage(),
      sessionStorage: storage(),
      fetch: async (url: string, init: RequestInit = {}) => {
        const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
        const tag = (init.headers as Record<string, string> | undefined)?.['if-none-match']
        s.calls.push({ url, method: init.method ?? 'GET', ...(tag ? { tag } : {}), ...(body ? { body } : {}) })
        if (s.mode === 'down') throw new TypeError('fetch failed')
        if (url.includes('before=')) return Response.json({ items: s.older, more: false })
        if (/^\/api\/chat(\?|$)/.test(url)) {
          if (s.mode === 'signed-out') return Response.json({ error: 'Sign in again.' }, { status: 401 })
          if (s.mode === 'error') return Response.json({ error: 'Chat is resting.' }, { status: 503 })
          if (s.mode === 'proxy') return new Response('<html>502 Bad Gateway</html>', { status: 502 })
          const etag = `"v${s.version}"`
          if (tag === etag) return new Response(null, { status: 304 })
          return Response.json({ items: s.items, more: s.more, busy: s.busy, ...(s.info ? { info: s.info } : {}) }, { headers: { etag } })
        }
        if (url === '/api/chat/send') {
          if (s.sendFails) return Response.json({ error: 'Too long.' }, { status: 413 })
          s.items = [...s.items, item(`stored-${String(body!.id)}`, 50, { from: 'me', cid: String(body!.id), text: String(body!.text) })]
          s.version++
        }
        return Response.json({ ok: true })
      },
    }),
  )
  return { s, doc, w, polls: () => s.calls.filter((c) => /^\/api\/chat(\?thread=[^&]*)?$/.test(c.url)) }
}
const chat = (thread = 'impulse') => mount(() => useChat(thread))

test('the chat opens on what the phone holds, then the server’s answer, and asks again only when its stream says so', async (t) => {
  const time = clock(t)
  const { s, doc, polls } = server(t)
  clearCaches()
  writeCache('impulse', { items: [item('a', 1)], more: true, info: { title: 'Impulse' } })
  s.items = [item('a', 1), item('b', 2)]
  s.busy = true
  const h = chat()
  assert.deepEqual([h.result.items.map((i: ChatItem) => i.id), h.result.loaded, h.result.more, h.result.info?.title], [['a'], true, true, 'Impulse'], 'drawn at once from the phone')
  await settle()
  assert.deepEqual([h.result.items.map((i: ChatItem) => i.id), h.result.busy, h.result.more], [['a', 'b'], true, false])
  assert.deepEqual(polls()[0], { url: '/api/chat', method: 'GET' })
  // Its stream says a conversation is on screen, so the server keeps the person marked as looking.
  assert.deepEqual(ES.open.map((e) => e.url), ['/api/chat/stream?open=1'])
  ES.last!.say({ t: 'ready' })
  await settle()
  assert.deepEqual(polls()[1], { url: '/api/chat', method: 'GET', tag: '"v1"' }, 'asked on ready, an unchanged answer costs a 304')
  // A minute with the stream up and nothing changed: nothing is asked.
  time.tick(60_000)
  await settle()
  assert.equal(polls().length, 2)
  // Another chat changed, or this chat was only read elsewhere: nothing to ask either.
  ES.last!.say({ t: 'thread', id: 'g1' })
  ES.last!.say({ t: 'read', id: 'impulse' })
  ES.last!.say({ t: 'list' })
  await settle()
  assert.equal(polls().length, 2)
  // This chat changed, or Impulse stopped typing in it: asked at once.
  s.items = [...s.items, item('c', 3)]
  s.busy = false
  s.version++
  ES.last!.say({ t: 'thread', id: 'impulse' })
  await settle()
  assert.deepEqual([polls().length, h.result.items.map((i: ChatItem) => i.id), h.result.busy], [3, ['a', 'b', 'c'], false])
  ES.last!.say({ t: 'typing', id: 'impulse' })
  await settle()
  assert.equal(polls().length, 4)
  // Put away: the stream is closed and the server told; back in view: asked at once, and the stream opened again.
  doc.visibilityState = 'hidden'
  doc.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.equal(ES.open.length, 0, 'nothing held open while hidden')
  assert.equal(s.calls.at(-1)!.url, '/api/chat/away')
  doc.visibilityState = 'visible'
  doc.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.equal(polls().length, 5)
  assert.deepEqual(ES.open.map((e) => e.url), ['/api/chat/stream?open=1'])
  h.unmount()
  assert.equal(s.calls.at(-1)!.url, '/api/chat/away', 'closing the chat says so too')
  assert.equal(ES.open.length, 0, 'and lets the stream go')
  time.tick(60_000)
  await settle()
  assert.equal(polls().length, 5, 'no more asking once closed')
})

test('news that comes while the chat is being asked for asks once more after it, never twice at once', async (t) => {
  clock(t)
  const { polls } = server(t)
  clearCaches()
  const h = chat()
  ES.last!.say({ t: 'thread', id: 'impulse' })
  ES.last!.say({ t: 'thread', id: 'impulse' })
  ES.last!.say({ t: 'typing', id: 'impulse' })
  await settle(8)
  assert.equal(polls().length, 2, 'the first answer, then one more for everything that came while it was on its way')
  h.unmount()
})

test('when the stream cannot connect, the chat is asked for every 10 s while visible, until the stream is back', async (t) => {
  const time = clock(t)
  const { doc, polls } = server(t)
  t.mock.method(Math, 'random', () => 0.5)
  clearCaches()
  const h = chat()
  await settle()
  assert.equal(polls().length, 1)
  ES.last!.fail()
  time.tick(1000)
  ES.last!.fail()
  time.tick(2000)
  ES.last!.fail()
  await settle()
  time.tick(9_999)
  await settle()
  assert.equal(polls().length, 1)
  time.tick(1)
  await settle()
  assert.equal(polls().length, 2, 'ten seconds after the stream went down')
  time.tick(10_000)
  await settle()
  assert.equal(polls().length, 3)
  doc.visibilityState = 'hidden'
  time.tick(10_000)
  await settle()
  assert.equal(polls().length, 3, 'not while hidden')
  doc.visibilityState = 'visible'
  // Back: one answer for "ready", and no more asking on a timer.
  time.tick(4000)
  ES.last!.say({ t: 'ready' })
  await settle()
  const n = polls().length
  time.tick(60_000)
  await settle()
  assert.equal(polls().length, n)
  h.unmount()
})

test('a group’s chat is asked for by its thread, and its newest page replaces what was there from its oldest message on', async (t) => {
  clock(t)
  const { s } = server(t)
  clearCaches()
  writeCache('g 1', { items: [item('old', 1), item('kept', 6), item('gone', 7)], more: true })
  s.items = [item('kept', 6, { text: 'edited' }), item('new', 8)]
  s.info = { title: 'Trip' }
  const h = chat('g 1')
  await settle()
  assert.equal(s.calls[0]!.url, '/api/chat?thread=g%201')
  assert.deepEqual(h.result.items.map((i: ChatItem) => [i.id, i.text]), [['old', 'old'], ['kept', 'edited'], ['new', 'new']], 'deleted on the server: gone; older pages: kept')
  assert.deepEqual([h.result.info, h.result.more], [{ title: 'Trip' }, false], 'the phone said there was more; the server’s first answer decides')
  h.unmount()
})

test('a message is shown at once, sent with its own id, and replaced by the stored copy when it arrives', async (t) => {
  clock(t)
  const { s } = server(t)
  clearCaches()
  const h = chat()
  await settle()
  const cid = h.result.send({ text: 'hello', kind: 'text', body: { text: 'hello' } })
  assert.equal(h.result.pending.length, 1)
  assert.deepEqual([h.result.pending[0]!.cid, h.result.pending[0]!.text, h.result.pending[0]!.body], [cid, 'hello', { text: 'hello', id: cid }])
  await settle(6)
  assert.deepEqual(s.calls.find((c) => c.url === '/api/chat/send')!.body, { text: 'hello', id: cid })
  assert.deepEqual(h.result.pending, [], 'the stored copy has arrived')
  assert.deepEqual(h.result.items.map((i: ChatItem) => i.cid), [cid])
  // A chosen id is kept (a file sent after its upload).
  assert.equal(h.result.send({ cid: 'mine-1', text: '', kind: 'voice', body: {} }), 'mine-1')
  await settle(6)
  h.unmount()
})

test('a message the server refuses is marked failed; a retry sends it again, or starts it over when it carries a file', async (t) => {
  clock(t)
  const { s } = server(t)
  clearCaches()
  t.mock.method(console, 'warn', () => {})
  s.sendFails = true
  const h = chat('g2')
  await settle()
  const cid = h.result.send({ text: 'x'.repeat(5000), kind: 'text', body: { text: 'long' } })
  await settle(6)
  assert.equal(h.result.pending[0]!.failed, true)
  s.sendFails = false
  h.result.retry(cid)
  assert.equal(h.result.pending[0]?.failed, false, 'shown as sending again at once')
  await settle(6)
  assert.deepEqual(h.result.pending, [])
  assert.deepEqual(s.calls.filter((c) => c.url === '/api/chat/send').map((c) => c.body), [{ text: 'long', id: cid, thread: 'g2' }, { text: 'long', id: cid, thread: 'g2' }])
  let again = 0
  h.result.hold({ cid: 'f1', at: at(9), text: '', kind: 'text', body: {}, failed: true, again: () => void again++ })
  h.result.retry('f1')
  h.result.retry('nothing')
  assert.equal(again, 1)
  h.result.hold({ cid: 'f1', at: at(9), text: 'replaced', kind: 'text', body: {} })
  assert.deepEqual(h.result.pending.map((p: { text: string }) => p.text), ['replaced'], 'held again: one copy')
  h.result.drop('f1')
  assert.deepEqual(h.result.pending, [])
  h.unmount()
})

test('a message not yet stored is kept on the phone, and sent again with the same id when the chat opens again', async (t) => {
  clock(t)
  const { s } = server(t)
  clearCaches()
  t.mock.method(console, 'warn', () => {})
  s.mode = 'down'
  const first = chat()
  await settle()
  const cid = first.result.send({ text: 'call the dentist', kind: 'text', body: { text: 'call the dentist' } })
  // One whose file is still going up holds nothing that could be sent again, so it is not kept.
  first.result.hold({ cid: 'uploading', at: at(9), text: '', kind: 'text', body: {}, progress: 0.4 })
  await settle(6)
  assert.equal(first.result.pending.find((p: { cid: string }) => p.cid === cid)!.failed, true)
  first.unmount()
  // The app was closed, or the page reloaded, before it went. Opened again with the network back:
  s.mode = 'ok'
  const again = chat()
  assert.deepEqual(again.result.pending.map((p: { cid: string; text: string }) => [p.cid, p.text]), [[cid, 'call the dentist']], 'shown at once, as sending')
  await settle(20)
  const sends = s.calls.filter((c) => c.url === '/api/chat/send').map((c) => c.body)
  assert.deepEqual(sends.at(-1), { text: 'call the dentist', id: cid }, 'the same id, so the server stores it once')
  assert.deepEqual(again.result.pending, [])
  assert.deepEqual(again.result.items.map((i: ChatItem) => i.cid), [cid])
  again.unmount()
  // Once stored, it is not kept any more.
  const third = chat()
  assert.deepEqual(third.result.pending, [])
  third.unmount()
})

test('a message the server refuses for good is not kept on the phone, so it is not sent again on every opening', async (t) => {
  clock(t)
  const { s } = server(t)
  clearCaches()
  t.mock.method(console, 'warn', () => {})
  s.sendFails = true
  const first = chat()
  await settle()
  first.result.send({ text: 'x'.repeat(5000), kind: 'text', body: { text: 'long' } })
  await settle(6)
  assert.equal(first.result.pending[0]!.failed, true, 'still shown as failed, with why, while the chat is open')
  first.unmount()
  s.sendFails = false
  const sends = () => s.calls.filter((c) => c.url === '/api/chat/send').length
  const before = sends()
  const again = chat()
  await settle(8)
  assert.deepEqual([again.result.pending, sends()], [[], before])
  again.unmount()
})

test('a failed file whose upload finished is sent again as it was, with the same id', async (t) => {
  clock(t)
  const { s } = server(t)
  clearCaches()
  t.mock.method(console, 'warn', () => {})
  s.sendFails = true
  const h = chat()
  await settle()
  const body = { id: 'file-1', text: 'receipt', files: [{ key: 'inbound/u/x.jpg', mime: 'image/jpeg' }] }
  const p = { cid: 'file-1', at: at(9), text: 'receipt', kind: 'text', body, again: () => assert.fail('nothing is uploaded again') }
  h.result.hold(p)
  await h.result.deliver(p)
  await settle()
  assert.equal(h.result.pending[0]!.failed, true)
  s.sendFails = false
  h.result.retry('file-1')
  await settle(6)
  assert.deepEqual(s.calls.filter((c) => c.url === '/api/chat/send').map((c) => c.body!.id), ['file-1', 'file-1'])
  h.unmount()
})

test('signed out, refused, or unreachable: the chat says why, and clears it once the server answers', async (t) => {
  const time = clock(t)
  const { s } = server(t)
  clearCaches()
  s.mode = 'signed-out'
  const h = chat()
  await settle()
  assert.deepEqual(s.assigned, ['/signin?next=%2Fchat%2Fabc'], 'back to sign in, then to this chat')
  assert.equal(h.result.error, 'Sign in again.')
  assert.equal(h.result.loaded, false)
  s.mode = 'error'
  ES.last!.say({ t: 'thread', id: 'impulse' })
  await settle()
  assert.equal(h.result.error, 'Chat is resting.')
  s.mode = 'proxy'
  ES.last!.say({ t: 'thread', id: 'impulse' })
  await settle()
  assert.equal(h.result.error, 'Something went wrong.', 'an error page that is not the server’s own')
  s.mode = 'down'
  ES.last!.say({ t: 'thread', id: 'impulse' })
  await settle()
  assert.equal(h.result.error, "Can't reach Impulse. Check your connection.")
  // Put away while offline: telling the server fails, quietly.
  const doc = document as unknown as EventTarget & { visibilityState: string }
  doc.visibilityState = 'hidden'
  doc.dispatchEvent(new Event('visibilitychange'))
  await settle()
  s.mode = 'ok'
  doc.visibilityState = 'visible'
  doc.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.deepEqual([h.result.error, h.result.loaded], [undefined, true])
  h.unmount()
})

test('older messages load on scrolling up, once at a time, only while there are more', async (t) => {
  clock(t)
  const { s } = server(t)
  clearCaches()
  s.items = [item('c', 10), item('d', 11)]
  s.more = true
  s.older = [item('a', 1), item('b', 2)]
  const h = chat('g3')
  await settle()
  const one = h.result.loadOlder()
  const two = h.result.loadOlder()
  await Promise.all([one, two])
  await settle()
  const older = s.calls.filter((c) => c.url.includes('before='))
  assert.deepEqual(older.map((c) => c.url), [`/api/chat?thread=g3&before=${encodeURIComponent(at(10))}`])
  assert.deepEqual([h.result.items.map((i: ChatItem) => i.id), h.result.more], [['a', 'b', 'c', 'd'], false])
  await h.result.loadOlder()
  assert.equal(s.calls.filter((c) => c.url.includes('before=')).length, 1, 'no more to load')
  h.unmount()
})

test('an older page that fails is tried again on the next scroll; an empty chat asks for none', async (t) => {
  clock(t)
  const { s } = server(t)
  clearCaches()
  s.more = true
  const empty = chat('g4')
  await settle()
  await empty.result.loadOlder()
  assert.equal(s.calls.filter((c) => c.url.includes('before=')).length, 0)
  empty.unmount()
  s.items = [item('c', 10)]
  s.version++
  const h = chat()
  await settle()
  s.mode = 'down'
  await h.result.loadOlder()
  s.mode = 'ok'
  s.older = [item('a', 1)]
  await h.result.loadOlder()
  await settle()
  assert.deepEqual(h.result.items.map((i: ChatItem) => i.id), ['a', 'c'])
  h.unmount()
})

test('a reaction shows at once, replacing the person’s own, and a star or a delete changes only what is shown', async (t) => {
  clock(t)
  const { s } = server(t)
  clearCaches()
  s.items = [item('m', 1, { reactions: [{ emoji: '😂', from: 'Asha' }, { emoji: '👍', from: 'me' }] }), item('n', 2)]
  const h = chat('g5')
  await settle()
  void h.result.react('m', '❤️')
  assert.deepEqual(h.result.items[0]!.reactions, [{ emoji: '😂', from: 'Asha' }, { emoji: '❤️', from: 'me' }])
  await settle()
  assert.deepEqual(s.calls.at(-1), { url: '/api/chat/react', method: 'POST', body: { id: 'm', emoji: '❤️', thread: 'g5' } })
  void h.result.react('m', '')
  assert.deepEqual(h.result.items[0]!.reactions, [{ emoji: '😂', from: 'Asha' }], 'taken back')
  s.mode = 'down'
  await h.result.react('n', '👍')
  assert.deepEqual(h.result.items[1]!.reactions, [{ emoji: '👍', from: 'me' }], 'kept until the next answer puts back what is stored')
  s.mode = 'ok'
  h.result.patch('n', { starred: true })
  assert.equal(h.result.items[1]!.starred, true)
  h.result.remove(['m'])
  assert.deepEqual(h.result.items.map((i: ChatItem) => i.id), ['n'])
  await h.result.refresh()
  h.unmount()
})
