// A task's end in the chat: what it came to is said in words, which the chat shows, never behind a second card.
import { messages, tasks } from '@/local/db/repo'
import { startWith } from '@/local/start'
import { addWorker, kickWork, startTask } from '@/local/work/runner'
import { nodeDb } from './helpers/nodedb'

jest.mock('@/lib/notify', () => ({ notifyAt: jest.fn(async () => 'n1'), cancelNotify: jest.fn(async () => undefined), cancelAllNotify: jest.fn(async () => undefined) }))
jest.mock('expo-localization', () => ({ getCalendars: () => [{ timeZone: 'UTC' }], getLocales: () => [{ currencyCode: 'USD' }] }))

test('a finished task says what it came to in words, with no card hiding them', async () => {
  await startWith(nodeDb())
  addWorker('plan', async () => ({ result: 'Your week is planned. Monday is the gym.' }))
  const id = await startTask({ title: 'Plan my week', goal: 'Plan my week', kind: 'plan' })
  await kickWork()
  expect((await tasks.byId(id))!.status).toBe('done')
  const last = (await messages.page()).items.at(-1)!
  expect(last).toMatchObject({ text: 'Your week is planned. Monday is the gym.' })
  expect(last.card).toBeUndefined()
})

test('work still running when everything is erased says nothing in the fresh chat', async () => {
  await startWith(nodeDb())
  let finishWork: (v: { result: string }) => void = () => undefined
  addWorker('research', () => new Promise((resolve) => (finishWork = resolve)))
  await startTask({ title: 'Look something up', goal: 'x', kind: 'research' })
  const working = kickWork()
  await new Promise((r) => setTimeout(r, 0))
  // Erase everything: the database is replaced by a fresh one while the task is still working.
  await startWith(nodeDb())
  finishWork({ result: 'Here is what I found about your old life.' })
  await working
  expect((await messages.page()).items).toEqual([])
  expect(await tasks.list()).toEqual([])
})
