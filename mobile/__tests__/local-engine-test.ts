// The engine on the phone, end to end through the screens' own calls: a message goes in by POST /chat/send, the
// scripted model answers each call it is asked, and the chat comes back by GET /chat. Real SQLite (Node's).
import { DECENCY_FLOOR, TOUCHY_SUBJECTS } from '@shared/decency'
import { messages, notes, profile, questions, schedules, tasks } from '@/local/db/repo'
import { fit, fits, roomFor } from '@/local/engine/budget'
import { SPEAKS } from '@/local/engine/prompts'
import { kickChat } from '@/local/engine/turn'
import { taskKind } from '@/local/engine/skills'
import { setModel } from '@/local/model'
import { scripted, type Scripted } from '@/local/model/scripted'
import { ModelError } from '@/local/model/types'
import { handle } from '@/local/routes'
import { startWith } from '@/local/start'
import { addWorker, kickWork } from '@/local/work/runner'
import { nodeDb } from './helpers/nodedb'

jest.mock('@/lib/notify', () => ({ notifyAt: jest.fn(async () => 'n1'), cancelNotify: jest.fn(async () => undefined), cancelAllNotify: jest.fn(async () => undefined) }))
jest.mock('expo-localization', () => ({ getCalendars: () => [{ timeZone: 'Asia/Kolkata' }] }))

let model: Scripted
beforeEach(async () => {
  model = scripted([])
  setModel(model)
  await startWith(nodeDb())
  await profile.set({ name: 'Asha' })
})

async function say(text: string, id = `c-${Math.random()}`) {
  const r = await handle('POST', '/chat/send', { id, text })
  expect(r.status).toBe(200)
  await kickChat()
  return id
}
const chat = async () => ((await handle('GET', '/chat', undefined)).body as { items: Array<{ from: string; text: string; card?: { kind: string; task?: string; question?: string } }> }).items

describe('a message', () => {
  test('is routed, answered in the chat lane, and stored once even if sent twice', async () => {
    model.more('{"kind":"talk"}', 'Hey! What can I pick up for you today?')
    await say('hi there', 'c1')
    await handle('POST', '/chat/send', { id: 'c1', text: 'hi there' })
    await kickChat()
    expect((await chat()).map((m) => [m.from, m.text])).toEqual([['me', 'hi there'], ['impulse', 'Hey! What can I pick up for you today?']])
    expect(model.asked.every((a) => a.lane === 'chat')).toBe(true)
  })

  test('the chat answers "unchanged" until something changes', async () => {
    const first = await handle('GET', '/chat', undefined)
    expect((await handle('GET', '/chat', undefined, first.etag)).status).toBe(304)
    model.more('{"kind":"talk"}', 'Sure.')
    await say('ok')
    expect((await handle('GET', '/chat', undefined, first.etag)).status).toBe(200)
  })

  test('words a small model slips in that Impulse never writes are taken out', async () => {
    model.more('{"kind":"talk"}', 'Sure — **tomorrow** works; see you')
    await say('can we do tomorrow')
    expect((await chat()).at(-1)?.text).toBe('Sure, tomorrow works. see you')
  })

  test('a model that cannot be reached is said plainly, and the next message is still answered', async () => {
    model.more(new ModelError('unavailable', 'The model on your computer could not be reached.'))
    await say('hello')
    expect((await chat()).at(-1)?.text).toBe('The model on your computer could not be reached.')
    model.more('{"kind":"talk"}', 'Hi again.')
    await say('hello?')
    expect((await chat()).at(-1)?.text).toBe('Hi again.')
  })
})

describe('work becomes a task, so the chat never waits for it', () => {
  test('the chat answers at once with the task card, and the result arrives when the work is done', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    addWorker('research', async () => {
      await gate
      return { result: 'The pharmacy on 5th is open until 10 pm.' }
    })
    model.more('{"kind":"task","title":"Pharmacy hours","goal":"find when the pharmacy on 5th closes tonight"}')
    await say('when does the pharmacy on 5th close tonight?')
    const card = (await chat()).at(-1)
    expect(card?.card?.kind).toBe('task')
    expect((await tasks.byId(card!.card!.task!))?.status).toBe('running')
    release()
    await kickWork()
    expect((await chat()).at(-1)?.text).toBe('The pharmacy on 5th is open until 10 pm.')
    expect((await tasks.byId(card!.card!.task!))?.status).toBe('done')
  })
})

