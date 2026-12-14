// Erasing everything: the database is closed before its file is deleted (the phone refuses to delete an open one),
// and the model, the files sent and the browser's logins go with it.
import { erase } from '@/local/erase'
import { startWith } from '@/local/start'
import { nodeDb } from './helpers/nodedb'

const mockOrder: string[] = []
jest.mock('@/lib/notify', () => ({ cancelAllNotify: jest.fn(async () => mockOrder.push('notifications')) }))
jest.mock('@/local/db/expo', () => ({ deletePhoneDb: jest.fn(async () => mockOrder.push('delete database')) }))
jest.mock('@/local/model/download', () => ({ ...jest.requireActual('@/local/model/download'), forgetModels: jest.fn(async () => mockOrder.push('model file')) }))
jest.mock('@/local/work/background', () => ({ ...jest.requireActual('@/local/work/background'), forgetBrowser: jest.fn(async () => mockOrder.push('browser')) }))
jest.mock('@/lib/store', () => ({ ...jest.requireActual('@/lib/store'), kept: { clearPerson: jest.fn(async () => void mockOrder.push('kept')), get: jest.fn(async () => undefined), set: jest.fn(), remove: jest.fn() } }))
jest.mock('expo-localization', () => ({ getCalendars: () => [{ timeZone: 'UTC' }], getLocales: () => [{ currencyCode: 'USD' }] }))

test('the database is closed before its file is deleted, and the model and the browser go too', async () => {
  const d = nodeDb()
  d.close = jest.fn(async () => void mockOrder.push('close database'))
  await startWith(d)
  await erase()
  expect(mockOrder).toEqual(expect.arrayContaining(['notifications', 'browser', 'model file']))
  expect(mockOrder.indexOf('close database')).toBeGreaterThan(-1)
  expect(mockOrder.indexOf('close database')).toBeLessThan(mockOrder.indexOf('delete database'))
})
