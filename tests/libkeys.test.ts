// lib/keys.ts: the names Chat keeps things under in the browser's storage, and what signing out wipes of them
// (clearCaches in lib/chat-cache.ts). The names are pinned as written, since people's drafts and read marks are
// already kept under them. Storage is tests/helpers/browser.ts's stand-in.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { put, storage, lib } from './helpers/browser.ts'

const keys = await lib('keys')
const cache = await lib('chat-cache')

test('each key is spelled as the phones already keep it', () => {
  assert.deepEqual(
    [keys.CACHE_PREFIX, keys.draftKey('g1'), keys.readKey('g1'), keys.replyKey('g1'), keys.shapeKey('m1'), keys.FIND_KEY, keys.FIND_EVENT, keys.OPEN_INFO_KEY],
    ['impulse:chat-cache:', 'impulse:draft:g1', 'impulse:chat-read:g1', 'impulse:chat-reply:g1', 'impulse:shape:m1', 'impulse:find', 'impulse:find', 'impulse:open-info'],
  )
})

test('signing out wipes where each chat was read to, so the next person on this browser gets no one else\'s "new messages" line', (t) => {
  const local = storage({
    'impulse:chat-read:impulse': '2026-12-05T10:00:00.000Z',
    'impulse:chat-read:g1': '2026-12-05T09:00:00.000Z',
    'impulse:chat-cache:g1': JSON.stringify({ items: [], more: false, at: 1 }),
    'impulse:draft:g1': 'half a message',
    'impulse:shape:m1': '[12,40,100,7]',
    // The device's own, kept for whoever signs in next.
    'impulse:theme': 'dark',
    'impulse:keyboard-height': '336',
    'impulse:passkey-offered': '1',
    'impulse:push-later': '1',
  })
  const session = storage({ 'impulse:chat-reply:g1': '{"id":"m1"}', 'impulse:list-beneath': '1' })
  t.after(put({ localStorage: local, sessionStorage: session }))
  cache.clearCaches()
  assert.equal(local.getItem(keys.readKey('impulse')), null)
  assert.equal(local.getItem(keys.readKey('g1')), null)
  assert.equal(local.getItem(keys.shapeKey('m1')), null, "a voice note's bars, kept by message, go with the messages")
  assert.deepEqual(Object.keys(local).sort(), ['impulse:keyboard-height', 'impulse:passkey-offered', 'impulse:push-later', 'impulse:theme'])
  assert.deepEqual(Object.keys(session), ['impulse:list-beneath'])
})

test('every per-person prefix is one the keys themselves start with', () => {
  for (const k of [keys.CACHE_PREFIX + 'g1', keys.draftKey('g1'), keys.readKey('g1'), keys.shapeKey('m1')]) assert.ok(keys.PERSONAL.local.some((p: string) => k.startsWith(p)), k)
  assert.ok(keys.PERSONAL.session.some((p: string) => keys.replyKey('g1').startsWith(p)))
})
