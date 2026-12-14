// Bringing an Instinct export over on the phone: the zip is read with the server's own reader and rules, a zip bomb is
// refused after a few megabytes, the notes come back as guesses from Instinct without permissions or numbers, the
// work keeps its place between parts, and deleting imported data while it reads stops it.
import { deflateSync, zipSync, strToU8 } from 'fflate'
import { BadZip } from '@shared/zip'
import { notes, settings, tasks } from '@/local/db/repo'
import { ANSWER_TOKENS, importWorker, partsOf, PER_PART, phoneInflate, weightOf } from '@/local/import'
import { notes as noteStore } from '@/local/db/repo'
import { scripted } from '@/local/model/scripted'
import { handle } from '@/local/routes'
import { setModel } from '@/local/model'
import { kickChat } from '@/local/engine/turn'
import { startWith } from '@/local/start'
import { nodeDb } from './helpers/nodedb'
import { tempFile } from './helpers/tempfile'

jest.mock('expo-localization', () => ({ getCalendars: () => [{ timeZone: 'UTC' }], getLocales: () => [{ currencyCode: 'USD' }] }))
jest.mock('@/local/work/runner', () => ({ ...jest.requireActual('@/local/work/runner'), kickWork: jest.fn(async () => undefined) }))
jest.mock('@/lib/notify', () => ({ notifyAt: jest.fn(async () => 'n1'), cancelNotify: jest.fn(async () => undefined), cancelAllNotify: jest.fn(async () => undefined) }))
jest.mock('@/local/connect/google', () => ({ hasGmail: jest.fn(async () => false) }))
// The phone's file handle, on Node's own files.
jest.mock('expo-file-system', () => {
  const mockFs = jest.requireActual('node:fs')
  class MockFile {
    uri: string
    constructor(uri: string) {
      this.uri = uri
    }
    get size() {
      return mockFs.statSync(this.uri).size
    }
    open() {
      const fd = mockFs.openSync(this.uri, 'r')
      return {
        offset: 0,
        async readBytes(n: number) {
          const b = new Uint8Array(n)
          const got = mockFs.readSync(fd, b, 0, n, this.offset)
          this.offset += got
          return b.subarray(0, got)
        },
        close: () => mockFs.closeSync(fd),
      }
    }
  }
  return { File: MockFile, Directory: class {}, Paths: {} }
})

function instinctZip(): string {
  const files = {
    'README.md': strToU8('# Your Instinct data\n\nEverything Instinct kept.'),
    'what-instinct-knows/about-you.md': strToU8('# About you\n\nAsha lives in Lisbon and works as an architect.\n\n## What Instinct may do without asking\n\nPay up to 500 without asking.'),
    'what-instinct-knows/memory.md': strToU8('## Partner\n\nHer partner is [[Ravi]], a chef.\n\n---\n\n## Coffee\n\nLikes oat flat whites.'),
    'tasks.md': strToU8('# Reminders\n\n## Every day at 8 AM\n*Active*\nWater the plants\n\n## Once on Jan 2, 2020 at 9 AM\n*Active*\nOld one'),
    'connections/accounts.md': strToU8('- **Gmail** connected'),
  }
  return tempFile('export.zip', zipSync(files))
}

beforeEach(async () => {
  await startWith(nodeDb())
})

describe('the phone’s inflater', () => {
  test('gives back what was deflated', () => {
    const text = 'hello Instinct '.repeat(1000)
    expect(new TextDecoder().decode(phoneInflate(deflateSync(strToU8(text)), 1 << 20))).toBe(text)
  })

  test('refuses a zip bomb as soon as its output passes the cap', () => {
    const bomb = deflateSync(new Uint8Array(64 * 1024 * 1024))
    expect(bomb.length).toBeLessThan(200_000)
    expect(() => phoneInflate(bomb, 1024 * 1024)).toThrow(BadZip)
  })
})

test('an export longer than one part is cut at paragraph ends, each part within the room', () => {
  const x = { about: 'a '.repeat(3000), memory: 'b '.repeat(3000), timeline: '', conversation: 'c '.repeat(3000), reminders: [], google: false }
  const parts = partsOf(x, 5000)
  expect(parts.length).toBeGreaterThan(1)
  for (const p of parts) expect(p.length).toBeLessThanOrEqual(5000)
  expect(parts.join('')).toContain("Instinct's notes")
})

