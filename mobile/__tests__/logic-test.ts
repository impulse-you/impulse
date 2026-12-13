// The app's rules that need no screen: what the line under a message says, how the conversation is cut into rows,
// how the live stream's bytes become events, what a link opens, and the small helpers of the sign-in screens.
import type { ChatItem } from '@shared/chat'
import { birthDate } from '@/lib/birth'
import { findCountries, flag } from '@/lib/country-find'
import { exportState } from '@/lib/export-rules'
import { fileDate, linesOf } from '@/lib/lines'
import { appPath, ownPath, routeFor } from '@/lib/links'
import { stateOf } from '@/lib/notify-state'
import { batches, dueForSync, initials, prepare } from '@/lib/phonebook-rules'
import { readEvents } from '@/lib/sse'
import { tooOld } from '@/lib/version'
import { NO_MICROPHONE, callLine, callStep, closesBySelf, onCall, type CallAt, type CallEvent } from '@/call/steps'
import { SHORT_LINES, isLong } from '@/chat/transcript'
import { bars } from '@/chat/bars'
import { faceOf } from '@/chat/card-rules'
import { MORE, MORE_PER_ROW, QUICK, actionsFor, alignTo, placeMenu } from '@/chat/menu-rules'
import { level, MAX_SECONDS, MIN_SECONDS, shape, worthKeeping } from '@/chat/voice-shape'
import { rowsOf } from '@/chat/rows'
import { SWIPE_ARM, SWIPE_MAX, swipeArmed, swipeShift } from '@/chat/swipe-rules'
import { callSession, canCallOn } from '@/call/route'
import { pendingItem, statusOf } from '@/chat/status'

const item = (o: Partial<ChatItem> & { id: string }): ChatItem => ({ at: '2026-12-11T10:00:00.000Z', from: 'impulse', channel: 'app', kind: 'text', text: 'Hello', ...o })

describe('the line under the newest message', () => {
  const mine = item({ id: 'm1', cid: 'c1', from: 'me', text: 'Book it' })

  test('a message still going says Sending, and one that failed says so', () => {
    const p = { cid: 'c1', at: mine.at, text: 'Book it', kind: 'text' as const, body: { id: 'c1', text: 'Book it' } }
    expect(statusOf(pendingItem(p), [p], [], false)).toEqual({ kind: 'sending' })
    expect(statusOf(pendingItem(p), [{ ...p, failed: true }], [], false)).toEqual({ kind: 'failed' })
  })

  test('a stored message is Delivered until Impulse takes it up', () => {
    expect(statusOf(mine, [], [mine], false)).toEqual({ kind: 'delivered' })
  })

  test('Read carries the time the server kept, and is Read without one while Impulse works or has answered', () => {
    expect(statusOf({ ...mine, readAt: '2026-12-11T10:00:02.000Z' }, [], [mine], false)).toEqual({ kind: 'read', at: '2026-12-11T10:00:02.000Z' })
    expect(statusOf(mine, [], [mine], true)).toEqual({ kind: 'read' })
    const answer = item({ id: 'm2', at: '2026-12-11T10:00:09.000Z' })
    expect(statusOf(mine, [], [mine, answer], false)).toEqual({ kind: 'read' })
    // Something Impulse said earlier is no answer to this.
    expect(statusOf(mine, [], [item({ id: 'm0', at: '2026-12-11T09:00:00.000Z' }), mine], false)).toEqual({ kind: 'delivered' })
  })
})

describe('the conversation as rows', () => {
  const now = new Date('2026-12-11T12:00:00')
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString()

  test("each day opens with its time line, and only the person's newest message carries the status line", () => {
    const items = [item({ id: 'a', at: at(10, 9), text: 'Yesterday' }), item({ id: 'b', cid: 'cb', from: 'me', at: at(11, 9), text: 'First' }), item({ id: 'c', at: at(11, 10) }), item({ id: 'd', cid: 'cd', from: 'me', at: at(11, 11), text: 'Second' })]
    const rows = rowsOf(items, [], false, now, 'en-US')
    expect(rows.map((r) => (r.k === 'time' ? `${r.day} ${r.time}` : r.item.id))).toEqual(['Yesterday 9:00 am', 'a', 'Today 9:00 am', 'b', 'Today 10:00 am', 'c', 'Today 11:00 am', 'd'])
    const withLine = rows.filter((r) => r.k === 'msg' && r.status)
    expect(withLine.map((r) => (r.k === 'msg' ? r.item.id : ''))).toEqual(['d'])
  })

  test('a message being sent is shown last, and not twice once its stored copy has arrived', () => {
    const p = { cid: 'c9', at: at(11, 11), text: 'On my way', kind: 'text' as const, body: { id: 'c9', text: 'On my way' } }
    const waiting = rowsOf([item({ id: 'a', at: at(11, 9) })], [p], false, now)
    expect(waiting.flatMap((r) => (r.k === 'msg' ? [r.item.id] : []))).toEqual(['a', 'p:c9'])
    expect(waiting.at(-1)).toMatchObject({ status: { kind: 'sending' }, failed: false })
    const stored = rowsOf([item({ id: 'a', at: at(11, 9) }), item({ id: 's9', cid: 'c9', from: 'me', at: at(11, 11), text: 'On my way' })], [p], false, now)
    expect(stored.flatMap((r) => (r.k === 'msg' ? [r.item.id] : []))).toEqual(['a', 's9'])
  })

  test('a failed message is marked, so the bubble offers to try again', () => {
    const p = { cid: 'c9', at: at(11, 11), text: 'Hi', kind: 'text' as const, failed: true, body: { id: 'c9', text: 'Hi' } }
    expect(rowsOf([], [p], false, now).at(-1)).toMatchObject({ failed: true, status: { kind: 'failed' } })
  })
})

describe('the live stream', () => {
  test('events are read as they complete, a heartbeat is not one, and a half-arrived event waits', () => {
    const first = readEvents(': hello\n\ndata: {"t":"ready"}\n\ndata: {"t":"thr')
    expect(first.events).toEqual([{ t: 'ready' }])
    expect(first.rest).toBe('data: {"t":"thr')
    const second = readEvents(`${first.rest}ead","id":"impulse"}\r\n\r\n`)
    expect(second.events).toEqual([{ t: 'thread', id: 'impulse' }])
    expect(second.rest).toBe('')
  })

  test('something that is not ours is passed over without stopping the stream', () => {
    expect(readEvents('data: not json\n\ndata: {"t":"list"}\n\n').events).toEqual([{ t: 'list' }])
  })
})

