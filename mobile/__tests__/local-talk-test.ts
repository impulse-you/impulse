// Calling Impulse: what is heard is sent as a message, the answer is read out and the call listens again; muting holds
// through an answer on its way; an answer that never comes ends the wait with a line; and a build without speech or
// a refused microphone says which.
import * as Speech from 'expo-speech'
import { emitLive } from '@/lib/live'
import { messages } from '@/local/db/repo'
import { handle } from '@/local/routes'
import { startWith } from '@/local/start'
import { ANSWER_WAIT_MS, endTalk, muteTalk, startTalk, STILL_THINKING, talkNow } from '@/local/voice/talk'
import { recognition } from '@/local/voice/recorder'
import { nodeDb } from './helpers/nodedb'

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-GB', currencyCode: 'GBP' }], getCalendars: () => [{ timeZone: 'UTC' }] }))
jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: jest.fn() }))
jest.mock('@/local/routes', () => ({ ...jest.requireActual('@/local/routes'), handle: jest.fn() }))
jest.mock('@/local/voice/recorder', () => {
  const mockListeners = new Map()
  const mockMod = {
    requestPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
    addListener: (name: string, f: (e: unknown) => void) => (mockListeners.set(name, f), { remove: () => mockListeners.delete(name) }),
    start: jest.fn(),
    stop: jest.fn(),
    abort: jest.fn(),
    supportsOnDeviceRecognition: () => true,
    mockHear: (name: string, e: unknown) => mockListeners.get(name)?.(e),
  }
  let mockOn = true
  let mockHearing = 'ready'
  return { recognition: () => (mockOn ? { ExpoSpeechRecognitionModule: mockMod } : undefined), mockPresent: (p: boolean) => (mockOn = p), speechLang: () => 'en-GB', speechReady: async () => mockHearing, mockHearing: (h: string) => (mockHearing = h) }
})

type Fake = { start: jest.Mock; abort: jest.Mock; requestPermissionsAsync: jest.Mock; mockHear(name: string, e: unknown): void }
const rec = () => recognition()!.ExpoSpeechRecognitionModule as unknown as Fake
const present = (p: boolean) => (jest.requireMock('@/local/voice/recorder') as { mockPresent(p: boolean): void }).mockPresent(p)
const hear = (text: string) => rec().mockHear('result', { isFinal: true, results: [{ transcript: text }] })
const flush = () => new Promise<void>((r) => setImmediate(() => r()))
/** Impulse answers the next message sent, as the chat would. */
function answersWith(text: string) {
  jest.mocked(handle).mockImplementationOnce(async () => {
    setTimeout(() => void messages.add({ sender: 'impulse', text }).then(() => emitLive({ t: 'thread', id: 'impulse' })), 5)
    return { status: 200, body: {} }
  })
}

beforeEach(async () => {
  await startWith(nodeDb())
  present(true)
  jest.clearAllMocks()
})
afterEach(() => endTalk())

test('what is heard is sent, the answer is read out without its links, and the call listens again', async () => {
  await startTalk()
  expect(talkNow().at).toBe('listening')
  answersWith('Your train leaves at 9. Details at https://example.com/t')
  hear('when does my train leave')
  expect(talkNow()).toMatchObject({ at: 'thinking', heard: 'when does my train leave' })
  await new Promise((r) => setTimeout(r, 30))
  expect(handle).toHaveBeenCalledWith('POST', '/chat/send', expect.objectContaining({ text: 'when does my train leave' }), undefined)
  expect(talkNow().at).toBe('speaking')
  const [said, opts] = jest.mocked(Speech.speak).mock.calls[0]!
  expect(said).toBe('Your train leaves at 9. Details at the link in the chat')
  rec().start.mockClear()
  opts!.onDone!()
  expect(talkNow().at).toBe('listening')
  expect(rec().start).toHaveBeenCalledTimes(1)
})

test('muted while Impulse thinks, the answer is still read out and the call then waits, muted', async () => {
  await startTalk()
  answersWith('Done.')
  hear('remind me at six')
  muteTalk(true)
  await new Promise((r) => setTimeout(r, 30))
  expect(talkNow()).toMatchObject({ at: 'speaking', muted: true })
  rec().start.mockClear()
  jest.mocked(Speech.speak).mock.calls[0]![1]!.onDone!()
  expect(talkNow()).toMatchObject({ at: 'listening', muted: true })
  expect(rec().start).not.toHaveBeenCalled()
  muteTalk(false)
  expect(rec().start).toHaveBeenCalledTimes(1)
})

test('an answer that does not come ends the wait with a line, and the call goes on', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] })
  try {
    await startTalk()
    jest.mocked(handle).mockResolvedValueOnce({ status: 200, body: {} })
    hear('plan my week')
    await flush()
    await flush()
    jest.advanceTimersByTime(ANSWER_WAIT_MS + 1)
    await flush()
    await flush()
    expect(jest.mocked(Speech.speak).mock.calls[0]![0]).toBe(STILL_THINKING)
  } finally {
    jest.useRealTimers()
  }
})

test('a build without speech recognition, and a refused microphone, each say so', async () => {
  present(false)
  await startTalk()
  expect(talkNow().at).toBe('cannot')
  endTalk()
  present(true)
  rec().requestPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: false })
  await startTalk()
  expect(talkNow().at).toBe('denied')
  muteTalk(true)
  expect(talkNow().muted).toBe(false)
})

test('a phone still getting its speech pack says so, and does not listen', async () => {
  const mocked = jest.requireMock('@/local/voice/recorder') as { mockHearing(h: string): void }
  mocked.mockHearing('fetching')
  try {
    await startTalk()
    expect(talkNow().at).toBe('fetching')
    expect(rec().start).not.toHaveBeenCalled()
  } finally {
    mocked.mockHearing('ready')
  }
})
