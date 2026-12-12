// What Chat keeps on the phone: each chat's recent messages and the chat list (lib/chat-cache.ts), pictures kept
// decoded (lib/warm.ts), light or dark (lib/theme.ts), and whether a passkey was offered (lib/passkey.ts). Storage is
// a stand-in that can also refuse everything, as a browser set to keep nothing does.
import { DARK, LIGHT } from '../shared/tokens.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { El, clock, media, noStorage, put, settle, storage, win, lib } from './helpers/browser.ts'
import { mount } from './helpers/hooks.ts'
import type { ChatItem } from '../web/src/lib/chat.ts'

const cache = await lib('chat-cache')
const { isWarm, warm, warmItems } = await lib('warm')
const theme = await import('../web/src/lib/theme.ts')
const passkey = await import('../web/src/lib/passkey.ts')

const item = (id: string, o: Partial<ChatItem> = {}): ChatItem => ({ id, at: `2026-12-05T10:${id.padStart(2, '0').slice(-2)}:00.000Z`, from: 'me', channel: 'app', kind: 'text', text: id, ...o })
const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => item(String(from + i)))

// ---- Each chat kept on the phone -------------------------------------------------------------------------------------

test('a chat is kept as the server sent it, never with messages still being sent, and the newest 60 on the device', (t) => {
  clock(t)
  const local = storage()
  t.after(put({ localStorage: local }))
  cache.writeCache('impulse', { items: [item('1'), item('p:2'), item('3')], more: false, info: { title: 'Impulse' } })
  assert.deepEqual(cache.readCache('impulse')!.items.map((i: ChatItem) => i.id), ['1', '3'])
  const kept = JSON.parse(local.getItem('impulse:chat-cache:impulse')!)
  assert.deepEqual([kept.items.length, kept.more, kept.info, kept.at], [2, false, { title: 'Impulse' }, Date.UTC(2026, 11, 5, 10, 0)])
  cache.writeCache('g1', { items: many(75), more: false })
  const g1 = JSON.parse(local.getItem('impulse:chat-cache:g1')!)
  assert.deepEqual([g1.items.length, g1.items[0].id, g1.more], [60, '15', true], 'older ones load from the server as the chat is scrolled up')
  assert.equal(cache.readCache('g1')!.items.length, 75, 'all of it for this visit')
  cache.writeCache('g2', { items: many(3), more: true })
  assert.equal(JSON.parse(local.getItem('impulse:chat-cache:g2')!).more, true)
})

test('a chat kept from an earlier visit is read from the device once, then from memory', (t) => {
  const local = storage({
    'impulse:chat-cache:old': JSON.stringify({ items: [item('7')], more: true, at: 1 }),
    'impulse:chat-cache:broken': '{not json',
    'impulse:chat-cache:odd': JSON.stringify({ items: 'nope' }),
  })
  t.after(put({ localStorage: local }))
  assert.deepEqual(cache.readCache('old')!.items.map((i: ChatItem) => i.id), ['7'])
  local.removeItem('impulse:chat-cache:old')
  assert.equal(cache.readCache('old')!.more, true, 'from memory')
  assert.equal(cache.readCache('broken'), undefined)
  assert.equal(cache.readCache('odd'), undefined)
  assert.equal(cache.readCache('never'), undefined)
  put({ localStorage: noStorage() })
  assert.equal(cache.readCache('elsewhere'), undefined, 'a browser that keeps nothing')
  assert.doesNotThrow(() => cache.writeCache('full', { items: [item('1')], more: false }))
  assert.equal(cache.readCache('full')!.items.length, 1, 'kept for this visit when the device is full')
})

test('signing out forgets every chat, the drafts and the reply being written; nothing else', (t) => {
  const local = storage({ 'impulse:chat-cache:a': JSON.stringify({ items: [], more: false, at: 1 }), 'impulse:chat-cache:~list': '[]', 'impulse:draft:a': 'half a message', 'impulse:theme': 'dark' })
  const session = storage({ 'impulse:chat-reply:a': 'm1', 'other:x': '1' })
  t.after(put({ localStorage: local, sessionStorage: session }))
  cache.writeCache('mem', { items: [item('1')], more: false })
  cache.clearCaches()
  assert.deepEqual(Object.keys(local), ['impulse:theme'])
  assert.deepEqual(Object.keys(session), ['other:x'])
  assert.equal(cache.readCache('mem'), undefined, 'gone from memory too')
  put({ localStorage: noStorage() })
  assert.doesNotThrow(() => cache.clearCaches())
})