describe('what a link opens', () => {
  test("only an address on Impulse's own app host is one of ours", () => {
    expect(ownPath('https://app.impulse.you/s/abc?x=1')).toBe('/s/abc?x=1')
    expect(ownPath('https://app.impulse.you.evil.example/s/abc')).toBeUndefined()
    expect(ownPath('https://evil.example/https://app.impulse.you/')).toBeUndefined()
    expect(ownPath('not an address')).toBeUndefined()
  })

  test('the chat and a group have screens here, media leaves for the browser, and the rest opens signed in', () => {
    expect(routeFor('/chat')).toEqual({ screen: 'chat' })
    expect(routeFor('/')).toEqual({ screen: 'chat' })
    expect(routeFor('/chat/g_abc123')).toEqual({ screen: 'group', id: 'g_abc123' })
    expect(routeFor('/m/inbound/u1/a.jpg?s=sig')).toEqual({ screen: 'browser' })
    expect(routeFor('/s/tok123')).toEqual({ screen: 'web', to: '/s/tok123' })
    expect(routeFor('/p/page1')).toEqual({ screen: 'web', to: '/p/page1' })
    // A task Impulse names in the chat, and the tasks list, have screens of their own.
    expect(routeFor('/t/1132e577-0a6e-4bb5')).toEqual({ screen: 'task', id: '1132e577-0a6e-4bb5' })
    expect(routeFor('/tasks')).toEqual({ screen: 'app', to: '/tasks' })
    expect(routeFor('/settings/general?x=1')).toEqual({ screen: 'web', to: '/settings/general?x=1' })
  })
})

describe('the sign-in screens', () => {
  test('a date of birth is taken only when the three numbers make a real day', () => {
    expect(birthDate('7', '3', '1990')).toBe('1990-03-07')
    expect(birthDate('31', '4', '1990')).toBeUndefined()
    expect(birthDate('29', '2', '2000')).toBe('2000-02-29')
    expect(birthDate('29', '2', '2001')).toBeUndefined()
    expect(birthDate('', '3', '1990')).toBeUndefined()
    expect(birthDate('7', '3', '90')).toBeUndefined()
    expect(birthDate('7', '13', '1990')).toBeUndefined()
  })

  test('a country is found by its name, its code or its dialling code, and shown by its flag', () => {
    expect(findCountries('india').map((c) => c.code)).toContain('IN')
    expect(findCountries('in').some((c) => c.code === 'IN')).toBe(true)
    expect(findCountries('+91').map((c) => c.code)).toEqual(['IN'])
    expect(findCountries('  ').length).toBeGreaterThan(200)
    expect(findCountries('zzzz')).toEqual([])
    expect(flag('in')).toBe('🇮🇳')
  })

  test("a voice message's shape is cut to a fixed number of bars, and one with no shape is a flat line", () => {
    expect(bars(undefined, 4)).toEqual([0.25, 0.25, 0.25, 0.25])
    expect(bars([0, 100, 50, 50], 2)).toEqual([0.5, 0.5])
    expect(bars([0, 0], 2)).toEqual([0.12, 0.12])
    expect(bars([100, 100, 100], 6)).toHaveLength(6)
  })
})

describe('a build the server no longer serves', () => {
  test('only a numbered build older than the oldest served is too old', () => {
    expect(tooOld(3, 5)).toBe(true)
    expect(tooOld(5, 5)).toBe(false)
    expect(tooOld(9, 5)).toBe(false)
    // A developer's build has no number, and a server that could not be asked says nothing.
    expect(tooOld(0, 5)).toBe(false)
    expect(tooOld(3, undefined)).toBe(false)
  })
})

describe('whether notifications are on', () => {
  const base = { supported: true, granted: true, canAskAgain: true, registered: true, serverOn: true }

  test('on only when the phone allows them, this phone is registered and the server can send', () => {
    expect(stateOf(base)).toBe('on')
    expect(stateOf({ ...base, registered: false })).toBe('off')
    expect(stateOf({ ...base, serverOn: false })).toBe('unavailable')
  })

  test('a phone that was told no and may not be asked again needs its own settings', () => {
    expect(stateOf({ ...base, granted: false, canAskAgain: true, registered: false })).toBe('off')
    expect(stateOf({ ...base, granted: false, canAskAgain: false, registered: false })).toBe('blocked')
    // Allowed once and taken away since: the row is stale, and they are not on.
    expect(stateOf({ ...base, granted: false, canAskAgain: false })).toBe('blocked')
  })

  test('Expo Go cannot receive them at all', () => {
    expect(stateOf({ ...base, supported: false })).toBe('unavailable')
  })
})

describe('a voice note being recorded', () => {

  test('loudness in decibels becomes a bar from 0 to 100, with silence at nothing', () => {
    expect(level(0)).toBe(100)
    expect(level(-60)).toBe(0)
    expect(level(-160)).toBe(0)
    expect(level(-30)).toBe(50)
    expect(level(12)).toBe(100)
    expect(level(undefined)).toBe(0)
  })

  test('the whole note is cut to at most 64 bars, each the loudest of its part, and a short one keeps its own', () => {
    expect(shape([10, 20, 30])).toEqual([10, 20, 30])
    const long = Array.from({ length: 640 }, (_, i) => (i % 10 === 0 ? 90 : 5))
    const cut = shape(long)
    expect(cut).toHaveLength(64)
    expect(new Set(cut)).toEqual(new Set([90]))
    expect(shape([])).toEqual([])
  })

  test('a note shorter than a breath is not kept, and none runs past ten minutes', () => {
    expect(worthKeeping(MIN_SECONDS - 0.1)).toBe(false)
    expect(worthKeeping(MIN_SECONDS)).toBe(true)
    expect(MAX_SECONDS).toBe(600)
  })
})

