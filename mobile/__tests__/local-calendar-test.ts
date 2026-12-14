// The phone calendar's rules that need no phone: which days words name, and when someone is free.
import { freeTimes, rangeOf, type CalEvent } from '@/local/connect/phone'

jest.mock('expo-calendar/legacy', () => ({}))
jest.mock('expo-contacts', () => ({ ContactField: {}, Contact: {}, getPermissionsAsync: jest.fn(), requestPermissionsAsync: jest.fn() }))

// A Wednesday morning.
const now = new Date(2026, 11, 16, 9, 30)
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m)

test('no words is the rest of today; a day is that whole day; the weekend is Saturday and Sunday', () => {
  expect(rangeOf(undefined, now)).toEqual({ from: now, to: at(17, 0) })
  expect(rangeOf('tomorrow', now)).toEqual({ from: at(17, 0), to: at(18, 0) })
  expect(rangeOf('this weekend', now)).toEqual({ from: at(19, 0), to: at(21, 0) })
  expect(rangeOf('this week', now)).toEqual({ from: now, to: at(23, 0) })
})

test('free time is the gaps of half an hour or more between 8 am and 9 pm, around busy events', () => {
  const busy: CalEvent[] = [
    { id: '1', title: 'Standup', start: at(17, 9), end: at(17, 9, 15), allDay: false },
    { id: '2', title: 'Lunch', start: at(17, 12), end: at(17, 13), allDay: false },
    { id: '3', title: 'Holiday', start: at(17, 0), end: at(18, 0), allDay: true },
  ]
  const free = freeTimes(busy, at(17, 0), at(18, 0))
  expect(free.map((f) => [f.start.getHours() * 60 + f.start.getMinutes(), f.end.getHours() * 60 + f.end.getMinutes()])).toEqual([[8 * 60, 9 * 60], [9 * 60 + 15, 12 * 60], [13 * 60, 21 * 60]])
})