test('a chat is fetched ahead of being opened, unless it was in the last half minute or is already being fetched', async (t) => {
  const time = clock(t)
  const asked: string[] = []
  let answer: () => Response | Promise<Response> = () => new Response(JSON.stringify({ items: [item('1')], more: true, info: { title: 'Trip' } }))
  t.after(put({ localStorage: storage(), sessionStorage: storage(), fetch: async (url: string) => (asked.push(url), answer()) }))
  cache.clearCaches()
  cache.prefetch('trip & co')
  cache.prefetch('trip & co')
  assert.deepEqual(asked, ['/api/chat?thread=trip%20%26%20co'], 'once while under way')
  await settle()
  assert.deepEqual(cache.readCache('trip & co'), { items: [item('1')], more: true, info: { title: 'Trip' }, at: Date.now() })
  cache.prefetch('trip & co')
  time.tick(29_999)
  cache.prefetch('trip & co')
  assert.equal(asked.length, 1, 'fresh enough')
  time.tick(1)
  cache.prefetch('trip & co')
  assert.equal(asked.length, 2)
  await settle()
  answer = () => new Response('{}', { status: 500 })
  cache.prefetch('impulse-refused')
  await settle()
  answer = () => Promise.reject(new Error('offline'))
  cache.prefetch('impulse')
  await settle()
  assert.deepEqual(asked.slice(2), ['/api/chat?thread=impulse-refused', '/api/chat'])
  assert.equal(cache.readCache('impulse-refused'), undefined)
  answer = () => new Response(JSON.stringify({ more: false }))
  cache.prefetch('impulse')
  await settle()
  assert.equal(asked.length, 5, 'a failure lets the next one try again')
  assert.equal(cache.readCache('impulse'), undefined, 'an answer without messages is not kept')
})

test('the chat list as last seen is kept and read back, and a device that keeps nothing draws it from the server', (t) => {
  t.after(put({ localStorage: storage() }))
  assert.equal(cache.readListCache(), undefined)
  cache.writeListCache([{ id: 'impulse', unread: 2 }])
  assert.deepEqual(cache.readListCache(), [{ id: 'impulse', unread: 2 }])
  put({ localStorage: noStorage() })
  assert.equal(cache.readListCache(), undefined)
  assert.doesNotThrow(() => cache.writeListCache([]))
})

// ---- Pictures kept decoded -------------------------------------------------------------------------------------------

function pictures(t: TestContext) {
  const made: Array<{ src: string; decoding: string; fail?: boolean }> = []
  const waiting: Array<() => void> = []
  class Image {
    src = ''
    decoding = ''
    constructor() {
      made.push(this)
    }
    decode() {
      return new Promise<void>((ok, no) => waiting.push(() => (this.src.includes('broken') ? no(new Error('bad')) : ok())))
    }
  }
  t.after(put({ Image }))
  return { made, decoded: async () => (waiting.splice(0).forEach((w) => w()), await settle()) }
}

test('a picture is fetched and decoded once, and drawn at once only when it is', async (t) => {
  const p = pictures(t)
  warm('/m/a.jpg')
  warm('/m/a.jpg')
  assert.equal(p.made.length, 1)
  assert.equal(p.made[0]!.decoding, 'async')
  assert.equal(isWarm('/m/a.jpg'), false, 'not decoded yet')
  warm('/m/broken.jpg')
  await p.decoded()
  assert.equal(isWarm('/m/a.jpg'), true)
  assert.equal(isWarm('/m/broken.jpg'), false)
  assert.equal(isWarm(undefined), false)
  warm(undefined)
  assert.equal(p.made.length, 2)
})