describe('what a long press on a message offers', () => {

  test('a stored message with words can be answered, reacted to, copied and shared', () => {
    expect(actionsFor(item({ id: 'm1', text: 'Dinner at 8' }))).toEqual({ react: true, reply: true, copy: true, share: true })
  })

  test('one still being sent has no id on the server yet, so it can only be copied and shared', () => {
    expect(actionsFor(item({ id: 'p:c1', cid: 'c1', from: 'me', text: 'On my way' }))).toEqual({ react: false, reply: false, copy: true, share: true })
  })

  test('a message with no words has nothing to copy or share, and a call or a note offers nothing', () => {
    expect(actionsFor(item({ id: 'm2', kind: 'voice', text: '' }))).toEqual({ react: true, reply: true, copy: false, share: false })
    expect(actionsFor(item({ id: 'call:1', kind: 'call', text: '' }))).toBeUndefined()
    expect(actionsFor(item({ id: 'm3', kind: 'note', text: 'Asha joined' }))).toBeUndefined()
  })

  test("the quick reactions are Instinct's seven, and more are a tap away", () => {
    // The owner's recording of Instinct's app, 2026-12-12.
    expect(QUICK).toEqual(['❤️', '👍', '👎', '😂', '‼️', '❓', '🙏'])
    expect(MORE.length).toBeGreaterThanOrEqual(18)
    expect(MORE.length % MORE_PER_ROW).toBe(0)
    for (const e of QUICK) expect(MORE).not.toContain(e)
    expect(new Set(MORE).size).toBe(MORE.length)
  })
})

describe('where the long-press menu sits', () => {
  // The message stays where it was pressed, the reactions sit above it and the choices below, as in Instinct's app.
  const screen = { width: 400, height: 900, top: 40, bottom: 24 }
  const sizes = { pill: 52, card: 160, gap: 8 }

  test('a message in the middle stays exactly where it was', () => {
    const p = placeMenu({ ...screen, ...sizes, at: { x: 12, y: 400, width: 300, height: 80 } })
    expect(p.y).toBe(400)
    expect(p.shownHeight).toBe(80)
    expect(p.pillY).toBe(400 - 8 - 52)
    expect(p.cardY).toBe(400 + 80 + 8)
  })

  test('near the top it moves down so its reactions fit, and near the foot it moves up so its choices fit', () => {
    expect(placeMenu({ ...screen, ...sizes, at: { x: 12, y: 50, width: 300, height: 80 } }).pillY).toBe(40 + 8)
    const low = placeMenu({ ...screen, ...sizes, at: { x: 12, y: 780, width: 300, height: 80 } })
    expect(low.cardY + 160).toBe(900 - 24 - 8)
    expect(low.y).toBe(low.cardY - 8 - 80)
  })

  test('a message taller than the room left is shown cut, never pushing the menu off the screen', () => {
    const p = placeMenu({ ...screen, ...sizes, at: { x: 12, y: 60, width: 300, height: 1200 } })
    expect(p.pillY).toBe(48)
    expect(p.cardY + 160).toBeLessThanOrEqual(900 - 24 - 8)
    expect(p.shownHeight).toBe(p.cardY - 8 - p.y)
    expect(p.shownHeight).toBeLessThan(1200)
  })

  test("theirs line up on the message's left edge and yours on its right, never past the screen's edge", () => {
    expect(alignTo({ x: 12, width: 260 }, false, 336, 400)).toBe(12)
    expect(alignTo({ x: 120, width: 268 }, true, 336, 400)).toBe(120 + 268 - 336)
    // Wider than the room from the message's edge: kept inside the screen.
    expect(alignTo({ x: 300, width: 40 }, false, 336, 400)).toBe(400 - 8 - 336)
    expect(alignTo({ x: 4, width: 100 }, true, 336, 400)).toBe(8)
    expect(alignTo({ x: 200, width: 188 }, true, 180, 400)).toBe(200 + 188 - 180)
  })
})

describe("Impulse's lines in Settings", () => {

  test('each line Impulse answers on is a row that opens its own app, and one it has no number for is left out', () => {
    const rows = linesOf({ whatsapp: '+1 (650) 555-0100', imessage: '+16505550101', telegram: '@impulse_bot', call: '+16505550102' }, 'asha@mail.impulse.you')
    expect(rows).toEqual([
      { key: 'whatsapp', label: 'WhatsApp', value: '+1 (650) 555-0100', url: 'https://wa.me/16505550100' },
      { key: 'imessage', label: 'Messages', value: '+16505550101', url: 'sms:+16505550101' },
      { key: 'telegram', label: 'Telegram', value: '@impulse_bot', url: 'https://t.me/impulse_bot' },
      { key: 'call', label: 'Call', value: '+16505550102', url: 'tel:+16505550102' },
      { key: 'email', label: 'Email', value: 'asha@mail.impulse.you', url: 'mailto:asha@mail.impulse.you' },
    ])
    expect(linesOf({ whatsapp: '+16505550100' }, null).map((r) => r.key)).toEqual(['whatsapp'])
    expect(linesOf({}, null)).toEqual([])
  })
})

describe("a file's date", () => {
  test('is its day, month and year, as a list of files shows them', () => {
    expect(fileDate('2026-12-10T08:30:00.000Z', 'en-GB')).toBe('10 Dec 2026')
  })
})

