// Calculations: worked out by a Python program the model writes, run in Impulse's browser, and answered from what it
// printed. A program that fails is shown its error once; one that hangs is stopped by loading the page again.
import { asksToCalculate, calculate } from '@/local/files/calculate'
import { scripted } from '@/local/model/scripted'

const mockRuns: Array<{ out: string; error?: string } | 'hang'> = []
const mockOpened: string[] = []
jest.mock('@/local/browser/driver', () => ({
  claim: jest.fn(() => true),
  release: jest.fn(),
  open: jest.fn(async (u: string) => void mockOpened.push(u)),
  run: jest.fn(async (script: string) => {
    if (script === '!!window.__impulsePy') return mockOpened.length > 0
    if (script.includes('loadPyodide')) return true
    const next = mockRuns.shift()
    if (next === 'hang') throw new Error('The page did not answer.')
    return next
  }),
}))

beforeEach(() => {
  mockRuns.length = 0
  mockOpened.length = 0
})

test('the answer comes from what the program printed', async () => {
  mockRuns.push({ out: 'Tip 421.20\nTotal 2761.20\nEach of 7 pays 394.46\n' })
  const model = scripted(['{"code":"print(1)"}', 'Each of you pays 394.46, with a tip of 421.20 on 2,340.'])
  expect(await calculate(model, 'split 2340 among 7 people with an 18% tip')).toBe('Each of you pays 394.46, with a tip of 421.20 on 2,340.')
  expect(model.asked[1]!.prompt).toContain('Each of 7 pays 394.46')
  expect(mockOpened).toHaveLength(1)
})

test('a program that fails is shown its error once and written again', async () => {
  mockRuns.push({ out: '', error: "NameError: name 'totl' is not defined" }, { out: '42\n' })
  const model = scripted(['{"code":"print(totl)"}', '{"code":"print(42)"}', 'It comes to 42.'])
  expect(await calculate(model, 'what is 6 times 7')).toBe('It comes to 42.')
  expect(model.asked[1]!.prompt).toContain("NameError: name 'totl' is not defined")
})

test('a program that runs too long is stopped by loading the page again, and the person is told plainly', async () => {
  mockRuns.push('hang', 'hang')
  const model = scripted(['{"code":"while True: pass"}', '{"code":"while True: pass"}'])
  expect(await calculate(model, 'what is 2 plus 2')).toMatch(/couldn't work that out reliably/)
  expect(mockOpened.length).toBeGreaterThanOrEqual(2)
})

test('what counts as asking for a calculation', () => {
  expect(asksToCalculate('split 2340 among 7 people with an 18% tip')).toBe(true)
  expect(asksToCalculate('what is 15 * 37?')).toBe(true)
  expect(asksToCalculate('how many days between 3 March and 19 August 2027')).toBe(true)
  expect(asksToCalculate('monthly payment on a 300000 loan at 6.5 percent over 30 years')).toBe(true)
  expect(asksToCalculate('how much is a flight to Paris in May')).toBe(false)
  expect(asksToCalculate('remind me at 7 to call mom')).toBe(false)
  expect(asksToCalculate('convert 100 USD to EUR')).toBe(false)
  expect(asksToCalculate('order 2 litres of milk and 6 eggs')).toBe(false)
})

test('no ordinary request counts as a calculation: dates, times, numbers, quantities and budgets stay with their skill', () => {
  const { REQUESTS } = jest.requireActual<typeof import('@/local/probe/requests')>('@/local/probe/requests')
  for (const [text] of REQUESTS) expect([text, asksToCalculate(text)]).toEqual([text, false])
  for (const text of [
    'remind me on 12/20 at 5pm to call the bank',
    'am I free on 2026-12-20?',
    'remember my number is 202-555-0142',
    'order 2 x 1 L milk',
    'plan a trip for 2, budget 1500 per person',
    'book a table for 4 at 7:30 pm on 12/24',
    'remind me every 2 weeks at 9 to pay rent of 1200',
  ]) expect([text, asksToCalculate(text)]).toEqual([text, false])
})

test('a message that is a sum is a calculation', () => {
  expect(asksToCalculate('12.5 * 8 + 3')).toBe(true)
  expect(asksToCalculate("what's 1234 / 7?")).toBe(true)
})