test('at most the 80 most recently used pictures are held', async (t) => {
  const p = pictures(t)
  warm('/m/first.jpg')
  for (let i = 0; i < 79; i++) warm(`/m/${i}.jpg`)
  await p.decoded()
  warm('/m/first.jpg')
  warm('/m/newest.jpg')
  await p.decoded()
  assert.equal(isWarm('/m/first.jpg'), true, 'used again, so kept')
  assert.equal(isWarm('/m/0.jpg'), false, 'the least recently used let go')
  assert.equal(isWarm('/m/1.jpg'), true)
})

test('a chat’s newest 24 messages have their link cards, photos and video posters warmed', async (t) => {
  const p = pictures(t)
  const items = [
    item('old', { preview: { url: 'u', title: 't', site: 's', image: '/old-card.jpg' } }),
    ...many(23, 100),
    item('card', { preview: { url: 'u', title: 't', site: 's', image: '/card.jpg' } }),
    item('bare', { preview: null }),
    item('files', { files: [{ url: '/photo.jpg', mime: 'image/jpeg' }, { url: '/clip.mp4', mime: 'video/mp4', poster: '/clip.jpg' }, { url: '/doc.pdf', mime: 'application/pdf' }, { url: '/clip2.mp4', mime: 'video/mp4' }] }),
  ]
  warmItems(items)
  assert.deepEqual(p.made.map((i) => i.src), ['/card.jpg', '/photo.jpg', '/clip.jpg'])
  put({ Image: undefined })
  assert.doesNotThrow(() => warm('/no-images-here.jpg'))
})

// ---- Light or dark ---------------------------------------------------------------------------------------------------

function screen(t: TestContext, o: { dark?: boolean; store?: Storage; meta?: boolean } = {}) {
  const phone: Record<string, boolean> = { '(prefers-color-scheme: dark)': !!o.dark }
  const mm = media(phone)
  const root = new El('html')
  const meta = o.meta === false ? null : { content: '' }
  const w = win({ matchMedia: mm })
  const local = o.store ?? storage()
  t.after(put({ window: w, localStorage: local, document: { documentElement: root, querySelector: () => meta } }))
  return { phone, mm, root, meta, w, local, change: () => mm('(prefers-color-scheme: dark)').dispatchEvent(new Event('change')) }
}

test('light or dark: the phone’s setting by default, or the choice made in Settings, kept on this device', (t) => {
  const s = screen(t, { dark: true })
  assert.equal(theme.themeChoice(), 'system')
  assert.equal(theme.resolvedTheme(), 'dark')
  assert.equal(theme.resolvedTheme('light'), 'light')
  theme.setThemeChoice('light')
  assert.deepEqual([s.local.getItem('impulse:theme'), s.root.dataset.theme, s.meta!.content], ['light', 'light', LIGHT.paper])
  theme.setThemeChoice('system')
  assert.deepEqual([s.local.getItem('impulse:theme'), s.root.dataset.theme, s.meta!.content], [null, 'dark', DARK.paper])
  s.local.setItem('impulse:theme', 'sepia')
  assert.equal(theme.themeChoice(), 'system', 'anything else is System')
})

test('on an iPhone a theme change has Safari read its bars’ colour again: the edge bars are hidden for a frame', (t) => {
  // Safari 26 colours its top and bottom bars from a bar fixed at the page's edge, and reads it again only when such a
  // bar appears, not when its colour changes (owner's recording, 2026-12-08).
  const bars = [new El('header'), new El('nav')]
  bars[0]!.style.display = ''
  bars[1]!.style.display = 'flex'
  const frames: Array<() => void> = []
  const doc = { querySelectorAll: (q: string) => (q === '[data-edge-bar]' ? bars : []) }
  theme.showEdgeBarsAgain(doc as never, (f) => void frames.push(f))
  assert.deepEqual(bars.map((b) => b.style.display), ['none', 'none'], 'hidden at once')
  while (frames.length) frames.shift()!()
  assert.deepEqual(bars.map((b) => b.style.display), ['', 'flex'], 'and shown again as they were, a frame or two later')
  // Only an iPhone, and only for a change of theme, never at the first draw.
  assert.equal(theme.nudgesBars('Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1'), true)
  assert.equal(theme.nudgesBars('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/142.0 Mobile Safari/537.36'), false)
  void t
})

