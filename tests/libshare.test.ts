// lib/share-out.ts: passing messages on to another app. The text as it goes, the share links where there is no share
// sheet, and what useShareOut fetches before the tap: small files as Forward opens, a video or more than 15 MB only
// once the person taps (a phone opens its share sheet only from the tap itself, so a second tap shares).
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { put, settle, lib } from './helpers/browser.ts'
import { mount } from './helpers/hooks.ts'
import type { ChatFile, ChatItem } from '../web/src/lib/chat.ts'

const { canShareOut, shareLinks, textOf, useShareOut } = await lib('share-out')

let n = 0
const item = (o: Partial<ChatItem>): ChatItem => ({ id: `m${++n}`, at: '2026-12-05T10:00:00.000Z', from: 'me', channel: 'app', kind: 'text', text: '', ...o })
const MB = 1024 * 1024

test('the messages as plain text: in order, a blank line between, a place as its name and a map link, no voice', () => {
  assert.equal(textOf([item({ text: '  Dinner at 8?  ' }), item({ text: 'Yes\nsee you' })]), 'Dinner at 8?\n\nYes\nsee you')
  assert.equal(textOf([item({ kind: 'voice', text: 'what the note said, transcribed', audio: { url: '/v.ogg', mime: 'audio/ogg' } })]), '', 'a voice note has no text to pass on')
  const cafe = item({ kind: 'location', location: { lat: 12.9716, lon: 77.6412, label: 'Cafe & Co', address: '12 MG Road' } })
  assert.equal(textOf([cafe]), 'Cafe & Co\n12 MG Road\nhttps://maps.google.com/?q=12.9716,77.6412')
  assert.equal(textOf([item({ kind: 'location', location: { lat: -33.8, lon: 151.2 } })]), 'https://maps.google.com/?q=-33.8,151.2', 'a dropped pin is its link alone')
  assert.equal(
    textOf([item({ text: 'Here:' }), cafe, item({ kind: 'voice', text: 'x' }), item({ text: '   ' }), item({ text: 'Bring the keys' })]),
    'Here:\n\nCafe & Co\n12 MG Road\nhttps://maps.google.com/?q=12.9716,77.6412\n\nBring the keys',
    'a mixture: empty and voice ones leave no gap',
  )
  assert.equal(textOf([item({ kind: 'location', text: 'a place' })]), 'a place', 'a place with no point is its words')
  assert.equal(textOf([item({ text: 'photo caption', files: [{ url: '/a.jpg', mime: 'image/jpeg' }] })]), 'photo caption')
  assert.equal(textOf([]), '')
})

test('without a share sheet, the text goes to WhatsApp, Telegram or mail, escaped', () => {
  const text = 'Dinner at 8? R&D #2\nhttps://a.example/?x=1'
  const e = encodeURIComponent(text)
  assert.deepEqual(shareLinks(text), [
    { name: 'WhatsApp', href: `https://wa.me/?text=${e}` },
    { name: 'Telegram', href: `https://t.me/share/url?url=${e}` },
    { name: 'Email', href: `mailto:?body=${e}` },
  ])
  assert.ok(!shareLinks(text)[0]!.href.includes('&D'), 'nothing in the text can add to the address')
})

test('a share sheet is there only where navigator.share is', (t) => {
  t.after(put({ navigator: { share: async () => {} } }))
  assert.equal(canShareOut(), true)
  put({ navigator: {} })
  assert.equal(canShareOut(), false)
  put({ navigator: undefined })
  assert.equal(canShareOut(), false)
})

/** A phone with a share sheet; each fetch waits until the test lets it through, so "not yet fetched" can be seen. */
function phone(t: TestContext, o: { canShare?: (d: { files: File[] }) => boolean; share?: (d: ShareData) => Promise<void> } = {}) {
  const asked: string[] = []
  const waiting: Array<() => void> = []
  const shared: ShareData[] = []
  t.after(
    put({
      navigator: {
        share: o.share ?? (async (d: ShareData) => void shared.push(d)),
        ...(o.canShare ? { canShare: o.canShare } : {}),
      },
      fetch: (url: string) => {
        asked.push(url)
        return new Promise((ok, fail) => waiting.push(() => (url.includes('broken') ? fail(new Error('offline')) : ok({ ok: !url.includes('refused'), status: url.includes('refused') ? 403 : 200, blob: async () => new Blob([`bytes of ${url}`]) }))))
      },
    }),
  )
  return {
    asked,
    shared,
    /** Lets every fetch under way finish: in the order asked, or the newest first. */
    async arrive(newestFirst = false) {
      const now = waiting.splice(0)
      for (const w of newestFirst ? now.reverse() : now) w()
      await settle()
    },
  }
}
const sheet = (items: ChatItem[]) => {
  let now = items
  const h = mount(() => useShareOut(now))
  return Object.assign(h, {
    show(next: ChatItem[]) {
      now = next
      h.redraw()
    },
  })
}
const photo = (size: number, more: Partial<ChatFile> = {}): ChatFile => ({ url: `/f/${++n}.jpg`, mime: 'image/jpeg', size, ...more })

test('text alone is ready at once and shared as text', async (t) => {
  const p = phone(t)
  const s = sheet([item({ text: 'Dinner at 8?' })])
  assert.deepEqual({ ready: s.result.ready, empty: s.result.empty, later: s.result.later, tapped: s.result.tapped }, { ready: true, empty: false, later: false, tapped: false })
  assert.deepEqual(p.asked, [])
  assert.equal(await s.result.share(), true)
  assert.deepEqual(p.shared, [{ text: 'Dinner at 8?' }])
})

