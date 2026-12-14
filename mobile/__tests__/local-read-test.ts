// Reading what the person sends: a PDF is read in Impulse's browser and answered from, a locked or pictures-only one
// says why it cannot be, a long one asked what it says is summarised part by part, and a request with a link reads
// that page rather than searching.
import { messages, tasks } from '@/local/db/repo'
import { linksIn, findOut } from '@/local/browser/search'
import { readWorker, SAY_WHAT, PDF_WORDS, wantsGist } from '@/local/files/read'
import { pdfSteps, READ_PDF, LOAD_PDFJS, CHUNK } from '@/local/files/pdf'
import { handle } from '@/local/routes'
import { kickChat } from '@/local/engine/turn'
import { setModel } from '@/local/model'
import { scripted } from '@/local/model/scripted'
import { startWith } from '@/local/start'
import { nodeDb } from './helpers/nodedb'

const mockPages: { now: unknown } = { now: { locked: false, pages: [], total: 0 } }
const mockOpened: string[] = []
jest.mock('@/local/browser/driver', () => ({
  claim: jest.fn(() => true),
  release: jest.fn(),
  open: jest.fn(async (u: string) => void mockOpened.push(u)),
  run: jest.fn(async (script: string) => {
    if (script.includes('getDocument')) return mockPages.now
    if (script.includes('document.body')) return { title: 'Opening hours', text: 'The museum opens at 10 am and closes at 6 pm every day except Monday.' }
    return true
  }),
}))
jest.mock('expo-file-system', () => ({
  File: class {
    uri: string
    constructor(u: string) {
      this.uri = u
    }
    get size() {
      return 1000
    }
    async base64() {
      return 'JVBERi0xLjQK'
    }
  },
  Directory: class {},
  Paths: {},
}))
jest.mock('@/local/work/runner', () => ({ ...jest.requireActual('@/local/work/runner'), kickWork: jest.fn(async () => undefined) }))
jest.mock('@/lib/notify', () => ({ notifyAt: jest.fn(async () => 'n1'), cancelNotify: jest.fn(async () => undefined), cancelAllNotify: jest.fn(async () => undefined) }))
jest.mock('expo-localization', () => ({ getCalendars: () => [{ timeZone: 'UTC' }], getLocales: () => [{ currencyCode: 'USD' }] }))

beforeEach(async () => {
  await startWith(nodeDb())
  mockOpened.length = 0
})

const task = async (goal: string, files = [{ uri: 'file:///bill.pdf', name: 'bill.pdf' }]) => (await tasks.byId(await tasks.add({ title: 'Read', goal, kind: 'read', state: { files } })))!

test('a PDF is read and answered from, with no link of its own added', async () => {
  mockPages.now = { locked: false, pages: ['Electricity bill', 'Amount due 42.50 EUR by 1 March 2027'], total: 2 }
  const model = scripted(['You owe 42.50 EUR, due by 1 March 2027.'])
  const out = await readWorker(model, await task('How much do I owe?'), new AbortController().signal)
  expect(out).toEqual({ result: 'You owe 42.50 EUR, due by 1 March 2027.' })
  expect(model.asked[0]!.prompt).toContain('Amount due 42.50 EUR')
  expect(mockOpened[0]).toMatch(/^https:\/\/cdn\.jsdelivr\.net\/npm\/pdfjs-dist@3\.11\.174\//)
})

test('a locked PDF, and one made of pictures, each say why they cannot be read', async () => {
  mockPages.now = { locked: true, pages: [], total: 0 }
  expect(await readWorker(scripted([]), await task(SAY_WHAT), new AbortController().signal)).toEqual({ result: PDF_WORDS.locked })
  mockPages.now = { locked: false, pages: ['', ' '], total: 2 }
  expect(await readWorker(scripted([]), await task(SAY_WHAT), new AbortController().signal)).toEqual({ result: PDF_WORDS.pictures })
})

test('a long document asked what it says is summarised in parts, then answered from them', async () => {
  mockPages.now = { locked: false, pages: Array.from({ length: 40 }, (_, i) => `Page ${i + 1}. ${'The lease runs for two years and the rent is 900 a month. '.repeat(40)}`), total: 40 }
  const model = scripted([])
  const reply = (a: { system?: string }) => (a.system?.includes('this part of a document') ? 'This part is about the lease.' : 'It is a two year lease at 900 a month.')
  for (let i = 0; i < 10; i++) model.more(reply)
  const out = await readWorker(model, await task(SAY_WHAT), new AbortController().signal)
  expect(out).toEqual({ result: 'It is a two year lease at 900 a month.' })
  expect(model.asked.length).toBeGreaterThan(2)
  expect(model.asked.at(-1)!.prompt).toContain('Part 1 of')
})

test('a PDF sent in the chat starts a reading task with what was asked, and no model call', async () => {
  const model = scripted([])
  setModel(model)
  await handle('POST', '/chat/send', { id: 'p1', text: 'when is this due?', files: [{ key: 'file:///bill.pdf', name: 'bill.pdf', mime: 'application/pdf' }] })
  await kickChat()
  const [t] = await tasks.list()
  expect(t).toMatchObject({ kind: 'read', goal: 'when is this due?', title: 'Read bill.pdf' })
  expect((await messages.page()).items.at(-1)!.card).toEqual({ kind: 'task', task: t!.id })
  expect(model.asked).toHaveLength(0)
})

test('a request with a link reads that page instead of searching', async () => {
  const model = scripted([])
  const found = await findOut(model, 'When does it open? https://museum.example/visit.', undefined)
  expect(mockOpened).toEqual(['https://museum.example/visit'])
  expect(found.sources[0]).toMatchObject({ url: 'https://museum.example/visit', title: 'Opening hours' })
  expect(model.asked).toHaveLength(0)
})

test('links are found in a request, at most three, without trailing punctuation', () => {
  expect(linksIn('see https://a.example/x, and (https://b.example/y).')).toEqual(['https://a.example/x', 'https://b.example/y'])
  expect(linksIn('no links here')).toEqual([])
})

test('what counts as asking what a whole document says', () => {
  expect(wantsGist('Can you summarise this?')).toBe(true)
  expect(wantsGist("what's this about")).toBe(true)
  expect(wantsGist('when is the payment due?')).toBe(false)
})

test('the page is given pdf.js first, then the file in parts, then asked for its text', () => {
  const steps = pdfSteps('A'.repeat(CHUNK * 2 + 10))
  expect(steps[0]).toBe(LOAD_PDFJS)
  expect(steps).toHaveLength(5)
  expect(steps.at(-1)).toBe(READ_PDF)
  expect(steps[1]).toContain("window.__impulsePdf = ''")
  expect(steps[2]).toContain("(window.__impulsePdf || '')")
})
