// Reminders kept with the phone's own notifications: a one-off past its time is done, a repeating one moves to its
// next time and is handed over for the few after, and all of them together stay under what a phone holds.
import { cancelNotify, notifyAt } from '@/lib/notify'
import { profile, schedules } from '@/local/db/repo'
import { armReminders, MOST, timesFor } from '@/local/reminders'
import { startWith } from '@/local/start'
import { nodeDb } from './helpers/nodedb'

jest.mock('@/lib/notify', () => ({ notifyAt: jest.fn(async () => `n${Math.random()}`), cancelNotify: jest.fn(async () => undefined) }))
jest.mock('expo-localization', () => ({ getCalendars: () => [{ timeZone: 'UTC' }], getLocales: () => [{ currencyCode: 'USD' }] }))

const now = new Date('2026-12-16T10:00:00Z')
beforeEach(async () => {
  await startWith(nodeDb())
  await profile.set({ name: 'Asha' })
  jest.mocked(notifyAt).mockClear()
  jest.mocked(cancelNotify).mockClear()
})

test('a one-off past its time is done, and what it held is taken back', async () => {
  const id = await schedules.add({ what: 'reminder', words: 'Call the bank', setBy: 'person', at: '2026-12-16T09:00:00Z', nextAt: '2026-12-16T09:00:00Z' })
  await schedules.setNotification(id, 'n-old')
  await armReminders(now)
  expect(await schedules.active()).toEqual([])
  expect(cancelNotify).toHaveBeenCalledWith('n-old')
  expect(notifyAt).not.toHaveBeenCalled()
})

test('a daily one past its time moves to tomorrow, and is handed over for the next eight days', async () => {
  const id = await schedules.add({ what: 'reminder', words: 'Water the plants', setBy: 'person', at: '2026-12-15T08:00:00Z', cron: '0 8 * * *', nextAt: '2026-12-15T08:00:00Z' })
  await schedules.setNotification(id, 'a,b')
  await armReminders(now)
  const s = (await schedules.byId(id))!
  expect(s.nextAt).toBe('2026-12-17T08:00:00.000Z')
  expect(cancelNotify).toHaveBeenCalledWith('a,b')
  const times = jest.mocked(notifyAt).mock.calls.map(([o]) => o.at!.toISOString())
  expect(times[0]).toBe('2026-12-17T08:00:00.000Z')
  expect(times).toHaveLength(8)
  expect(times.at(-1)).toBe('2026-12-24T08:00:00.000Z')
  expect(s.notification!.split(',')).toHaveLength(8)
})

test('all reminders together hold no more than the phone allows', async () => {
  for (let i = 0; i < 10; i++) await schedules.add({ what: 'reminder', words: `Daily ${i}`, setBy: 'person', at: '2026-12-17T08:00:00Z', cron: '0 8 * * *', nextAt: '2026-12-17T08:00:00Z' })
  await armReminders(now)
  expect(jest.mocked(notifyAt).mock.calls.length).toBe(MOST)
})

test('a one-off is handed over once', () => {
  expect(timesFor({ cron: null, nextAt: '2026-12-17T08:00:00Z' }, 'UTC', 48)).toHaveLength(1)
  expect(timesFor({ cron: null, nextAt: null }, 'UTC', 48)).toEqual([])
})