test('a Chat page’s own top colour is left alone, and a page without the meta tag is fine', (t) => {
  const s = screen(t)
  s.root.style.backgroundColor = '#0b141a'
  theme.setThemeChoice('dark')
  assert.deepEqual([s.root.dataset.theme, s.meta!.content], ['dark', ''])
  const bare = screen(t, { meta: false })
  theme.setThemeChoice('light')
  assert.equal(bare.root.dataset.theme, 'light')
})

test('the theme follows the phone while on System, and another tab’s choice', async (t) => {
  const s = screen(t)
  theme.startTheme()
  const h = mount(() => theme.useTheme())
  assert.deepEqual(h.result, { choice: 'system', theme: 'light' })
  s.phone['(prefers-color-scheme: dark)'] = true
  s.change()
  await settle()
  assert.deepEqual([h.result.theme, s.root.dataset.theme], ['dark', 'dark'])
  s.local.setItem('impulse:theme', 'light')
  s.w.dispatchEvent(Object.assign(new Event('storage'), { key: 'other' }))
  assert.equal(s.root.dataset.theme, 'dark', 'another key changes nothing')
  const e = new Event('storage')
  Object.defineProperty(e, 'key', { value: 'impulse:theme' })
  s.w.dispatchEvent(e)
  await settle()
  assert.deepEqual([h.result, s.root.dataset.theme], [{ choice: 'light', theme: 'light' }, 'light'])
  h.unmount()
})

test('a browser that keeps nothing is on System, and the phone’s setting is applied', (t) => {
  const s = screen(t, { dark: true, store: noStorage() })
  assert.equal(theme.themeChoice(), 'system')
  theme.setThemeChoice('system')
  assert.equal(s.root.dataset.theme, 'dark')
})

test('where nothing can be kept, a choice made in Settings still applies for the visit', (t) => {
  const s = screen(t, { dark: true, store: noStorage() })
  theme.setThemeChoice('light')
  assert.equal(s.root.dataset.theme, 'light')
})

// ---- Passkeys ------------------------------------------------------------------------------------------------------

test('a passkey is offered once per device, to someone with none, on a device that can make one', async (t) => {
  const yes = { canAdd: true, passkeys: [] }
  const able = { canMakePasskey: true, offered: false }
  assert.equal(passkey.offerPasskey(yes, able), true)
  assert.equal(passkey.offerPasskey(undefined, able), false)
  assert.equal(passkey.offerPasskey({ ...yes, canAdd: false }, able), false)
  assert.equal(passkey.offerPasskey({ ...yes, passkeys: [{}] }, able), false)
  assert.equal(passkey.offerPasskey(yes, { ...able, canMakePasskey: false }), false)
  assert.equal(passkey.offerPasskey(yes, { ...able, offered: true }), false)

  t.after(put({ PublicKeyCredential: undefined }))
  assert.equal(await passkey.canMakePasskey(), false)
  put({ PublicKeyCredential: { isUserVerifyingPlatformAuthenticatorAvailable: async () => true } })
  assert.equal(await passkey.canMakePasskey(), true)
  put({ PublicKeyCredential: { isUserVerifyingPlatformAuthenticatorAvailable: async () => false } })
  assert.equal(await passkey.canMakePasskey(), false)
  put({ PublicKeyCredential: { isUserVerifyingPlatformAuthenticatorAvailable: async () => Promise.reject(new Error('blocked')) } })
  assert.equal(await passkey.canMakePasskey(), false)

  put({ localStorage: storage() })
  assert.equal(passkey.wasOffered(), false)
  passkey.markOffered()
  assert.equal(passkey.wasOffered(), true)
  assert.equal(localStorage.getItem(passkey.ASKED), '1')
  put({ localStorage: noStorage() })
  assert.equal(passkey.wasOffered(), true, 'a browser that keeps nothing would be asked every visit: not asked at all')
  assert.doesNotThrow(() => passkey.markOffered())
})
