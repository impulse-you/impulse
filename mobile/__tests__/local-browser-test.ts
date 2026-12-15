// The browser task's rules, with a stand-in browser (the pages are fixtures; the real scripts are checked in real
// engines by scripts/browser-checks.mjs) and the scripted model. What code holds whatever the model says: nothing is
// paid without the person's tap, once, fresh, for no more than they said yes to; secret fields and human checks go to
// the person; a loop is stopped.
import { tasks, questions } from '@/local/db/repo'
import { browse } from '@/local/browser/loop'
import { passages } from '@/local/browser/search'
import { seePage } from '@/local/browser/see'
import type { Page } from '@/local/browser/scripts'
import { setModel } from '@/local/model'
import { scripted, type Scripted } from '@/local/model/scripted'
import { handle } from '@/local/routes'
import { startWith } from '@/local/start'
import { nodeDb } from './helpers/nodedb'

jest.mock('@/lib/notify', () => ({ notifyAt: jest.fn(async () => undefined), cancelNotify: jest.fn(), cancelAllNotify: jest.fn() }))
jest.mock('expo-localization', () => ({ getCalendars: () => [{ timeZone: 'UTC' }], getLocales: () => [{ currencyCode: 'USD' }] }))
// The yes starts the work loop itself; here the test runs the task, so the loop it would start is held back.
jest.mock('@/local/work/runner', () => ({ ...jest.requireActual('@/local/work/runner'), kickWork: async () => undefined }))
jest.mock('@/local/work/background', () => ({ wait: async () => undefined, startBackground: async () => undefined, stopBackground: async () => undefined, progressBackground: async () => undefined }))

/** The stand-in browser: a queue of pages to read, and every action taken. */
const mockPages: Page[] = []
const mockActions: unknown[] = []
const mockAt = { url: 'https://shop.example/' }
jest.mock('@/local/browser/driver', () => ({
  claim: () => true,
  release: () => undefined,
  takenOver: () => false,
  currentUrl: () => mockAt.url,
  open: async (url: string) => void (mockAt.url = url),
  settle: async () => undefined,
  run: async (script: string) => {
    if (script.includes('data-impulse') && script.includes('querySelectorAll(sel)')) return mockPages.length > 1 ? mockPages.shift() : mockPages[0]
    if (script.includes('location.href })')) return { url: mockAt.url }
    if (script.includes('slice(0, 60000)')) return { url: mockAt.url, title: 'Thank you', text: 'Thank you! Order #A123 is placed. Total $8.48. Arrives tomorrow 8 to 10 am.' }
    const m = script.match(/\}\)\((\{.*\})\)$/s)
    if (m) mockActions.push(JSON.parse(m[1]!))
    return { done: true }
  },
}))

const page = (o: Partial<Page>): Page => ({ url: 'https://shop.example/', title: 'Shop', items: [], texts: [], captcha: false, frames: [], ...o })
const CHECKOUT = page({ url: 'https://shop.example/checkout', title: 'Checkout', items: [{ id: 1, kind: 'button', label: 'Place order' }], texts: ['Subtotal $7.48', 'Order total $8.48'] })

let model: Scripted
let id: string
beforeEach(async () => {
  mockPages.length = 0
  mockActions.length = 0
  mockAt.url = 'https://shop.example/'
  model = scripted([])
  setModel(model)
  await startWith(nodeDb())
  id = await tasks.add({ title: 'Order milk', goal: 'order milk from https://shop.example/', kind: 'browse' })
})
const run = async () => browse((await tasks.byId(id))!, new AbortController().signal)

