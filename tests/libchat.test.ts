// lib/chat.ts: the pure parts of the chat screen. How the conversation is cut into days and runs and where the app
// it came from is named, links and WhatsApp's *bold* _italic_ ~strike~ `code`, big emoji, and the small words on
// the screen (days, times, call rows, file sizes). tests/appchat.test.ts covers the first cases of placeAll, linkify,
// styled, bigEmoji, merge and typedLink; this file covers the rest.
//
// Dates are made with local constructors and labels with an explicit locale, so the machine's own settings change
// nothing. Times are matched allowing for the narrow space newer ICU puts before AM and PM.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { put } from './helpers/browser.ts'
import {
  CHANNEL_NAME,
  bigEmoji,
  blocksOf,
  callLabel,
  clock,
  dayKey,
  dayLabel,
  duration,
  fileType,
  hostOf,
  href,
  isImage,
  isVideo,
  linkify,
  mapLink,
  merge,
  newId,
  placeAll,
  presence,
  size,
  styled,
  timeLabel,
  typedLink,
  type ChatItem,
} from '../web/src/lib/chat.ts'

let n = 0
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
const item = (o: Partial<ChatItem>): ChatItem => ({ id: `m${String(++n).padStart(3, '0')}`, at: at(3, 12), from: 'impulse', channel: 'app', kind: 'text', text: 'x', ...o })
const call = { medium: 'whatsapp' as const, theyCalled: false, seconds: 0, answered: false, transcript: '' }
const rows = (items: ChatItem[]) => placeAll(items).flatMap((d) => d.rows)

// ---- placeAll: days, runs and the app a message came from ---------------------------------------------------------

test('"On WhatsApp" is shown where the app changes, never for the app itself, a call or a note', () => {
  const r = rows([
    item({ at: at(3, 9, 0), channel: 'app' }),
    item({ at: at(3, 9, 1), channel: 'whatsapp' }),
    item({ at: at(3, 9, 2), channel: 'whatsapp', kind: 'call', call }),
    item({ at: at(3, 9, 3), channel: 'app', kind: 'note', from: 'system' }),
    item({ at: at(3, 9, 4), channel: 'whatsapp' }),
    item({ at: at(3, 9, 5), channel: 'email', kind: 'email', email: { subject: 'Hi', who: 'a@b.example' } }),
    item({ at: at(3, 9, 6), channel: 'telegram' }),
    item({ at: at(3, 9, 7), channel: 'messages' }),
    item({ at: at(3, 9, 8), channel: 'app' }),
    item({ at: at(3, 9, 9), channel: 'whatsapp' }),
  ])
  // The word "On" before it is the bubble's (components/chat/bubble.tsx); the label is the app's name.
  assert.deepEqual(
    r.map((x) => x.label),
    [undefined, 'WhatsApp', undefined, undefined, undefined, 'Email', 'Telegram', 'Messages', undefined, 'WhatsApp'],
  )
  assert.deepEqual(CHANNEL_NAME, { whatsapp: 'WhatsApp', messages: 'Messages', telegram: 'Telegram', email: 'Email' })
})

test('the web chat names no app a message came from, and a change of app does not break a run there', () => {
  // The owner, 2026-12-13: no "On WhatsApp" or "On Telegram" in the web chat. The Android app keeps its labels.
  const items = [
    item({ at: at(3, 9, 0), channel: 'app' }),
    item({ at: at(3, 9, 1), channel: 'whatsapp' }),
    item({ at: at(3, 9, 2), channel: 'telegram' }),
  ]
  const web = placeAll(items, { apps: false }).flatMap((d) => d.rows)
  assert.deepEqual(web.map((x) => x.label), [undefined, undefined, undefined])
  assert.deepEqual(web.map((x) => x.first), [true, false, false], 'one run, as the sender is the same')
  assert.deepEqual(rows(items).map((x) => x.label), [undefined, 'WhatsApp', 'Telegram'], 'unchanged where it is asked for')
})

test('a call or a note in another app neither gets a label nor changes the app the next message is compared with', () => {
  const r = rows([
    item({ at: at(3, 9, 0), channel: 'whatsapp' }),
    item({ at: at(3, 9, 1), channel: 'app', kind: 'call', call: { ...call, medium: 'app' } }),
    item({ at: at(3, 9, 2), channel: 'whatsapp' }),
    item({ at: at(3, 9, 3), channel: 'telegram', kind: 'note', from: 'system' }),
    item({ at: at(3, 9, 4), channel: 'whatsapp' }),
  ])
  assert.deepEqual(r.map((x) => x.label), ['WhatsApp', undefined, undefined, undefined, undefined])
  // An app with no name of its own is not labelled, but is still a change: the next WhatsApp message is labelled.
  const unnamed = rows([item({ at: at(3, 9, 0), channel: 'whatsapp' }), item({ at: at(3, 9, 1), channel: 'sms' }), item({ at: at(3, 9, 2), channel: 'whatsapp' })])
  assert.deepEqual(unnamed.map((x) => x.label), ['WhatsApp', undefined, 'WhatsApp'])
})

