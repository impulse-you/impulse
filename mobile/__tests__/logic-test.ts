// The app's rules that need no screen: what the line under a message says, how the conversation is cut into rows,
// how the live stream's bytes become events, what a link opens, and the small helpers of the sign-in screens.
import type { ChatItem } from '@shared/chat'
import { birthDate } from '@/lib/birth'
import { findCountries, flag } from '@/lib/country-find'
import { ownPath, routeFor } from '@/lib/links'
import { stateOf } from '@/lib/notify-state'
import { readEvents } from '@/lib/sse'
import { tooOld } from '@/lib/version'
import { bars } from '@/chat/bars'
import { rowsOf } from '@/chat/rows'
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

  test("today has no day name, an earlier day has, and only the person's newest message carries the line", () => {
    const items = [item({ id: 'a', at: at(10, 9), text: 'Yesterday' }), item({ id: 'b', cid: 'cb', from: 'me', at: at(11, 9), text: 'First' }), item({ id: 'c', at: at(11, 10) }), item({ id: 'd', cid: 'cd', from: 'me', at: at(11, 11), text: 'Second' })]
    const rows = rowsOf(items, [], false, now)
    expect(rows.map((r) => (r.k === 'day' ? `day:${r.label}` : r.item.id))).toEqual(['day:Yesterday', 'a', 'b', 'c', 'd'])
    const withLine = rows.filter((r) => r.k === 'msg' && r.status)
    expect(withLine.map((r) => (r.k === 'msg' ? r.item.id : ''))).toEqual(['d'])
  })

  test('a message being sent is shown last, and not twice once its stored copy has arrived', () => {
    const p = { cid: 'c9', at: at(11, 11), text: 'On my way', kind: 'text' as const, body: { id: 'c9', text: 'On my way' } }
    const waiting = rowsOf([item({ id: 'a', at: at(11, 9) })], [p], false, now)
    expect(waiting.map((r) => (r.k === 'msg' ? r.item.id : ''))).toEqual(['a', 'p:c9'])
    expect(waiting.at(-1)).toMatchObject({ status: { kind: 'sending' }, failed: false })
    const stored = rowsOf([item({ id: 'a', at: at(11, 9) }), item({ id: 's9', cid: 'c9', from: 'me', at: at(11, 11), text: 'On my way' })], [p], false, now)
    expect(stored.map((r) => (r.k === 'msg' ? r.item.id : ''))).toEqual(['a', 's9'])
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
    expect(routeFor('/settings/privacy?x=1')).toEqual({ screen: 'web', to: '/settings/privacy?x=1' })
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