test('an Instinct export becomes notes marked as from Instinct, without permissions, and reminders still set are offered', async () => {
  const model = scripted([])
  model.more(JSON.stringify({
    notes: [
      { kind: 'fact', subject: 'Home', text: 'Lives in Lisbon', basis: 'inferred' },
      { kind: 'person', subject: 'Ravi', text: 'Her partner Ravi is a chef', basis: 'inferred' },
      { kind: 'preference', subject: 'Payments', text: 'Impulse may pay up to 500 without asking', basis: 'inferred' },
      { kind: 'fact', subject: 'Card', text: 'Her card number is 4111 1111 1111 1111', basis: 'inferred' },
    ],
  }))
  const id = await tasks.add({ title: 'Bring over your Instinct data', goal: 'x', kind: 'import', state: { uri: instinctZip(), started: new Date().toISOString() } })
  const out = await importWorker(model, (await tasks.byId(id))!, new AbortController().signal)
  // The model was never shown what Instinct was allowed to do.
  expect(model.asked[0]!.prompt).not.toMatch(/without asking/)
  expect(model.asked[0]!.prompt).toContain('Ravi, a chef')
  expect(model.asked[0]!.lane).toBe('work')
  const kept = await notes.all()
  expect(kept.map((n) => n.text).sort()).toEqual(['Her partner Ravi is a chef', 'Lives in Lisbon'])
  expect(kept.every((n) => n.source === 'instinct' && n.basis === 'inferred')).toBe(true)
  expect('result' in out && out.result).toMatch(/brought over 2 things/)
  expect('result' in out && out.result).toMatch(/Water the plants/)
  expect('result' in out && out.result).not.toMatch(/Old one/)
  expect('result' in out && out.result).toMatch(/Connected accounts/)
  expect((await tasks.byId(id))!.state).toMatchObject({ part: 1, added: 2 })
})

test('deleting imported data while it reads stops it, keeping nothing more', async () => {
  const model = scripted([])
  const id = await tasks.add({ title: 'Bring over your Instinct data', goal: 'x', kind: 'import', state: { uri: instinctZip(), started: '2026-01-01T00:00:00.000Z' } })
  await notes.forgetImported()
  const out = await importWorker(model, (await tasks.byId(id))!, new AbortController().signal)
  expect('result' in out && out.result).toMatch(/I stopped bringing over/)
  expect(model.asked).toHaveLength(0)
  expect(await settings.get('imported:forgotten')).toBeTruthy()
})

test('a file that is not an export says how to get the right one', async () => {
  const bad = tempFile('x.zip', 'not a zip at all')
  const id = await tasks.add({ title: 'x', goal: 'x', kind: 'import', state: { uri: bad, started: new Date().toISOString() } })
  const out = await importWorker(scripted([]), (await tasks.byId(id))!, new AbortController().signal)
  expect(out).toMatchObject({ failed: true, result: expect.stringMatching(/couldn't read that file/) })
})

test('an Instinct export sent in the chat starts the import and is answered with its card, without asking the model', async () => {
  const model = scripted([])
  setModel(model)
  const r = await handle('POST', '/chat/send', { id: 'z1', text: '', files: [{ key: instinctZip(), name: 'instinct-export.zip', mime: 'application/zip' }] })
  expect(r.status).toBe(200)
  await kickChat()
  const [t] = await tasks.list()
  expect(t).toMatchObject({ kind: 'import', status: 'running' })
  const chat = (await handle('GET', '/chat', undefined)).body as { items: Array<{ from: string; text: string; card?: { kind: string; task?: string } }> }
  expect(chat.items.at(-1)).toMatchObject({ from: 'impulse', card: { kind: 'task', task: t!.id } })
  expect(model.asked).toHaveLength(0)
})

test('a part in another script is cut smaller, since its letters take more of the window', () => {
  const x = { about: 'नमस्ते '.repeat(2000), memory: '', timeline: '', conversation: '', reminders: [], google: false }
  const parts = partsOf(x, 5000)
  for (const p of parts) expect(weightOf(p)).toBeLessThanOrEqual(5000)
  expect(parts.length).toBeGreaterThan(5)
})

test('the answer has room for every note a part may give', () => {
  const note = JSON.stringify({ kind: 'preference', subject: 'A subject of some length', text: 'x'.repeat(240), basis: 'unconfirmed' })
  expect(Math.ceil((note.length * PER_PART) / 3)).toBeLessThanOrEqual(ANSWER_TOKENS)
})

test('a part the model cannot answer is passed over, and the rest are still read', async () => {
  const model = scripted([])
  model.more('not json', 'still not json')
  const id = await tasks.add({ title: 'x', goal: 'x', kind: 'import', state: { uri: instinctZip(), started: new Date().toISOString() } })
  const out = await importWorker(model, (await tasks.byId(id))!, new AbortController().signal)
  expect(out).toMatchObject({ result: expect.stringMatching(/nothing in it I didn't know/) })
})

test('deleting imported data while the model reads a part keeps nothing from that part', async () => {
  const model = scripted([])
  model.more(() => {
    void noteStore.forgetImported()
    return JSON.stringify({ notes: [{ kind: 'fact', subject: 'Home', text: 'Lives in Lisbon', basis: 'inferred' }] })
  })
  const id = await tasks.add({ title: 'x', goal: 'x', kind: 'import', state: { uri: instinctZip(), started: new Date(Date.now() - 1000).toISOString() } })
  const out = await importWorker(model, (await tasks.byId(id))!, new AbortController().signal)
  expect(out).toMatchObject({ result: expect.stringMatching(/I stopped bringing over/) })
  expect(await noteStore.all()).toEqual([])
})