test('a run is one sender’s messages in a row; a call is in its caller’s run, a note stands apart, a label starts one', () => {
  const r = rows([
    item({ at: at(3, 9, 0), from: 'me' }),
    item({ at: at(3, 9, 1), from: 'me', kind: 'call', call: { ...call, theyCalled: true } }),
    item({ at: at(3, 9, 2), from: 'me' }),
    item({ at: at(3, 9, 3), from: 'system', kind: 'note' }),
    item({ at: at(3, 9, 4), from: 'system', kind: 'note' }),
    item({ at: at(3, 9, 5), from: 'me' }),
    item({ at: at(3, 9, 6), from: 'me', channel: 'whatsapp' }),
    item({ at: at(3, 9, 7), from: 'me', channel: 'whatsapp' }),
    item({ at: at(3, 23, 59), from: 'Asha' }),
    item({ at: at(3, 23, 59), from: 'Ravi' }),
  ])
  assert.deepEqual(r.map((x) => x.first), [true, false, false, true, true, true, true, false, true, true])
  assert.deepEqual(r.map((x) => x.last), [false, false, true, true, true, true, false, true, true, true])
})

test('the conversation is cut into local days, each starting its own runs', () => {
  const days = placeAll([
    item({ at: at(3, 23, 58), from: 'me' }),
    item({ at: at(3, 23, 59), from: 'me' }),
    item({ at: at(4, 0, 0), from: 'me' }),
    item({ at: at(4, 0, 1), from: 'me' }),
    item({ at: at(9, 8, 0), from: 'me' }),
  ])
  assert.deepEqual(
    days.map((d) => [d.day, d.at, d.rows.length]),
    [
      ['2026-11-3', at(3, 23, 58), 2],
      ['2026-11-4', at(4, 0, 0), 2],
      ['2026-11-9', at(9, 8, 0), 1],
    ],
  )
  assert.deepEqual(days.map((d) => d.rows.map((r) => [r.first, r.last])), [[[true, false], [false, true]], [[true, false], [false, true]], [[true, true]]])
  assert.deepEqual(placeAll([]), [])
  assert.equal(dayKey(new Date(2026, 0, 31, 23, 59)), '2026-0-31')
})

test('two lists of the conversation made one: every message once, the newer copy winning, in time order', () => {
  const a = item({ id: 'b', at: at(3, 9, 0), text: 'old' })
  const merged = merge([item({ id: 'c', at: at(3, 9, 5) }), a], [{ ...a, text: 'new' }, item({ id: 'a', at: at(3, 9, 0) }), item({ id: 'd', at: at(3, 8, 0) })])
  assert.deepEqual(merged.map((x) => x.id), ['d', 'a', 'b', 'c'], 'by time, then by id at the same moment')
  assert.equal(merged.find((x) => x.id === 'b')!.text, 'new')
  assert.deepEqual(merge([], []), [])
})

// ---- Links and formatting -----------------------------------------------------------------------------------------

test('links as WhatsApp finds them, without the punctuation after them, and a bare one made a web address', () => {
  const links = (t: string) => linkify(t).flatMap((x) => ('link' in x ? [x.link] : []))
  assert.deepEqual(links('the menu (https://bistro.example/menu) is up'), ['https://bistro.example/menu'])
  assert.deepEqual(links('Really? https://a.example/x?!'), ['https://a.example/x'])
  assert.deepEqual(links('docs.google.com/d/abc and Example.COM.'), ['docs.google.com/d/abc', 'Example.COM'])
  assert.deepEqual(links('version 1.2.3, report.pdf, notes.txt'), [])
  assert.deepEqual(links('"www.quoted.example"'), ['www.quoted.example'])
  assert.deepEqual(linkify(''), [])
  assert.deepEqual(linkify('no links'), [{ text: 'no links' }])
  assert.deepEqual(linkify('https://a.example'), [{ link: 'https://a.example' }])
  assert.equal(href('https://a.example/x'), 'https://a.example/x')
  assert.equal(href('HTTP://a.example'), 'HTTP://a.example')
  assert.equal(href('www.b.example'), 'https://www.b.example')
  assert.equal(href('autonomiclabs.io/x'), 'https://autonomiclabs.io/x')
})

