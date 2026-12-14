// A copy of everything Impulse keeps, and restoring it: the same conversation and notes come back, and a file that is
// not a copy changes nothing.
import { notifyAt } from '@/lib/notify'
import { messages, notes, profile, schedules, tasks } from '@/local/db/repo'
import { makeCopy, MOVED, restoreCopy } from '@/local/export'
import { startWith } from '@/local/start'
import { nodeDb } from './helpers/nodedb'

jest.mock('@/lib/notify', () => ({ notifyAt: jest.fn(async () => `n${Math.random()}`), cancelNotify: jest.fn(async () => undefined) }))
jest.mock('expo-localization', () => ({ getCalendars: () => [{ timeZone: 'UTC' }], getLocales: () => [{ currencyCode: 'USD' }] }))

test('a copy restored on a new phone brings back the conversation, the notes and the person', async () => {
  await startWith(nodeDb())
  await profile.set({ name: 'Asha' })
  await messages.add({ sender: 'me', text: 'remember I like tea' })
  await notes.keep({ kind: 'preference', text: 'Likes tea' })
  const copy = JSON.parse(JSON.stringify(await makeCopy()))
  expect(JSON.stringify(copy)).not.toMatch(/secret_key|box_key/)

  await startWith(nodeDb())
  await restoreCopy(copy)
  expect((await profile.get())?.name).toBe('Asha')
  expect((await messages.page()).items.map((m) => m.text)).toEqual(['remember I like tea'])
  expect((await notes.all()).map((n) => n.text)).toEqual(['Likes tea'])
})

test('a file that is not a copy is refused and nothing changes', async () => {
  await startWith(nodeDb())
  await notes.keep({ kind: 'fact', text: 'Has a dog' })
  await expect(restoreCopy({ hello: 1 })).rejects.toThrow(/not a copy of Impulse/)
  expect((await notes.all()).map((n) => n.text)).toEqual(['Has a dog'])
})

test('a restored repeating reminder is handed to this phone for its next few times, and work from the other phone is ended plainly', async () => {
  await startWith(nodeDb())
  await profile.set({ name: 'Asha' })
  const next = new Date(Date.now() + 3600_000)
  await schedules.add({ what: 'reminder', words: 'Water the plants', setBy: 'person', at: next.toISOString(), cron: `${next.getUTCMinutes()} ${next.getUTCHours()} * * *`, nextAt: next.toISOString() })
  await tasks.add({ title: 'Order groceries', goal: 'x', kind: 'browse', status: 'running' })
  const copy = JSON.parse(JSON.stringify(await makeCopy()))
  await startWith(nodeDb())
  jest.mocked(notifyAt).mockClear()
  await restoreCopy(copy)
  expect(jest.mocked(notifyAt).mock.calls.length).toBeGreaterThan(1)
  const [s] = await schedules.active()
  expect(s!.notification!.split(',').length).toBe(jest.mocked(notifyAt).mock.calls.length)
  expect((await tasks.list())[0]).toMatchObject({ status: 'failed', result: MOVED })
})