describe('paying', () => {
  test('a pay button is never pressed on the model’s word: the person is asked with the total read off the page', async () => {
    mockPages.push(CHECKOUT)
    model.more('{"thought":"Place the order","action":"click","id":1}')
    const r = await run()
    expect(r).toEqual({ waiting: 'Waiting for your yes to pay $8.48 at shop.example.' })
    expect(mockActions).toEqual([])
    const [q] = await questions.open()
    expect(q?.text).toBe('Pay $8.48 at shop.example for Order milk?')
  })

  test('the tap lets code press it once, and the page after says what happened', async () => {
    mockPages.push(CHECKOUT)
    model.more('{"thought":"Place the order","action":"click","id":1}')
    await run()
    const [q] = await questions.open()
    await handle('POST', `/questions/${q!.id}`, { pick: 0 })
    model.more('{"placed":true,"detail":"Order A123 is placed, $8.48, arriving tomorrow 8 to 10 am."}')
    expect(await run()).toEqual({ result: 'Order A123 is placed, $8.48, arriving tomorrow 8 to 10 am.' })
    expect(mockActions).toEqual([{ do: 'click', id: 1 }])
    // Taken up again (the app was stopped after pressing): it is never pressed a second time.
    model.more('{"placed":true,"detail":"Order A123 is placed."}')
    await run()
    expect(mockActions).toEqual([{ do: 'click', id: 1 }])
  })

  test('a total that went up since the yes is not paid', async () => {
    mockPages.push(CHECKOUT)
    model.more('{"thought":"Place the order","action":"click","id":1}')
    await run()
    const [q] = await questions.open()
    await handle('POST', `/questions/${q!.id}`, { pick: 0 })
    mockPages.length = 0
    mockPages.push({ ...CHECKOUT, texts: ['Order total $12.48'] })
    expect(await run()).toEqual({ waiting: 'The total went up from $8.48 to $12.48, so I did not pay. Tell me if I should ask again.' })
    expect(mockActions).toEqual([])
  })

  test('a yes older than 30 minutes is not used', async () => {
    mockPages.push(CHECKOUT)
    model.more('{"thought":"Place the order","action":"click","id":1}')
    await run()
    const [q] = await questions.open()
    await handle('POST', `/questions/${q!.id}`, { pick: 0 })
    const t = (await tasks.byId(id))!
    const st = t.state as { pay: { approvedAt: string } }
    st.pay.approvedAt = new Date(Date.now() - 31 * 60_000).toISOString()
    await tasks.set(id, { state: st as unknown as Record<string, unknown> })
    expect((await run() as { waiting: string }).waiting).toMatch(/more than 30 minutes old/)
    expect(mockActions).toEqual([])
  })

  test('a total it cannot read is not paid', async () => {
    mockPages.push({ ...CHECKOUT, texts: ['Review your order'] })
    model.more('{"thought":"Place the order","action":"click","id":1}')
    expect((await run() as { waiting: string }).waiting).toMatch(/cannot read the order total/)
    expect(await questions.open()).toEqual([])
  })
})

describe('what goes to the person', () => {
  test('a card or password field is never filled: the page is handed over', async () => {
    mockPages.push(page({ items: [{ id: 3, kind: 'field', label: 'Password', secret: true }] }))
    model.more('{"thought":"Type the password","action":"type","id":3,"text":"hunter2"}')
    expect((await run() as { waiting: string }).waiting).toMatch(/needs your password/)
    expect(mockActions).toEqual([])
  })

  test('a human check is handed over before the model is asked', async () => {
    mockPages.push(page({ captcha: true }))
    expect((await run() as { waiting: string }).waiting).toMatch(/check I am a person/)
    expect(model.asked).toHaveLength(0)
  })

  test('the same action on the same page a third time is a loop, and stops', async () => {
    mockPages.push(page({ items: [{ id: 2, kind: 'button', label: 'Load more' }] }))
    for (let i = 0; i < 3; i++) model.more('{"thought":"More","action":"click","id":2}')
    expect((await run() as { waiting: string }).waiting).toMatch(/same thing/)
    expect(mockActions).toHaveLength(2)
  })

  test('a click that names nothing on the page is said back plainly, and a third stops the task', async () => {
    // Seen on a phone: the model answered "click" with no number seven times, and the task went on for minutes.
    mockPages.push(page({ items: [{ id: 2, kind: 'link', label: 'Maggi Masala' }] }))
    for (let i = 0; i < 3; i++) model.more('{"thought":"Open the product","action":"click"}')
    expect((await run() as { waiting: string }).waiting).toMatch(/stuck on this page/)
    expect(mockActions).toEqual([])
    expect(model.asked[1]?.prompt).toMatch(/without the number of what to click/)
  })

  test('done says what was found, in the model’s words', async () => {
    mockPages.push(page({ texts: ['Whole milk 1 L $2.49'] }))
    model.more('{"thought":"Found it","action":"done","answer":"Whole milk is $2.49 a litre."}')
    expect(await run()).toEqual({ result: 'Whole milk is $2.49 a litre.' })
  })
})

test('what a step is shown fits its room, with the controls on the goal first', () => {
  const p = page({ items: Array.from({ length: 300 }, (_, i) => ({ id: i + 1, kind: 'link' as const, label: i === 250 ? 'Whole milk 1 litre' : `Category ${i}` })), texts: ['x'.repeat(50000)] })
  const seen = seePage(p, 'buy whole milk', 3000)
  expect(seen.length).toBeLessThanOrEqual(3100)
  expect(seen).toContain('[251] link "Whole milk 1 litre"')
})

test('passages keep the paragraphs on the question, in the page’s order, and leave the rest', () => {
  const text = ['The museum opens at 9 am on weekdays.', 'Our café serves coffee and cake all day long for visitors.', 'On Sunday the museum opens at 10 am and closes at 6 pm.', 'Gift shop items can be ordered online with free shipping.'].join('\n')
  expect(passages(text, 'museum opening hours Sunday', 200)).toBe('The museum opens at 9 am on weekdays.\nOn Sunday the museum opens at 10 am and closes at 6 pm.')
  expect(passages(text, 'museum opening hours Sunday', 60)).toBe('On Sunday the museum opens at 10 am and closes at 6 pm.')
})