describe('what Impulse keeps', () => {
  test('a card number is never kept, and the person is told why', async () => {
    model.more('{"kind":"remember"}', '{"notes":[{"kind":"fact","text":"Card is 4111 1111 1111 1111"}],"reply":"Got it."}')
    await say('remember my card 4111 1111 1111 1111')
    expect(await notes.all()).toEqual([])
    expect((await chat()).at(-1)?.text).toMatch(/won't keep that/)
  })

  test('forgetting asks first, and only the tap forgets, once', async () => {
    await notes.keep({ kind: 'preference', subject: 'coffee', text: 'Likes oat milk in coffee' })
    model.more('{"kind":"forget"}')
    await say('forget what you know about my coffee')
    const q = (await chat()).at(-1)?.card?.question
    expect(q).toBeTruthy()
    expect(await notes.all()).toHaveLength(1)
    await handle('POST', `/questions/${q}`, { pick: 0 })
    await handle('POST', `/questions/${q}`, { pick: 0 })
    expect(await notes.all()).toEqual([])
    expect((await questions.byId(q!))?.usedAt).toBeTruthy()
    expect((await chat()).filter((m) => m.text.startsWith('Done')).length).toBe(1)
  })
})

describe('reminders', () => {
  test('the model copies the words, code reads the time, and the phone keeps the notification', async () => {
    model.more('{"kind":"remind"}', '{"what":"Call Mom","when":"tomorrow at 7pm","repeat":"none"}')
    await say('remind me to call mom tomorrow at 7pm')
    const [s] = await schedules.active()
    expect(s?.words).toBe('Call Mom')
    expect(new Date(s!.nextAt!).getHours()).toBe(19)
    expect(s?.notification).toBe('n1')
    expect((await chat()).at(-1)?.text).toBe("Sure, I'll remind you tomorrow at 7 pm.")
  })

  test('a time it cannot read is asked for, never made up', async () => {
    model.more('{"kind":"remind"}', '{"what":"Call Mom","when":"sometime","repeat":"none"}')
    await say('remind me to call mom sometime')
    expect(await schedules.active()).toEqual([])
    expect((await chat()).at(-1)?.text).toBe('When should I remind you?')
  })
})

describe('prompts', () => {
  test('every prompt that speaks to the person carries the decency floor', () => {
    for (const p of SPEAKS()) {
      expect(p).toContain(DECENCY_FLOOR)
      expect(p).toContain(TOUCHY_SUBJECTS)
    }
  })

  test('a prompt built from parts never outgrows the window, and the message itself is kept whole', () => {
    const message = 'Book a table for two at 8.'
    const prompt = fit([{ title: 'Known', text: 'x '.repeat(20000), max: 30000 }, { title: 'They just wrote', text: message, max: 2000, keep: true }], roomFor(8192, 350))
    expect(prompt).toContain(message)
    expect(fits('', prompt, 350, 8192)).toBe(true)
  })
})

test('messages are stored with the right sender, and a turn is never answered twice', async () => {
  model.more('{"kind":"talk"}', 'Hi.')
  const id = await say('hey')
  await kickChat()
  expect(model.asked).toHaveLength(2)
  expect((await messages.page()).items.find((m) => m.cid === id)?.readAt).toBeTruthy()
})

test('until it knows their name, Impulse listens for it before answering, so the answer knows it', async () => {
  await profile.set({ name: null })
  model.more('{"name":"Priya"}', 'Lovely to meet you, Priya!')
  await say("I'm Priya")
  expect((await profile.get())?.name).toBe('Priya')
  // A message that only gives the name is answered as conversation, not routed (where it read as "what do you know
  // about me" on the phone).
  expect(model.asked).toHaveLength(2)
  expect(model.asked[1]?.prompt).toContain('Their name is Priya.')
  expect((await messages.page()).items.at(-1)?.text).toBe('Lovely to meet you, Priya!')
})

test('a short message that gives the name and asks for something is still routed to what it asks', async () => {
  await profile.set({ name: null })
  // The browser has no screen in a test: the task it starts is done by a stand-in.
  addWorker('browse', async () => ({ result: 'Your cab is booked.' }))
  model.more('{"name":"Sam"}', '{"kind":"task","title":"Book a cab","goal":"Book a cab"}')
  await say("I'm Sam, book a cab")
  expect(model.asked[1]?.prompt).toContain('The message to sort')
  // The task it started is let finish here, so nothing of this test runs on after it.
  await kickWork()
})

test('what counts as only giving a name', () => {
  const { onlyIntroduces } = require('@/local/engine/turn') as typeof import('@/local/engine/turn')
  expect(onlyIntroduces('I am Vivek', 'Vivek')).toBe(true)
  expect(onlyIntroduces('Hi, my name is Priya!', 'Priya')).toBe(true)
  expect(onlyIntroduces('call me Sam please', 'Sam')).toBe(true)
  expect(onlyIntroduces("I'm Sam, book a cab", 'Sam')).toBe(false)
  expect(onlyIntroduces('Sam here, what time is it', 'Sam')).toBe(false)
})

test('a longer message that also gives the name is still routed to what it asks', async () => {
  await profile.set({ name: null })
  model.more('{"name":"Priya"}', '{"kind":"talk"}', 'Hi Priya! Here is a joke.')
  await say("I'm Priya, can you tell me a joke about cats please")
  expect(model.asked[1]?.prompt).toContain('The message to sort')
})

test('a reply never asks for the name it knows, nor repeats what Impulse just said', async () => {
  // What the small model did on the emulator: told "I am Vivek, what can you do?", it copied the welcome, question and all.
  await messages.add({ sender: 'impulse', text: "Hi, I'm Impulse. I can look things up, keep track of your plans, remind you, and take care of things on the web. What should I call you?" })
  await profile.set({ name: null })
  model.more('{"name":"Vivek"}', '{"kind":"talk"}', "Hey Vivek, I can look things up, keep track of your plans, remind you, and take care of things on the web. What should I call you?")
  await say('I am Vivek, what can you do?')
  const reply = (await messages.page()).items.at(-1)!.text
  expect(reply).not.toMatch(/call you/i)
  expect(reply).toMatch(/Vivek/)
})

describe('the morning brief', () => {
  test('is due once a day, from the brief hour until the evening', async () => {
    const { briefDue } = require('@/local/brief') as typeof import('@/local/brief')
    const at = (h: number) => new Date(2026, 11, 16, h)
    expect(briefDue(at(7), 8, undefined)).toBe(false)
    expect(briefDue(at(9), 8, undefined)).toBe(true)
    expect(briefDue(at(9), 8, '2026-12-16')).toBe(false)
    expect(briefDue(at(19), 8, undefined)).toBe(false)
  })

  test('is written from what is true today, in the work lane, once', async () => {
    const { maybeBrief } = require('@/local/brief') as typeof import('@/local/brief')
    const nine = new Date(2026, 11, 16, 9)
    await tasks.add({ title: 'Order groceries', goal: 'x', kind: 'browse', status: 'waiting_on_user' })
    model.more('Good morning Asha! Your grocery order is waiting for you to sign in to the store.')
    expect(await maybeBrief(model, nine)).toBe(true)
    expect(model.asked.at(-1)?.prompt).toContain('Order groceries, waiting for them')
    expect(model.asked.at(-1)?.lane).toBe('work')
    expect(await maybeBrief(model, nine)).toBe(false)
  })

  test('is written again at the next open when the model failed, and once when the app opens twice at once', async () => {
    const { maybeBrief } = require('@/local/brief') as typeof import('@/local/brief')
    const nine = new Date(2026, 11, 17, 9)
    model.more(new ModelError('stopped', 'Paused.'))
    await expect(maybeBrief(model, nine)).rejects.toThrow()
    model.more('Good morning Asha! Your day is clear.')
    const [a, b] = await Promise.all([maybeBrief(model, nine), maybeBrief(model, nine)])
    expect([a, b]).toEqual([true, true])
    const said = (await messages.page()).items.filter((m) => m.text.startsWith('Good morning'))
    expect(said).toHaveLength(1)
  })
})

test('what kind of work a task is, decided in code: asking about mail reads it, and only writing drafts', () => {
  // Seen on a phone: "Can you check my latest email?" became a drafted email about a message nobody sent.
  expect(taskKind('Can you check my latest email?')).toBe('accounts')
  expect(taskKind("What's my latest email?")).toBe('accounts')
  expect(taskKind('Any mail from Sam this week?')).toBe('accounts')
  expect(taskKind('Read my unread emails')).toBe('accounts')
  expect(taskKind('Email Sam that I will be late')).toBe('mail')
  expect(taskKind('Send a message to Asha about dinner')).toBe('mail')
  expect(taskKind('Reply to the landlord about the rent')).toBe('mail')
  expect(taskKind('Write to the school asking for the form')).toBe('mail')
  expect(taskKind('Order maggi masala from blinkit')).toBe('browse')
  expect(taskKind('Find the latest news')).toBe('research')
  expect(taskKind('Plan a weekend trip to Goa')).toBe('plan')
})
