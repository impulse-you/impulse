// The phone's database, run against a real SQLite engine (Node's): its migrations, and the rules its queries keep.
import { migrate, STEPS } from '@/local/db/migrations'
import { applyRetention } from '@/local/db/retention'
import { messages, notes, people, profile, questions, schedules, settings, tasks, topics, turns } from '@/local/db/repo'
import { db, setDb } from '@/local/db/sql'
import { nodeDb } from './helpers/nodedb'

/** A short hash of a step's text (FNV-1a), so the test needs nothing of Node's. */
const hash = (s: string) => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(16).padStart(8, '0')
}

/** Each shipped step's hash. A shipped step is never edited: a change goes in a new step, with its hash added here. */
const SHIPPED = ['3535a102']

beforeEach(async () => {
  setDb(nodeDb())
  await migrate(db())
})

describe('migrations', () => {
  test('a shipped step is never edited', () => {
    expect(STEPS.map(hash)).toEqual(SHIPPED)
  })

  test('each step runs once: a database at the latest runs none', async () => {
    expect(await migrate(db())).toBe(0)
    expect((await db().get<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(STEPS.length)
  })
})

describe('the conversation', () => {
  test('a message sent twice with the same id is stored once', async () => {
    const a = await messages.add({ cid: 'c1', sender: 'me', text: 'hi' })
    const b = await messages.add({ cid: 'c1', sender: 'me', text: 'hi' })
    expect(a).toBe(b)
    expect((await messages.page()).items).toHaveLength(1)
  })

  test('a page is oldest first, says when there is more, and the version moves with each change', async () => {
    const v0 = await messages.version()
    for (let i = 0; i < 5; i++) await messages.add({ sender: i % 2 ? 'impulse' : 'me', text: `m${i}`, at: `2026-12-15T10:0${i}:00.000Z` })
    const p = await messages.page({ limit: 3 })
    expect(p.items.map((x) => x.text)).toEqual(['m2', 'm3', 'm4'])
    expect(p.more).toBe(true)
    expect((await messages.page({ before: p.items[0]!.at, limit: 3 })).items.map((x) => x.text)).toEqual(['m0', 'm1'])
    expect(await messages.version()).not.toBe(v0)
  })

  test('a thread holds the message it started on and its replies, and shows in the list once it has two', async () => {
    const root = await messages.add({ sender: 'impulse', text: 'Your flight is at 9' })
    const t = await topics.on(root)
    expect(await topics.on(root)).toBe(t)
    await messages.add({ sender: 'me', text: 'Which terminal?', topicId: t })
    const page = await messages.page({ topic: t })
    expect(page.items.map((x) => x.text)).toEqual(['Your flight is at 9', 'Which terminal?'])
    expect(page.items[1]!.topic).toEqual({ id: t, count: 2 })
    expect((await topics.list()).map((x) => x.name)).toEqual(['2 messages'])
  })

  test('search finds words as typed, with no pattern characters let through', async () => {
    await messages.add({ sender: 'me', text: 'Book 50% off deal' })
    await messages.add({ sender: 'me', text: 'nothing here' })
    expect((await messages.search('50%')).map((x) => x.text)).toEqual(['Book 50% off deal'])
    expect(await messages.search('_')).toEqual([])
  })

  test('a reaction replaces the same side’s earlier one, and an empty one takes it off', async () => {
    const id = await messages.add({ sender: 'impulse', text: 'Done' })
    await messages.react(id, '👍', 'me')
    await messages.react(id, '❤️', 'me')
    expect((await messages.byId(id))?.reactions).toEqual([{ emoji: '❤️', from: 'me' }])
    await messages.react(id, '', 'me')
    expect((await messages.byId(id))?.reactions).toBeUndefined()
  })

  test('a message not yet answered, or whose answer was cut off, is taken up again', async () => {
    const a = await messages.add({ sender: 'me', text: 'one' })
    const b = await messages.add({ sender: 'me', text: 'two' })
    await turns.begin(a)
    await turns.end(a)
    await turns.begin(b)
    expect((await messages.unanswered()).map((x) => x.id)).toEqual([b])
    expect(await turns.busy()).toBe(true)
  })
})

describe('what Impulse knows', () => {
  test('an ID, a card or a code is never kept, and says why', async () => {
    expect(await notes.keep({ kind: 'fact', text: 'My card is 4111 1111 1111 1111' })).toEqual({ refused: expect.any(String) })
    expect(await notes.all()).toEqual([])
  })

  test('the same words again freshen one note, and saying an inference makes it said', async () => {
    const a = await notes.keep({ kind: 'preference', text: 'Likes oat milk.', basis: 'inferred' })
    const b = await notes.keep({ kind: 'preference', text: 'likes oat milk', basis: 'said' })
    expect(b).toEqual(a)
    const [n] = await notes.all()
    expect(n?.basis).toBe('said')
  })

  test('search picks on topic by the server’s rule, and imported notes go together', async () => {
    await notes.keep({ kind: 'preference', subject: 'coffee', text: 'Flat white with oat milk' })
    await notes.keep({ kind: 'fact', text: 'Has a meeting with Leap on Friday', source: 'google' })
    expect((await notes.search('coffee order')).map((x) => x.text)).toEqual(['Flat white with oat milk'])
    expect(await notes.forgetImported()).toBe(1)
    expect((await notes.all()).map((x) => x.text)).toEqual(['Flat white with oat milk'])
  })
})

describe('a question’s yes', () => {
  test('is answered once and used once, so what it allows can never run twice', async () => {
    const id = await questions.add({ kind: 'send', text: 'Send this?', options: [{ label: 'Send' }], action: { to: 'a@b.c' } })
    expect(await questions.use(id)).toBe(false)
    expect(await questions.answer(id, 0)).toBe(true)
    expect(await questions.answer(id, null)).toBe(false)
    expect(await questions.use(id)).toBe(true)
    expect(await questions.use(id)).toBe(false)
    expect((await questions.byId(id))?.chose).toBe(0)
  })
})

describe('tasks', () => {
  test('a task keeps its steps and updates, and shows as the screens expect', async () => {
    const id = await tasks.add({ title: 'Order groceries', goal: 'milk and eggs', kind: 'browse' })
    await tasks.step(id, 'Opened the store')
    await tasks.set(id, { status: 'waiting_on_user', waitingFor: 'Sign in to the store' })
    const t = (await tasks.byId(id))!
    expect(tasks.row(t)).toMatchObject({ title: 'Order groceries', status: 'waiting_on_user', line: 'Sign in to the store' })
    expect(tasks.view(t)).toMatchObject({ steps: [{ text: 'Opened the store', done: true }], waitingFor: 'Sign in to the store' })
  })
})

describe('retention', () => {
  test('finished work goes after its days; what is open stays', async () => {
    const now = Date.parse('2026-12-15T00:00:00Z')
    const old = '2026-08-01T00:00:00.000Z'
    const done = await tasks.add({ title: 'old', goal: 'x', kind: 'other', status: 'done' })
    const open = await tasks.add({ title: 'open', goal: 'x', kind: 'other', status: 'running' })
    await db().run('update tasks set updated_at = ?', [old])
    const s = await schedules.add({ what: 'x', words: 'x', setBy: 'person', nextAt: old })
    await db().run('update schedules set done_at = ? where id = ?', [old, s])
    await applyRetention(now)
    expect((await tasks.list()).map((t) => t.id)).toEqual([open])
    expect(await tasks.byId(done)).toBeUndefined()
    expect(await schedules.byId(s)).toBeUndefined()
  })
})

test('the profile is made once, with the phone’s time zone, and settings and people are kept', async () => {
  await profile.ensure('Asia/Kolkata')
  await profile.ensure('Europe/London')
  await profile.set({ name: 'Asha' })
  expect(await profile.get()).toMatchObject({ name: 'Asha', timeZone: 'Asia/Kolkata', trustedOn: true })
  await settings.set('k', 'v')
  expect(await settings.get('k')).toBe('v')
  const p = await people.put({ name: 'Ravi', boxKey: 'K1', status: 'trusted', access: 'free or busy' })
  expect(await people.put({ name: 'Ravi K', boxKey: 'K1', status: 'trusted', access: 'x' })).toBe(p)
  expect((await people.list()).map((x) => x.name)).toEqual(['Ravi K'])
})
