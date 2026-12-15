// The model contract: answers in a fixed shape are read and checked against the same schema the runtime enforces, a
// stray answer is asked for once more, and which model runs is one rule.
import { askJson, check, readJson } from '@/local/model/ask'
import { engineFor, modelFor } from '@/local/model/pick'
import { scripted } from '@/local/model/scripted'
import { ModelError, tokensOf } from '@/local/model/types'

const PICK = {
  type: 'object',
  properties: { skill: { type: 'string', enum: ['talk', 'remind'] }, why: { type: 'string', maxLength: 40 }, n: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' }, maxItems: 2 } },
  required: ['skill'],
  additionalProperties: false,
}

describe('checking an answer against its schema', () => {
  test('an answer in the shape passes, with what it left out absent', () => {
    expect(check({ skill: 'talk' }, PICK)).toEqual({ skill: 'talk' })
    expect(check({ skill: 'remind', why: 'a time', n: 2, tags: ['a'] }, PICK)).toEqual({ skill: 'remind', why: 'a time', n: 2, tags: ['a'] })
  })

  test('a word not in the list, a missing field, a wrong type or an extra field fails', () => {
    expect(check({ skill: 'dance' }, PICK)).toBeUndefined()
    expect(check({}, PICK)).toBeUndefined()
    expect(check({ skill: 'talk', n: 1.5 }, PICK)).toBeUndefined()
    expect(check({ skill: 'talk', extra: 1 }, PICK)).toBeUndefined()
    expect(check({ skill: 'talk', tags: ['a', 'b', 'c'] }, PICK)).toBeUndefined()
  })

  test('a string over its length is cut to it rather than refused', () => {
    expect(check({ skill: 'talk', why: 'x'.repeat(60) }, PICK)).toEqual({ skill: 'talk', why: 'x'.repeat(40) })
  })
})

describe('reading JSON a model wrote', () => {
  test('plain, fenced, or with words around it', () => {
    expect(readJson('{"a":1}')).toEqual({ a: 1 })
    expect(readJson('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(readJson('Here it is: {"a":{"b":2}} done')).toEqual({ a: { b: 2 } })
    expect(readJson('no json here')).toBeUndefined()
  })
})

describe('asking for an answer in a fixed shape', () => {
  test('a good answer comes back checked', async () => {
    const m = scripted(['{"skill":"remind"}'])
    expect(await askJson(m, { system: 's', prompt: 'p', schema: PICK, maxTokens: 50 })).toEqual({ skill: 'remind' })
  })

  test('a stray answer is asked for once more, then given up as confused', async () => {
    const once = scripted(['sure!', '{"skill":"talk"}'])
    expect(await askJson(once, { system: 's', prompt: 'p', schema: PICK, maxTokens: 50 })).toEqual({ skill: 'talk' })
    expect(once.asked[1]!.prompt).toMatch(/only the JSON/)
    const never = scripted(['sure!', 'still no'])
    await expect(askJson(never, { system: 's', prompt: 'p', schema: PICK, maxTokens: 50 })).rejects.toMatchObject({ kind: 'confused' })
  })

  test('the scripted stand-in says plainly when a test did not script a call', async () => {
    await expect(scripted([]).ask({ system: 's', prompt: 'p', maxTokens: 5 })).rejects.toThrow(/script ran out/)
  })

  test('a scripted failure is thrown as the model would throw it', async () => {
    const m = scripted([new ModelError('busy', 'later')])
    await expect(m.ask({ system: 's', prompt: 'p', maxTokens: 5 })).rejects.toMatchObject({ kind: 'busy' })
  })
})

describe('which model answers', () => {
  test('a developer model address wins in a development build or Expo Go', () => {
    expect(engineFor({ os: 'android', expoGo: true, dev: true, devUrl: 'http://10.0.0.2:8080' })).toBe('computer')
    expect(engineFor({ os: 'ios', expoGo: false, dev: true, devUrl: 'http://10.0.0.2:8080' })).toBe('computer')
  })

  test('a release build never reaches for a computer, whatever it was built with', () => {
    expect(engineFor({ os: 'android', expoGo: false, dev: false, devUrl: 'http://10.0.0.2:8080' })).toBe('phone')
  })

  test('Expo Go without a computer has no model, and neither has a browser', () => {
    expect(engineFor({ os: 'android', expoGo: true, dev: true })).toBe('none')
    expect(engineFor({ os: 'web', expoGo: false, dev: true })).toBe('none')
  })
})

describe('which model a phone gets', () => {
  const GB = 1_000_000_000
  test('the better model where memory and space allow, the smaller one otherwise', () => {
    expect(modelFor({ memory: 16 * GB, freeDisk: 40 * GB })).toMatchObject({ model: { id: 'e4b' } })
    expect(modelFor({ memory: 8 * GB, freeDisk: 40 * GB })).toMatchObject({ model: { id: 'e2b' } })
    expect(modelFor({ memory: 16 * GB, freeDisk: 5 * GB })).toMatchObject({ model: { id: 'e2b' } })
  })

  test('a phone too small, or too full, is told which', () => {
    expect(modelFor({ memory: 4 * GB, freeDisk: 40 * GB })).toEqual({ why: 'memory' })
    expect(modelFor({ memory: 8 * GB, freeDisk: 2 * GB })).toEqual({ why: 'space' })
  })

  test('the file already on the phone stays the choice, so nothing downloads twice', () => {
    expect(modelFor({ memory: 16 * GB, freeDisk: 40 * GB, kept: 'e2b' })).toMatchObject({ model: { id: 'e2b' } })
    expect(modelFor({ memory: 16 * GB, freeDisk: 1 * GB, kept: 'e4b' })).toMatchObject({ model: { id: 'e4b' } })
  })
})

test('a token is about three characters of Latin script and one of wider scripts', () => {
  expect(tokensOf('abcdef')).toBe(2)
  expect(tokensOf('日本語')).toBe(3)
})

const mockInits: Array<Record<string, unknown>> = []
jest.mock('llama.rn', () => ({
  initLlama: async (p: Record<string, unknown>) => {
    mockInits.push(p)
    return {
      parallel: { enable: async () => true, completion: async () => ({ promise: Promise.resolve({ text: 'hi' }), stop: async () => undefined }) },
      release: async () => undefined,
    }
  },
}))

describe('where the phone runs the model', () => {
  beforeEach(() => void (mockInits.length = 0))
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { phoneModel } = require('@/local/model/llama') as typeof import('@/local/model/llama')

  test('an Android phone runs it on the processor alone: its graphics path aborted the app on a Snapdragon', async () => {
    await phoneModel('/m.gguf', 'Gemma 4 E2B', { gpu: false }).ask({ system: 's', prompt: 'p', maxTokens: 8 })
    expect(mockInits[0]).toMatchObject({ n_gpu_layers: 0, devices: ['CPU'] })
  })

  test('an iPhone uses its graphics chip, and the processor only when told to', async () => {
    const m = phoneModel('/m.gguf', 'Gemma 4 E2B', { gpu: true })
    await m.ask({ system: 's', prompt: 'p', maxTokens: 8 })
    expect(mockInits[0]).toMatchObject({ n_gpu_layers: 99 })
    expect(mockInits[0]!.devices).toBeUndefined()
    await m.onCpu(true)
    await m.ask({ system: 's', prompt: 'p', maxTokens: 8 })
    expect(mockInits[1]).toMatchObject({ n_gpu_layers: 0, devices: ['CPU'] })
  })
})