test('WhatsApp’s formatting: whole words only, on one line, and not inside a word', () => {
  assert.deepEqual(styled('~gone~ and `npm test`'), [{ text: 'gone', s: true }, { text: ' and ' }, { text: 'npm test', code: true }])
  assert.deepEqual(styled('snake_case_name and 2*3*4'), [{ text: 'snake_case_name and 2*3*4' }])
  assert.deepEqual(styled('(*yes*), *no* *'), [{ text: '(' }, { text: 'yes', b: true }, { text: '), ' }, { text: 'no', b: true }, { text: ' *' }])
  assert.deepEqual(styled('* not bold *'), [{ text: '* not bold *' }])
  assert.deepEqual(styled('*a\nb*'), [{ text: '*a\nb*' }], 'not across lines')
  assert.deepEqual(styled('_whole message_'), [{ text: 'whole message', i: true }])
  assert.deepEqual(styled(''), [])
})

test('lists are picked out by "1. ", "1) ", "- ", "* " or "• ", up to three spaces in', () => {
  assert.deepEqual(blocksOf('1) one\n   * two\n    - code\n-not\n1.5 kg\n• dot'), [
    { marker: '1)', text: 'one' },
    { marker: '•', text: 'two' },
    { text: '    - code\n-not\n1.5 kg' },
    { marker: '•', text: 'dot' },
  ])
  assert.deepEqual(blocksOf(''), [{ text: '' }])
})

test('only emoji, three or fewer, are drawn large', () => {
  for (const big of ['👍🏽', '👨‍👩‍👧', '❤️', '  🎉  ', '1️⃣', '🇮🇳🇬🇧', '😂 😂 😂']) assert.equal(bigEmoji(big), true, big)
  for (const small of ['😂😂😂😂', '', '   ', '#', '7', '**', 'ok', '👍.', '👨‍👩‍👧👨‍👩‍👧👨‍👩‍👧👨‍👩‍👧']) assert.equal(bigEmoji(small), false, small)
})

test('without Intl.Segmenter (Firefox before 125) two emoji are still drawn large', (t) => {
  t.after(put({ Intl: {} }))
  assert.equal(bigEmoji('👍'), true)
  assert.equal(bigEmoji('😂😂'), true)
})

test('a typed link that cannot be read as an address is no link', () => {
  assert.equal(typedLink('see http://[broken ', false), undefined)
  // Closed by a bracket rather than a space, the link waits for typing to pause.
  assert.equal(typedLink('see (https://a.example/x), ', false), undefined)
  assert.equal(typedLink('see (https://a.example/x), ', true), 'https://a.example/x')
  assert.equal(typedLink('first https://a.example then https://b.example ', false), 'https://a.example', 'the first link only')
  assert.equal(hostOf('https://www.bistro.example/menu?x=1'), 'bistro.example')
  assert.equal(hostOf('https://news.example.co.uk'), 'news.example.co.uk')
  assert.equal(hostOf('not an address'), 'not an address')
})

// ---- The small words on the screen ---------------------------------------------------------------------------------

test('the pill over each day: Today, Yesterday, a weekday within the week, else the date', () => {
  const now = new Date(2026, 11, 5, 10, 0) // Saturday 5 Dec 2026
  const label = (d: Date) => dayLabel(d, now, 'en-GB')
  assert.equal(label(new Date(2026, 11, 5, 0, 1)), 'Today')
  assert.equal(label(new Date(2026, 11, 4, 23, 59)), 'Yesterday')
  assert.equal(label(new Date(2026, 11, 4, 0, 0)), 'Yesterday')
  assert.equal(label(new Date(2026, 11, 3, 23, 0)), 'Thursday')
  assert.equal(label(new Date(2026, 10, 30, 9, 0)), 'Monday')
  assert.equal(label(new Date(2026, 10, 28, 9, 0)), '28 November', 'a week ago to the hour is a date')
  assert.equal(label(new Date(2025, 11, 31, 9, 0)), '31 December 2025', 'another year carries its year')
  assert.equal(label(new Date(2026, 11, 6, 9, 0)), '6 December', 'a day still to come is a date')
  assert.equal(dayLabel(new Date(2026, 1, 28, 9), new Date(2026, 2, 1, 9), 'en-GB'), 'Yesterday', 'across the end of a month')
  assert.equal(dayLabel(new Date(2025, 11, 31, 9), new Date(2026, 0, 1, 9), 'en-GB'), 'Yesterday', 'across the end of a year')
  assert.equal(dayLabel(now.toISOString(), now, 'en-GB'), 'Today', 'from the server’s ISO time')
})

