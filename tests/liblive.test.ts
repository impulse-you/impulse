// lib/live.ts: the tab's one live stream to Chat. Shared by everything that shows chat data, closed while the tab is
// hidden, tried again later and later when it fails, and "down" (screens ask on their own, slowly) after a few
// failures in a row. Driven against a stand-in EventSource.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { clock, FakeEventSource as ES, lib, put, settle, win } from './helpers/browser.ts'

const live = await lib('live')

function page(t: TestContext, o: { eventSource?: boolean } = {}) {
  ES.made = []
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  t.after(put({ window: win(), document: doc, ...(o.eventSource === false ? { EventSource: undefined } : { EventSource: ES }) }))
  const seen = (v: 'visible' | 'hidden') => {
    doc.visibilityState = v
    doc.dispatchEvent(new Event('visibilitychange'))
  }
  return { doc, seen }
}

test('one stream for the whole tab, shared, and closed when the last one lets go', (t) => {
  page(t)
  assert.equal(live.liveState(), 'off')
  const a = live.startLive()
  const b = live.startLive()
  assert.deepEqual(ES.made.map((e) => e.url), ['/api/chat/stream'], 'one, not two')
  assert.equal(live.liveState(), 'connecting')
  const got: unknown[] = []
  const off = live.onLive((e: unknown) => got.push(e))
  ES.last!.say({ t: 'ready' })
  assert.equal(live.liveState(), 'up')
  ES.last!.say({ t: 'thread', id: 'impulse' })
  ES.last!.say('not json')
  off()
  ES.last!.say({ t: 'list' })
  assert.deepEqual(got, [{ t: 'ready' }, { t: 'thread', id: 'impulse' }], 'what it heard, and nothing after it stopped listening')
  a()
  a()
  assert.equal(ES.last!.closed, false, 'still needed by the other')
  b()
  assert.deepEqual([ES.last!.closed, live.liveState()], [true, 'off'])
})

test('a conversation on screen opens the stream again saying so, and again when it is put away', (t) => {
  page(t)
  const stop = live.startLive()
  ES.last!.say({ t: 'ready' })
  const away = live.liveLooking()
  assert.deepEqual(ES.made.map((e) => [e.url, e.closed]), [['/api/chat/stream', true], ['/api/chat/stream?open=1', false]])
  const away2 = live.liveLooking()
  assert.equal(ES.made.length, 2, 'a second conversation changes nothing')
  away()
  away()
  assert.equal(ES.made.length, 2)
  away2()
  assert.deepEqual(ES.made.map((e) => e.url).at(-1), '/api/chat/stream')
  stop()
})

test('hidden, the stream is closed; back in view, it is opened again', (t) => {
  const { seen } = page(t)
  const stop = live.startLive()
  ES.last!.say({ t: 'ready' })
  seen('hidden')
  assert.deepEqual([ES.open.length, live.liveState()], [0, 'connecting'])
  seen('hidden')
  assert.equal(ES.made.length, 1)
  seen('visible')
  assert.deepEqual([ES.open.length, ES.made.length], [1, 2])
  seen('visible')
  assert.equal(ES.made.length, 2, 'already open: not opened twice')
  stop()
  // Started while hidden: nothing opens until the tab is seen.
  const h = page(t)
  h.doc.visibilityState = 'hidden'
  const again = live.startLive()
  assert.equal(ES.made.length, 0)
  h.seen('visible')
  assert.equal(ES.made.length, 1)
  again()
})

test('a stream that fails is tried again later and later, and after three failures in a row the screens ask on their own', (t) => {
  const time = clock(t)
  page(t)
  t.mock.method(Math, 'random', () => 0.5)
  const stop = live.startLive()
  ES.last!.say({ t: 'ready' })
  ES.last!.fail()
  assert.deepEqual([ES.open.length, live.liveState()], [0, 'connecting'], 'one ending is not yet a failure to worry about')
  ES.last!.fail()
  assert.equal(ES.made.length, 1, 'an error from a stream already closed is not counted again')
  time.tick(999)
  assert.equal(ES.made.length, 1)
  time.tick(1)
  assert.equal(ES.made.length, 2, 'tried again after a second')
  ES.last!.fail()
  time.tick(2000)
  assert.equal(ES.made.length, 3, 'then after two')
  ES.last!.fail()
  assert.equal(live.liveState(), 'down')
  time.tick(4000)
  assert.equal(ES.made.length, 4, 'and keeps trying')
  assert.equal(live.liveState(), 'down', 'still down while it opens')
  ES.last!.say({ t: 'ready' })
  assert.equal(live.liveState(), 'up')
  // Counted again from the start.
  ES.last!.fail()
  assert.equal(live.liveState(), 'connecting')
  for (let i = 0; i < 12; i++) {
    time.tick(60_000)
    ES.last!.fail()
  }
  assert.equal(live.liveState(), 'down')
  const n = ES.made.length
  time.tick(59_999)
  assert.equal(ES.made.length, n)
  time.tick(1)
  assert.equal(ES.made.length, n + 1, 'never longer than a minute between tries')
  stop()
})

test('the state is drawn again when it changes, and a browser without EventSource asks on its own', async (t) => {
  page(t, { eventSource: false })
  const { mount } = await import('./helpers/hooks.ts')
  const h = mount(() => live.useLiveState())
  assert.equal(h.result, 'off')
  const stop = live.startLive()
  await settle()
  assert.equal(h.result, 'down')
  stop()
  await settle()
  assert.equal(h.result, 'off')
  h.unmount()
})