describe('an Impulse link that opens the app', () => {

  test('each kind of link goes to its screen, and anything else to the chat', () => {
    expect(appPath('https://app.impulse.you/chat')).toEqual({ to: '/' })
    expect(appPath('https://app.impulse.you/chat/7f3a')).toEqual({ to: '/group/7f3a' })
    expect(appPath('https://app.impulse.you/chat/join/g_abc123')).toEqual({ to: '/join/g_abc123' })
    expect(appPath('https://app.impulse.you/c/tok_9')).toEqual({ to: '/web?to=%2Fc%2Ftok_9' })
    expect(appPath('https://app.impulse.you/invite/abcdef123456')).toEqual({ to: '/', invite: 'abcdef123456' })
    // A page Impulse made, and a read-only link to one, open in the signed-in web view.
    expect(appPath('https://app.impulse.you/p/Ab3_x-9Q')).toEqual({ to: '/web?to=%2Fp%2FAb3_x-9Q' })
    expect(appPath('https://app.impulse.you/v/tok_9-AB')).toEqual({ to: '/web?to=%2Fv%2Ftok_9-AB' })
    expect(appPath('https://app.impulse.you/p/a/b')).toEqual({ to: '/' })
    expect(appPath('https://app.impulse.you/t/1132e577-0a6e')).toEqual({ to: '/task/1132e577-0a6e' })
    expect(appPath('https://app.impulse.you/tasks')).toEqual({ to: '/tasks' })
    expect(appPath('https://app.impulse.you/settings')).toEqual({ to: '/' })
    expect(appPath('impulse://anything')).toEqual({ to: '/' })
  })

  test('a link dressed as ours but from another site opens nothing of ours', () => {
    expect(appPath('https://evil.example/chat/join/g_abc')).toEqual({ to: '/' })
    expect(appPath('https://app.impulse.you.evil.example/c/tok')).toEqual({ to: '/' })
    // An id cannot carry a path out of its screen.
    expect(appPath('https://app.impulse.you/chat/..%2F..%2Fweb')).toEqual({ to: '/group/..%2F..%2Fweb' })
  })
})

describe("the phone's contacts, made ready to send", () => {

  test('each number is read as its owner would dial it from the person’s own country, and written whole', () => {
    const got = prepare([
      { fullName: 'Meera Shah', phones: [{ number: '098765 43210' }, { number: '+1 (202) 555-0111' }] },
      { fullName: 'Dev', phones: [{ number: '98765-43211' }] },
    ], 'IN')
    expect(got).toEqual([
      { name: 'Meera Shah', phone: '+919876543210' },
      { name: 'Meera Shah', phone: '+12025550111' },
      { name: 'Dev', phone: '+919876543211' },
    ])
  })

  test('what is not a phone number is left out, and a number kept twice is sent once, under its first name', () => {
    const got = prepare([
      { fullName: 'Ambulance', phones: [{ number: '102' }] },
      { fullName: 'No number', phones: [] },
      { fullName: 'Nothing' },
      { fullName: 'First', phones: [{ number: '+91 98765 43210' }] },
      { fullName: 'Second', phones: [{ number: '09876543210' }, { number: 'call me' }] },
      { fullName: '', phones: [{ number: '+12025550112' }] },
    ], 'IN')
    expect(got).toEqual([{ name: 'First', phone: '+919876543210' }, { name: '', phone: '+12025550112' }])
  })

  test('a long list is cut into batches the server takes', () => {
    const list = Array.from({ length: 1201 }, (_, i) => ({ name: `P${i}`, phone: `+1202555${String(i).padStart(4, '0')}` }))
    expect(batches(list, 500).map((b) => b.length)).toEqual([500, 500, 201])
    expect(batches([], 500)).toEqual([[]])
  })

  test('a contact is drawn by one or two letters of their name', () => {
    expect(initials('Meera Shah')).toBe('MS')
    expect(initials('dev')).toBe('D')
    expect(initials('Dr. Asha K. Rao')).toBe('DA')
    expect(initials('+12025550111')).toBe('#')
    expect(initials('  ')).toBe('#')
  })

  test('contacts are sent again after a week, so the list stays the phone’s own and is not left to lapse', () => {
    const now = new Date('2026-12-11T12:00:00Z').getTime()
    expect(dueForSync(undefined, now)).toBe(true)
    expect(dueForSync(now - 6 * 86_400_000, now)).toBe(false)
    expect(dueForSync(now - 8 * 86_400_000, now)).toBe(true)
  })
})

describe('a card in the chat', () => {

  test('the contacts card offers to connect, and once connected to see who is here', () => {
    expect(faceOf({ kind: 'contacts' }, {})).toEqual({ title: 'Contacts', line: 'On this phone', button: 'Connect', action: 'people' })
    expect(faceOf({ kind: 'contacts' }, { contacts: true }).button).toBe('See who is on Impulse')
  })

  test('the notifications card says where they stand, and does only what can be done', () => {
    expect(faceOf({ kind: 'notifications' }, { notifications: 'off' })).toMatchObject({ button: 'Turn on', action: 'notify-on' })
    expect(faceOf({ kind: 'notifications' }, { notifications: 'on' })).toEqual({ title: 'Notifications', line: 'On this phone', button: 'Notifications are on' })
    expect(faceOf({ kind: 'notifications' }, { notifications: 'blocked' })).toMatchObject({ button: 'Open phone settings', action: 'phone-settings' })
    expect(faceOf({ kind: 'notifications' }, { notifications: 'unavailable' })).toEqual({ title: 'Notifications', line: 'On this phone', button: 'Not available on this phone' })
    // Not known yet: it can still be asked for.
    expect(faceOf({ kind: 'notifications' }, {})).toMatchObject({ button: 'Turn on' })
  })

  test('a card to connect an account shows the account once it is connected', () => {
    const card = { kind: 'connect', provider: 'google', name: 'Google Workspace' } as const
    expect(faceOf(card, {})).toEqual({ title: 'Google Workspace', line: 'Your account', button: 'Connect', action: 'connect' })
    expect(faceOf(card, { connected: { google: [] } })).toMatchObject({ button: 'Connect' })
    expect(faceOf(card, { connected: { google: ['asha@example.com'] } })).toEqual({ title: 'Google Workspace', line: 'asha@example.com', button: 'Connected' })
    expect(faceOf(card, { connected: { notion: ['x'] } })).toMatchObject({ button: 'Connect' })
  })

  test('a file opens', () => {
    expect(faceOf({ kind: 'file', page: 'p1', title: 'A weekend in the hills', link: 'https://app.impulse.you/p/p1' }, {})).toEqual({ title: 'A weekend in the hills', line: 'A file from Impulse', button: 'Open', action: 'open' })
  })
})

describe('a copy of their data', () => {
  const one = (status: 'preparing' | 'ready' | 'failed' | 'expired') => ({ id: 'e1', status, createdAt: '2026-12-11T10:00:00Z', readyAt: null, expiresAt: null, size: null, downloadedAt: null })
  test('one that was never asked for, or has expired, can be asked for', () => {
    expect(exportState(null)).toBe('none')
    expect(exportState(undefined)).toBe('none')
    expect(exportState(one('expired'))).toBe('none')
  })
  test('the newest one says where it stands', () => {
    expect(exportState(one('preparing'))).toBe('preparing')
    expect(exportState(one('ready'))).toBe('ready')
    expect(exportState(one('failed'))).toBe('failed')
  })
})