test('a message from the same weekday last week is shown by its date, never by today’s weekday name', () => {
  const now = new Date(2026, 11, 5, 10, 0)
  assert.equal(dayLabel(new Date(2026, 10, 28, 11, 0), now, 'en-GB'), '28 November')
})

test('the time inside a bubble, a call’s length, a note’s clock, a file’s size and type', () => {
  assert.match(timeLabel(new Date(2026, 11, 5, 9, 5), 'en-US'), /^9:05\sAM$/)
  assert.match(timeLabel(new Date(2026, 11, 5, 21, 5), 'en-US'), /^9:05\sPM$/)
  assert.equal(timeLabel(new Date(2026, 11, 5, 21, 5), 'en-GB'), '21:05')
  assert.deepEqual([0, 0.4, 44.6, 59, 60, 89, 90, 3599, 3600, 3900, 7200].map(duration), ['1 sec', '1 sec', '45 sec', '59 sec', '1 min', '1 min', '2 min', '1 hr', '1 hr', '1 hr 5 min', '2 hr'])
  assert.deepEqual([0, 7, 59.9, 92, 3600].map(clock), ['0:00', '0:07', '0:59', '1:32', '60:00'])
  assert.deepEqual([0, 1023, 1024, 1536, 1024 * 1024, 15.5 * 1024 * 1024].map(size), ['0 B', '1023 B', '1 kB', '2 kB', '1.0 MB', '15.5 MB'])
  assert.equal(fileType({ mime: 'application/pdf', name: 'Report.final.pdf' }), 'PDF')
  assert.equal(fileType({ mime: 'application/gzip', name: 'site.tar.gz' }), 'GZ')
  assert.equal(fileType({ mime: 'application/pdf' }), 'PDF')
  assert.equal(fileType({ mime: 'application/vnd.ms-excel' }), 'FILE')
  assert.equal(fileType({ mime: 'application/x-zip-compressed' }), 'ZIP-C')
  assert.equal(fileType({ mime: 'text/plain', name: 'notes.abcdef' }), 'PLAIN', 'an ending longer than five is not a type')
  assert.equal(fileType({ mime: 'octet' }), 'FILE')
  assert.deepEqual([isImage, isVideo].map((f) => ['image/png', 'video/mp4', 'audio/ogg', 'application/pdf'].filter((mime) => f({ mime }))), [['image/png'], ['video/mp4']])
})

test('a call row says what kind of call, and whether it was missed or not answered', () => {
  const words = (o: Partial<Omit<typeof call, 'medium'>> & { medium?: 'phone' | 'whatsapp' | 'app' }) => callLabel({ ...call, ...o })
  assert.deepEqual(words({ medium: 'phone', answered: true, seconds: 185 }), { title: 'Phone call', detail: '3 min', missed: false })
  assert.deepEqual(words({ medium: 'app', answered: true, seconds: 12, theyCalled: true }), { title: 'Voice call', detail: '12 sec', missed: false })
  assert.deepEqual(words({ medium: 'whatsapp', answered: false, theyCalled: false }), { title: 'Missed whatsapp call', detail: 'No answer', missed: true })
  assert.deepEqual(words({ medium: 'phone', answered: false, theyCalled: false }), { title: 'Missed phone call', detail: 'No answer', missed: true })
  assert.deepEqual(words({ medium: 'whatsapp', answered: false, theyCalled: true }), { title: 'WhatsApp call', detail: 'No answer', missed: false }, 'a call the person made that no one answered')
})

test('the word under the name, a map link for the phone in hand, and a new message id', (t) => {
  assert.equal(presence(false), 'online')
  assert.equal(presence(true), 'typing…')
  assert.equal(presence(true, 'recording audio…'), 'recording audio…')
  assert.equal(mapLink(12.97, 77.64, true), 'https://maps.apple.com/?q=12.97,77.64')
  assert.equal(mapLink(12.97, 77.64), 'https://www.google.com/maps/search/?api=1&query=12.97,77.64')
  const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  assert.match(newId(), v4)
  assert.notEqual(newId(), newId())
  // An old browser without crypto.randomUUID still makes one of the same shape.
  t.after(put({ crypto: {} }))
  const made = new Set(Array.from({ length: 50 }, newId))
  assert.equal(made.size, 50)
  for (const id of made) assert.match(id, v4)
})
