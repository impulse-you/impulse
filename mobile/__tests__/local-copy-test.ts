// A copy of everything Impulse keeps, and restoring it: the same conversation and notes come back, and a file that is
// not a copy changes nothing.
import { messages, notes, profile } from '@/local/db/repo'
import { makeCopy, restoreCopy } from '@/local/export'
import { startWith } from '@/local/start'
import { nodeDb } from './helpers/nodedb'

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