describe('signing the release build', () => {
  const { sign } = require('../plugins/release-signing') as { sign: (gradle: string) => string }
  const template = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            signingConfig signingConfigs.debug
            minifyEnabled false
        }
    }
}`

  test("the release build takes the owner's key from the machine's own properties, and the debug build is left alone", () => {
    const out = sign(template)
    expect(out).toContain("if (project.hasProperty('IMPULSE_UPLOAD_STORE_FILE'))")
    expect(out).toContain('storePassword IMPULSE_UPLOAD_STORE_PASSWORD')
    expect(out).toContain("signingConfig project.hasProperty('IMPULSE_UPLOAD_STORE_FILE') ? signingConfigs.release : signingConfigs.debug")
    expect(out).toMatch(/debug \{\n\s+signingConfig signingConfigs\.debug/)
    // No key, password or path of anyone's is written into the project.
    expect(out).not.toMatch(/\.jks|password\s*['"]/i)
  })

  test('it is added once, and a build file of another shape is refused loudly', () => {
    const once = sign(template)
    expect(sign(once)).toBe(once)
    expect(() => sign('android { }')).toThrow(/not shaped as this plugin expects/)
  })
})

describe('a link to one of Impulse’s web pages, tapped in the chat', () => {
  test('connecting an account goes to the phone’s browser, since a service’s sign-in refuses to run inside an app', () => {
    expect(routeFor('/api/connect/google')).toEqual({ screen: 'connect', to: '/api/connect/google' })
    expect(routeFor('/api/connect/google?t=tok_1')).toEqual({ screen: 'connect', to: '/api/connect/google?t=tok_1' })
  })

  test('a page that has a screen in the app opens that screen', () => {
    expect(routeFor('/settings')).toEqual({ screen: 'app', to: '/settings' })
    expect(routeFor('/settings/privacy')).toEqual({ screen: 'app', to: '/privacy' })
    expect(routeFor('/settings/export')).toEqual({ screen: 'app', to: '/export' })
    expect(routeFor('/settings/account-management')).toEqual({ screen: 'app', to: '/account' })
    expect(routeFor('/connections')).toEqual({ screen: 'app', to: '/people' })
    expect(routeFor('/vault')).toEqual({ screen: 'app', to: '/vault' })
    // One that has none still opens signed in.
    expect(routeFor('/settings/general')).toEqual({ screen: 'web', to: '/settings/general' })
  })
})

describe('the time line between messages', () => {
  const now = new Date(2026, 11, 11, 15)
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString()
  const lines = (items: ChatItem[]) => rowsOf(items, [], false, now, 'en-US').flatMap((r) => (r.k === 'time' ? [`${r.day} ${r.time}`] : []))

  test('a day opens with one, and a message an hour or more after the one before it gets one', () => {
    expect(lines([item({ id: 'a', at: at(11, 9) }), item({ id: 'b', at: at(11, 9, 59) }), item({ id: 'c', at: at(11, 10, 59) }), item({ id: 'd', at: at(11, 12, 30) })])).toEqual(['Today 9:00 am', 'Today 10:59 am', 'Today 12:30 pm'])
  })

  test('messages minutes apart share one', () => {
    expect(lines([item({ id: 'a', at: at(11, 9) }), item({ id: 'b', at: at(11, 9, 20) }), item({ id: 'c', at: at(11, 9, 40) })])).toEqual(['Today 9:00 am'])
  })

  test('an older day is named by its weekday, then by its date', () => {
    expect(lines([item({ id: 'a', at: at(1, 8, 5) }), item({ id: 'b', at: at(8, 8, 5) }), item({ id: 'c', at: at(10, 22, 1) })])).toEqual(['December 1 8:05 am', 'Tuesday 8:05 am', 'Yesterday 10:01 pm'])
  })

  test('a message being sent an hour after the last one gets one too', () => {
    const p = { cid: 'c1', at: at(11, 14), text: 'Hi', kind: 'text' as const, body: { id: 'c1', text: 'Hi' } }
    expect(rowsOf([item({ id: 'a', at: at(11, 9) })], [p], false, now, 'en-US').flatMap((r) => (r.k === 'time' ? [r.time] : []))).toEqual(['9:00 am', '2:00 pm'])
  })
})

describe('when a message was read', () => {
  const { readWords } = require('../src/chat/status') as { readWords: (at: string | undefined, now?: Date, locale?: string) => string }
  const now = new Date(2026, 11, 11, 15)

  test('today it is the time', () => {
    expect(readWords(new Date(2026, 11, 11, 1, 39).toISOString(), now, 'en-US')).toBe('1:39 am')
  })

  test('on an earlier day it is the day', () => {
    expect(readWords(new Date(2026, 11, 10, 23, 59).toISOString(), now, 'en-US')).toBe('Yesterday')
    expect(readWords(new Date(2026, 11, 8, 12).toISOString(), now, 'en-US')).toBe('Tuesday')
  })

  test('with no time kept there is nothing after Read', () => {
    expect(readWords(undefined, now)).toBe('')
  })
})

describe('recording a voice note, step by step', () => {
  const { voiceStep } = require('../src/chat/voice-steps') as typeof import('../src/chat/voice-steps')

  test('a tap starts it, and Stop keeps it to be played, sent or thrown away', () => {
    expect(voiceStep('idle', 'start')).toEqual({ at: 'recording', do: 'begin' })
    expect(voiceStep('recording', 'stop')).toEqual({ at: 'stopped', do: 'end' })
    expect(voiceStep('stopped', 'send')).toEqual({ at: 'idle', do: 'send' })
    expect(voiceStep('stopped', 'discard')).toEqual({ at: 'idle', do: 'drop' })
  })

  test('Send while recording sends it as it stands, and the cross throws it away', () => {
    expect(voiceStep('recording', 'send')).toEqual({ at: 'idle', do: 'send' })
    expect(voiceStep('recording', 'discard')).toEqual({ at: 'idle', do: 'drop' })
  })

  test('ten minutes, a call, or leaving the app stop it and keep it: it is never sent on its own', () => {
    for (const why of ['full', 'away', 'cut'] as const) expect(voiceStep('recording', why)).toEqual({ at: 'stopped', do: 'end' })
    expect(voiceStep('stopped', 'away')).toEqual({ at: 'stopped' })
    expect(voiceStep('stopped', 'full')).toEqual({ at: 'stopped' })
  })

  test('Back while recording stops it, and Back again throws it away', () => {
    expect(voiceStep('recording', 'back')).toEqual({ at: 'stopped', do: 'end' })
    expect(voiceStep('stopped', 'back')).toEqual({ at: 'idle', do: 'drop' })
    // Nothing is being recorded: Back is the phone's own.
    expect(voiceStep('idle', 'back')).toEqual({ at: 'idle' })
  })

  test('a microphone that is refused, or that will not start, ends the recording with nothing kept', () => {
    expect(voiceStep('recording', 'refused')).toEqual({ at: 'idle', do: 'drop' })
  })

  test('nothing starts a second recording over one in hand', () => {
    expect(voiceStep('recording', 'start')).toEqual({ at: 'recording' })
    expect(voiceStep('stopped', 'start')).toEqual({ at: 'stopped' })
  })
})

describe('a voice note going up', () => {
  const { goingUp } = require('../src/chat/bars') as typeof import('../src/chat/bars')

  test('its pill names its type and size where the length will be', () => {
    expect(goingUp({ mime: 'audio/mp4', name: 'voice.m4a', size: 31 * 1024 })).toBe('M4A \u2022 31 kB')
    expect(goingUp({ mime: 'audio/mp4' })).toBe('M4A')
    expect(goingUp(undefined)).toBe('')
  })
})

describe('what may be attached to one message', () => {
  const { fit, take, tooBig, sentAsIs, MAX_ITEMS, MAX_MB, LONG_EDGE } = require('@shared/attach') as typeof import('@shared/attach')

  test('ten items at most, and it says how many were left out', () => {
    expect(MAX_ITEMS).toBe(10)
    expect(take(['a', 'b'], ['c'])).toEqual({ list: ['a', 'b', 'c'], left: 0 })
    const many = Array.from({ length: 14 }, (_, i) => `n${i}`)
    expect(take(['a'], many)).toEqual({ list: ['a', ...many.slice(0, 9)], left: 5 })
    expect(take(many.slice(0, 10), ['x'])).toEqual({ list: many.slice(0, 10), left: 1 })
  })

  test('an item over 64 MB is too big, and one whose size is not known is let through to the server', () => {
    expect(MAX_MB).toBe(64)
    expect(tooBig(64 * 1024 * 1024)).toBe(false)
    expect(tooBig(64 * 1024 * 1024 + 1)).toBe(true)
    expect(tooBig(undefined)).toBe(false)
  })

  test('a photo is sent with its longest edge at 1600 at most, and is never made larger', () => {
    expect(LONG_EDGE).toBe(1600)
    expect(fit(4000, 3000)).toEqual({ w: 1600, h: 1200 })
    expect(fit(3000, 4000)).toEqual({ w: 1200, h: 1600 })
    expect(fit(800, 600)).toEqual({ w: 800, h: 600 })
    expect(fit(0, 0)).toEqual({ w: 0, h: 0 })
    expect(fit(4000, 1)).toEqual({ w: 1600, h: 1 })
  })

  test('a moving picture and a drawing go as they are', () => {
    expect(sentAsIs('image/gif')).toBe(true)
    expect(sentAsIs('image/svg+xml')).toBe(true)
    expect(sentAsIs('image/jpeg')).toBe(false)
    expect(sentAsIs('image/heic')).toBe(false)
  })
})

describe('the human check on the sign-in screen', () => {
  const { answerFor } = require('../src/lib/check-rules') as typeof import('../src/lib/check-rules')

  test('until the server has said whether a check is set up, there is no answer to send, so Send code waits', () => {
    expect(answerFor(undefined, undefined)).toBeUndefined()
    expect(answerFor(undefined, 'tok')).toBeUndefined()
  })

  test('where a check is set up, the answer is the one it gave, and there is none until it has', () => {
    expect(answerFor(true, undefined)).toBeUndefined()
    expect(answerFor(true, 'tok-123')).toBe('tok-123')
  })

  test("where none is set up (a developer's machine) the empty answer goes at once", () => {
    expect(answerFor(false, undefined)).toBe('')
    expect(answerFor(false, 'stale')).toBe('')
  })
})

describe('a link to a file Impulse made', () => {
  const { filePlace } = require('../src/lib/links') as typeof import('../src/lib/links')
  const files = 'https://files.example.test'

  test("on Impulse's files address it opens at the page's place on the app's own address, where the person is signed in", () => {
    // The files address never knows who is looking, so it offered "Sign in" even to the page's owner in the app.
    expect(filePlace('https://files.example.test/ab12cd34-a-weekend-in-the-hills', files)).toBe('/p/ab12cd34')
    expect(filePlace('https://files.example.test/ab12cd34?x=1', files)).toBe('/p/ab12cd34')
    expect(filePlace('https://files.example.test/ab12cd34/', files)).toBe('/p/ab12cd34')
    expect(filePlace('https://files.example.test/a%2Fb', files)).toBe('/p/a%2Fb')
  })

  test('a path on the files address that is not one page is not taken for one', () => {
    for (const url of ['https://files.example.test/', 'https://files.example.test/a/b', 'https://files.example.test']) expect(filePlace(url, files)).toBeUndefined()
  })

  test('any other address is not, however alike it looks', () => {
    for (const url of ['https://files.example.test.evil.example/x', 'https://evil.example/files.example.test', 'http://files.example.test/x', 'https://files.example.test@evil.example/x', 'not a link']) expect(filePlace(url, files)).toBeUndefined()
  })

  test('with no files address known, nothing is taken for one', () => {
    expect(filePlace('https://files.example.test/ab12cd34', undefined)).toBeUndefined()
    expect(filePlace('https://files.example.test/ab12cd34', '')).toBeUndefined()
  })
})

describe('the accounts that can be connected', () => {
  const { ready, soonLabel } = require('@shared/connectors') as typeof import('@shared/connectors')

  test('one that is set up, or already connected, is offered. The rest are coming soon', () => {
    expect(ready({ connected: false, available: true })).toBe(true)
    expect(ready({ connected: true, available: false })).toBe(true)
    expect(ready({ connected: false, available: false })).toBe(false)
    // An older server said nothing of it: nothing is offered that may not work.
    expect(ready({ connected: false })).toBe(false)
  })

  test('one still being tried out says so', () => {
    expect(soonLabel({ beta: false })).toBe('Coming soon')
    expect(soonLabel({ beta: true })).toBe('Beta, coming soon')
  })
})

describe('a group chat', () => {
  const { exitWords, groupName, GROUP_NAME_MAX } = require('@shared/groups') as typeof import('@shared/groups')

  test('its name is kept tidy, and a name of spaces is no name', () => {
    expect(groupName('  Weekend   trip ')).toBe('Weekend trip')
    expect(groupName('   ')).toBe('')
    expect(groupName('x'.repeat(GROUP_NAME_MAX + 9))).toHaveLength(GROUP_NAME_MAX)
  })

  test('exiting one with others in it is an exit, and they are told they can come back', () => {
    const w = exitWords('Weekend trip', false)
    expect(w.title).toBe('Exit "Weekend trip"?')
    expect(w.button).toBe('Exit group')
    expect(w.text).toMatch(/come back with its invite link/)
  })

  test('exiting one alone deletes it, and the person is told so before', () => {
    const w = exitWords('Weekend trip', true)
    expect(w.title).toBe('Delete "Weekend trip"?')
    expect(w.button).toBe('Delete group')
    expect(w.text).toMatch(/deletes the group and everything said in it/)
  })
})

describe('a human check that fails or stays silent', () => {
  const { retryAfter, CHECK_SILENCE_MS } = require('../src/lib/check-rules') as typeof import('../src/lib/check-rules')

  test('is asked again by itself a few times, each wait longer than the last', () => {
    expect(retryAfter(0)).toBe(2000)
    expect(retryAfter(1)).toBe(4000)
    expect(retryAfter(2)).toBe(8000)
  })

  test('and then the app stops and says so, for the person to try again', () => {
    expect(retryAfter(3)).toBeUndefined()
    expect(retryAfter(9)).toBeUndefined()
  })

  test('silence is given time before it counts as a failure', () => {
    expect(CHECK_SILENCE_MS).toBeGreaterThanOrEqual(15000)
  })
})

describe('a call inside the app', () => {
  const walk = (events: CallEvent[], from: CallAt = 'idle') => events.reduce<{ at: CallAt; did: string[] }>((s, e) => {
    const next = callStep(s.at, e)
    return { at: next.at, did: next.do ? [...s.did, next.do] : s.did }
  }, { at: from, did: [] })

  it('asks for the microphone, rings, is live from the first sound, and ends', () => {
    expect(walk(['start'])).toEqual({ at: 'asking', did: ['ask'] })
    expect(walk(['start', 'allowed'])).toEqual({ at: 'ringing', did: ['ask', 'ring'] })
    expect(walk(['start', 'allowed', 'answered'])).toEqual({ at: 'live', did: ['ask', 'ring'] })
    expect(walk(['start', 'allowed', 'answered', 'hangup'])).toEqual({ at: 'ended', did: ['ask', 'ring', 'stop'] })
    // Impulse saying goodbye closes the socket: that is the call ending, not a failure.
    expect(walk(['start', 'allowed', 'answered', 'dropped'])).toEqual({ at: 'ended', did: ['ask', 'ring', 'stop'] })
    expect(walk(['start', 'allowed', 'answered', 'error']).at).toBe('ended')
  })

  it('fails without the microphone, and when it never gets through', () => {
    expect(walk(['start', 'refused'])).toEqual({ at: 'failed', did: ['ask'] })
    expect(walk(['start', 'error']).at).toBe('failed')
    expect(walk(['start', 'allowed', 'dropped'])).toEqual({ at: 'failed', did: ['ask', 'ring', 'stop'] })
    expect(walk(['start', 'allowed', 'error'])).toEqual({ at: 'failed', did: ['ask', 'ring', 'stop'] })
  })

  it('can be ended while it is still asking or ringing', () => {
    expect(walk(['start', 'hangup'])).toEqual({ at: 'ended', did: ['ask'] })
    expect(walk(['start', 'allowed', 'hangup'])).toEqual({ at: 'ended', did: ['ask', 'ring', 'stop'] })
  })

  it('never starts a second call over one that is going on, and stops only once', () => {
    for (const at of ['asking', 'ringing', 'live'] as const) expect(callStep(at, 'start')).toEqual({ at })
    for (const at of ['ended', 'failed', 'idle'] as const) {
      expect(callStep(at, 'hangup')).toEqual({ at })
      expect(callStep(at, 'dropped')).toEqual({ at })
      expect(callStep(at, 'answered')).toEqual({ at })
    }
    // Sound that arrives late, after the answer, changes nothing.
    expect(callStep('live', 'answered')).toEqual({ at: 'live' })
    expect(callStep('asking', 'answered')).toEqual({ at: 'asking' })
    expect(callStep('ringing', 'allowed')).toEqual({ at: 'ringing' })
  })

  it('is forgotten when its screen is left, and can be made again', () => {
    expect(callStep('ended', 'done')).toEqual({ at: 'idle' })
    expect(callStep('failed', 'done')).toEqual({ at: 'idle' })
    expect(callStep('live', 'done')).toEqual({ at: 'live' })
    expect(callStep('ended', 'start')).toEqual({ at: 'asking', do: 'ask' })
    expect(callStep('failed', 'start')).toEqual({ at: 'asking', do: 'ask' })
  })

  it('says where the call is, in whole sentences with no colon but the clock', () => {
    expect(onCall('asking') && onCall('ringing') && onCall('live')).toBe(true)
    expect(onCall('idle') || onCall('ended') || onCall('failed')).toBe(false)
    expect(callLine('asking', 0)).toBe('Asking for the microphone')
    expect(callLine('ringing', 0)).toBe('Calling')
    expect(callLine('live', 0)).toBe('0:00')
    expect(callLine('live', 605)).toBe('10:05')
    expect(callLine('ended', 30)).toBe('Call ended')
    expect(callLine('failed', 0)).toBe('The call did not connect. Please try again.')
    expect(callLine('failed', 0, NO_MICROPHONE)).toBe(NO_MICROPHONE)
    expect(callLine('idle', 0)).toBe('')
    expect(NO_MICROPHONE).not.toMatch(/[:;\u2014]/)
  })
})

describe("what was said on a call, under the call's row", () => {
  it('is shown short, with more behind a tap, only when it is long', () => {
    // The owner, 2026-12-12: a call to a trusted person's Impulse printed its whole transcript in the chat.
    expect(SHORT_LINES).toBe(3)
    expect(isLong('Them: Hi')).toBe(false)
    expect(isLong('Them: Hi\nImpulse: Hello\nThem: Bye')).toBe(false)
    expect(isLong('Them: Hi\nImpulse: Hello\nThem: Is she free?\nImpulse: Yes.')).toBe(true)
    // One long line wraps past three lines on a phone as well.
    expect(isLong('Impulse: ' + 'She is free on Saturday evening and likes Italian food. '.repeat(4))).toBe(true)
    expect(isLong('')).toBe(false)
  })
})

describe('threads in the chat', () => {
  const t = (id: string, count: number, name?: string) => ({ id, count, ...(name ? { name } : {}) })

  test('the main chat shows a line under the last message of each run of a thread, and the thread itself shows none', () => {
    const items = [
      item({ id: 'a', from: 'me', text: 'Dinner Friday', topic: t('t1', 3) }),
      item({ id: 'b', text: 'Which place', topic: t('t1', 3) }),
      item({ id: 'c', from: 'me', text: 'Something else' }),
      item({ id: 'd', from: 'me', text: 'Italian', topic: t('t1', 3) }),
      item({ id: 'e', text: 'Flights', topic: t('t2', 4, 'Rome in May') }),
    ]
    const runs = (rows: ReturnType<typeof rowsOf>) => rows.flatMap((r) => (r.k === 'msg' && r.run ? [[r.item.id, r.run.words]] : []))
    expect(runs(rowsOf(items, [], false, new Date('2026-12-11T12:00:00Z'), 'en-US', true))).toEqual([['b', '3 messages'], ['d', '3 messages'], ['e', 'Rome in May']])
    expect(runs(rowsOf(items, [], false, new Date('2026-12-11T12:00:00Z'), 'en-US'))).toEqual([])
  })

  test('a thread of one message has no line', () => {
    const rows = rowsOf([item({ id: 'a', text: 'Alone', topic: t('t1', 1) })], [], false, new Date('2026-12-11T12:00:00Z'), 'en-US', true)
    expect(rows.some((r) => r.k === 'msg' && r.run)).toBe(false)
  })

  test('the person replies in a thread in their own chat, never inside a thread or on a mail, and with a quote in a group', () => {
    const said = item({ id: 'm1', text: 'Dinner at 8' })
    expect(actionsFor(said, 'chat')?.reply).toBe(true)
    expect(actionsFor(said, 'topic')?.reply).toBe(false)
    expect(actionsFor(said, 'group')?.reply).toBe(true)
    expect(actionsFor(item({ id: 'm2', kind: 'email', text: 'Your receipt' }), 'chat')?.reply).toBe(false)
  })

  test("a notification of a reply in a thread opens the thread, in the app and from a link", () => {
    expect(routeFor('/chat/topic/t-1')).toEqual({ screen: 'topic', id: 't-1' })
    expect(appPath('https://app.impulse.you/chat/topic/t-1').to).toBe('/topic/t-1')
  })

  test('a swiped message follows the finger to the arming point, then is held back, and only past it replies', () => {
    expect(swipeShift(-30)).toBe(0)
    expect(swipeShift(30)).toBe(30)
    expect(swipeShift(SWIPE_ARM)).toBe(SWIPE_ARM)
    expect(swipeShift(SWIPE_ARM + 20)).toBeLessThan(SWIPE_ARM + 20)
    expect(swipeShift(400)).toBe(SWIPE_MAX)
    expect(swipeArmed(SWIPE_ARM - 1)).toBe(false)
    expect(swipeArmed(SWIPE_ARM)).toBe(true)
  })
})

describe("the call's screen once the call is over", () => {
  test('a call that ended closes its screen a moment later, as on the web, and a failed one stays to say why', () => {
    const { ENDED_SHOWN_MS } = require('@shared/call') as typeof import('@shared/call')
    expect(closesBySelf('ended')).toBe(true)
    expect(closesBySelf('failed')).toBe(false)
    for (const at of ['idle', 'asking', 'ringing', 'live'] as CallAt[]) expect(closesBySelf(at)).toBe(false)
    expect(ENDED_SHOWN_MS).toBeGreaterThanOrEqual(800)
    expect(ENDED_SHOWN_MS).toBeLessThanOrEqual(2500)
  })
})

describe('a call on Android and on an iPhone', () => {
  test("a call can be made in the app's own build on both, and never in Expo Go or a browser", () => {
    expect(canCallOn('android', false)).toBe(true)
    expect(canCallOn('ios', false)).toBe(true)
    expect(canCallOn('android', true)).toBe(false)
    expect(canCallOn('ios', true)).toBe(false)
    expect(canCallOn('web', false)).toBe(false)
  })

  test("Android is put in a call's mode, and the earpiece or speaker is chosen apart from it", () => {
    expect(callSession('android', false)).toEqual({ android: { mode: 'inCommunication' } })
    expect(callSession('android', true)).toEqual({ android: { mode: 'inCommunication' } })
  })

  test("an iPhone plays and records as a voice call, on the earpiece unless the speaker is on, with a headset's microphone allowed", () => {
    expect(callSession('ios', false)).toEqual({ ios: { category: 'playAndRecord', mode: 'voiceChat', options: ['allowBluetoothHFP'] } })
    expect(callSession('ios', true)).toEqual({ ios: { category: 'playAndRecord', mode: 'voiceChat', options: ['allowBluetoothHFP', 'defaultToSpeaker'] } })
  })
})