test('small files are fetched as Forward opens, named, and shared with the text', async (t) => {
  const p = phone(t)
  const files = [photo(2 * MB, { name: 'IMG_0001.JPG' }), photo(1 * MB), { url: '/f/doc', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 1000 }, { url: '/f/pic.svg', mime: 'image/svg+xml' }, { url: '/f/odd', mime: 'odd' }]
  const s = sheet([item({ text: 'the menu', files }), item({ kind: 'voice', audio: { url: '/f/note', mime: 'audio/ogg; codecs=opus', size: 30_000 } })])
  assert.equal(s.result.ready, false, 'not until the files are here')
  assert.equal(s.result.later, false)
  assert.deepEqual(p.asked, [...files.map((f) => f.url), '/f/note'], 'the voice note’s sound goes too')
  await p.arrive()
  assert.equal(s.result.ready, true)
  assert.equal(s.result.empty, false)
  assert.equal(await s.result.share(), true)
  const sent = p.shared[0]!
  assert.equal(sent.text, 'the menu')
  assert.deepEqual(
    sent.files!.map((f) => [f.name, f.type]),
    [
      ['IMG_0001.JPG', 'image/jpeg'],
      ['impulse-2.jpg', 'image/jpeg'],
      ['impulse-3.vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      ['impulse-4.svg', 'image/svg+xml'],
      ['impulse-5.bin', 'odd'],
      ['impulse-6.ogg', 'audio/ogg; codecs=opus'],
    ],
  )
  assert.equal(await sent.files![0]!.text(), `bytes of ${files[0]!.url}`)
})

test('up to 15 MB is fetched ahead; past it, or any video, only once the person taps, and the next tap shares', async (t) => {
  const p = phone(t)
  const exactly = sheet([item({ files: [photo(10 * MB), photo(5 * MB)] })])
  assert.equal(exactly.result.later, false, '15 MB in all is still fetched ahead')
  assert.equal(p.asked.length, 2)
  await p.arrive()
  p.asked.length = 0

  const big = sheet([item({ files: [photo(10 * MB), photo(5 * MB + 1)] })])
  assert.deepEqual({ later: big.result.later, tapped: big.result.tapped, ready: big.result.ready }, { later: true, tapped: false, ready: false })
  assert.deepEqual(p.asked, [], 'nothing fetched before the tap')
  big.result.prepare()
  assert.deepEqual({ later: big.result.later, tapped: big.result.tapped }, { later: false, tapped: true })
  assert.equal(p.asked.length, 2, 'fetched on the tap')
  assert.equal(big.result.ready, false)
  await p.arrive()
  assert.equal(big.result.ready, true)
  assert.equal(await big.result.share(), true)
  assert.equal(p.shared[0]!.files!.length, 2)
  p.asked.length = 0

  const clip = sheet([item({ text: 'look', files: [{ url: '/f/clip.mp4', mime: 'video/mp4', size: 900_000 }] })])
  assert.equal(clip.result.later, true, 'a video waits for the tap however small')
  assert.deepEqual(p.asked, [])
  const unsized = sheet([item({ files: [{ url: '/f/a.png', mime: 'image/png' }] })])
  assert.equal(unsized.result.later, false, 'a file of unknown size counts as nothing')
})

test('files this device cannot share, or cannot get, leave only the text; with no text there is nothing to pass on', async (t) => {
  const p = phone(t, { canShare: (d) => !d.files.some((f) => f.type.startsWith('image/')) })
  const refused = sheet([item({ files: [photo(MB)] })])
  await p.arrive()
  assert.deepEqual({ ready: refused.result.ready, empty: refused.result.empty }, { ready: true, empty: true })
  const captioned = sheet([item({ text: 'caption', files: [photo(MB)] })])
  await p.arrive()
  assert.equal(captioned.result.empty, false)
  await captioned.result.share()
  assert.deepEqual(p.shared.at(-1), { text: 'caption' }, 'shared without files')
  const allowed = sheet([item({ files: [{ url: '/f/a.pdf', mime: 'application/pdf', size: 10 }] })])
  await p.arrive()
  assert.equal(allowed.result.empty, false)
  const broken = sheet([item({ files: [{ url: '/f/broken.pdf', mime: 'application/pdf', size: 10 }] })])
  await p.arrive()
  assert.deepEqual({ ready: broken.result.ready, empty: broken.result.empty }, { ready: true, empty: true }, 'a fetch that failed')
  // A file the server refused (403, 404) is never handed on as the file: only the text goes (review of PR #243).
  const turnedAway = sheet([item({ text: 'see this', files: [{ url: '/f/refused.jpg', mime: 'image/jpeg', size: 10 }] })])
  await p.arrive()
  await turnedAway.result.share()
  assert.deepEqual(p.shared.at(-1), { text: 'see this' }, 'a refused file leaves the text alone')
})

test('without a share sheet nothing is fetched', async (t) => {
  const p = phone(t)
  put({ navigator: {} })
  const s = sheet([item({ files: [photo(MB)] })])
  assert.deepEqual(p.asked, [])
  assert.equal(s.result.ready, false)
})

test('a share the person cancels answers false', async (t) => {
  phone(t, { share: async () => Promise.reject(new DOMException('Share canceled', 'AbortError')) })
  const s = sheet([item({ text: 'hi' })])
  assert.equal(await s.result.share(), false)
})

test('files fetched for messages no longer chosen are not used', async (t) => {
  const p = phone(t)
  const first = photo(MB)
  const second = photo(MB)
  const s = sheet([item({ files: [first] })])
  s.show([item({ files: [second] })])
  assert.deepEqual(p.asked, [first.url, second.url])
  // The newer arrives first; the older, arriving after it, must not replace it.
  await p.arrive(true)
  await s.result.share()
  assert.equal(await p.shared[0]!.files![0]!.text(), `bytes of ${second.url}`)
  assert.equal(p.shared[0]!.files!.length, 1)
})
