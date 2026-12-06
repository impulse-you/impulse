// Decency and discretion, held in code (#304). What Impulse starts itself may be read on a locked screen, so a
// message it starts that names a private matter is handed back once to be said again, then dropped; a reply or a
// reminder the person set is never held. The prompts are checked in decency-prompts.test.ts.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { events, identities, messages, tasks, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { mainTools, type TurnState } from '../src/agent/tools.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { ON_ITS_OWN } from '../src/agent/policy.ts'
import { DROPPED, speaksFirst } from '../src/agent/discreet.ts'
import { notForLockScreen, privateMatter } from '../src/memory/sensitive.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const PHONE = '+919800000561'
/**
 * A time zone where it is about noon now, outside the quiet hours: what the tools send is judged by the clock, not
 * by the wake's time.
 */
const MIDDAY = (() => {
  const o = 12 - new Date().getUTCHours()
  return o === 0 ? 'Etc/GMT' : `Etc/GMT${o > 0 ? '-' : '+'}${Math.abs(o)}`
})()

before(() => {
  process.env.IMPULSE_TYPING_DELAY = '0'
  process.env.IMPULSE_LIMITS = '0'
  process.env.IMPULSE_LEARN = '0'
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
})
beforeEach(async () => {
  wa.sent.length = 0
  if (hasDb) await wipe()
})
afterEach(() => uninstall())
after(async () => {
  delete process.env.IMPULSE_LEARN
  setChannels(undefined)
  if (hasDb) await closeDb()
})

/** Someone on WhatsApp who just wrote, so WhatsApp's 24 hours are open. */
async function person(): Promise<User> {
  const u = await users.create(PHONE, { country: 'IN', timeZone: MIDDAY, status: 'active', agentEmail: 'decent1@mail.impulse.you' })
  await users.update(u.id, { name: 'Asha Rao' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  await users.touch(u.id, 'user')
  return (await users.byId(u.id))!
}
const texts = () => wa.sent.map((s) => (s.message as { text?: string }).text)

// ---- What counts as private -----------------------------------------------------------------------------------------

test('a private matter is told from an ordinary one by plain words', () => {
  for (const t of [
    'Therapy at 4 tomorrow, want a cab?',
    'Your appointment with Dr. Rao is at 4',
    'Your court hearing is on Monday',
    'Your lawyer wrote back about the divorce papers',
    'Your card payment is overdue',
    'The clinic moved your scan to 10',
    'Your blood test results are in',
    'Want me to cancel the dating app subscription?',
  ]) assert.ok(notForLockScreen(t), t)
  for (const t of [
    'Your 4 pm appointment is tomorrow. Want a cab?',
    'Your flight to Goa leaves at 6:40',
    'Dinner at 8 with Priya. Shall I book a table?',
    'Tennis at the club court on Saturday',
    'Your electricity bill of ₹2,400 is due on Friday',
    'The email from your bank needs a reply',
    'Turn right on Park dr. to reach the hotel',
  ]) assert.equal(notForLockScreen(t), undefined, t)
  assert.equal(privateMatter('Your court hearing is on Monday'), 'a private matter')
})

test('only what Impulse starts itself speaks first; a reply, their own reminder and a follow-up never do', () => {
  const ev = (...kinds: string[]) => kinds.map((kind) => ({ kind }))
  assert.equal(speaksFirst(ev('initiative'), 'checkin', false, false), true, 'a check-in or the evening note')
  assert.equal(speaksFirst(ev('timer'), 'brief', true, false), true, 'a brief is its own words')
  assert.equal(speaksFirst(ev('timer'), 'reminder', false, false), true, 'an offer it planned itself')
  assert.equal(speaksFirst(ev('connection'), 'reply', false, false), true, 'news after connecting an account')
  assert.equal(speaksFirst(ev('task_done'), 'task', false, true), true, 'work it began on its own')
  assert.equal(speaksFirst(ev('timer'), 'reminder', true, false), false, 'a reminder they set, in their words')
  assert.equal(speaksFirst(ev('message'), 'reply', false, false), false, 'a reply')
  assert.equal(speaksFirst(ev('message', 'connection'), 'reply', false, false), false, 'they wrote as well')
  assert.equal(speaksFirst(ev('initiative', 'message'), 'reply', false, false), false, 'a check-in that met their message')
  assert.equal(speaksFirst(ev('task_done'), 'task', false, false), false, 'work they asked for')
  assert.equal(speaksFirst(ev('nudge'), 'nudge', false, false), false, 'a follow-up on their own request')
})

// ---- The hold ---------------------------------------------------------------------------------------------------------

test('a message Impulse starts that names a private matter is held once, then dropped, and the log has no words', opts, async () => {
  const u = await person()
  const state: TurnState = { ended: false, sent: 0, origin: 'checkin', speaksFirst: true }
  const send = mainTools(u, state).find((t) => t.name === 'send_message')!
  const warned: string[] = []
  const warn = console.warn
  console.warn = (...a: unknown[]) => void warned.push(a.join(' '))
  try {
    const first = String(await send.run({ text: 'Therapy with Dr. Rao at 4 tomorrow. Want a cab?' }))
    assert.match(first, /^Not sent\. You started this message yourself, so it may be read on their locked screen by someone else, and it names a health detail\. Say it again without naming the matter/)
    assert.deepEqual(texts(), [], 'nothing reached them')
    // The agent says it again, still naming it: dropped, and so is anything after that names one.
    assert.equal(await send.run({ text: 'Your therapist session is at 4 tomorrow.' }), DROPPED)
    assert.equal(await send.run({ text: 'Your lawyer called.' }), DROPPED)
    assert.deepEqual(texts(), [])
    assert.equal(warned.length, 2)
    for (const w of warned) assert.doesNotMatch(w, /therap|lawyer|Rao|4 tomorrow/i, 'the log keeps the reason, never the words')
    // Said discreetly, it goes.
    assert.match(String(await send.run({ text: 'Your 4 pm appointment is tomorrow. Want me to book a cab?' })), /sent|Sent|deliver/i)
    assert.deepEqual(texts(), ['Your 4 pm appointment is tomorrow. Want me to book a cab?'])
    assert.equal(state.sent, 1)
  } finally {
    console.warn = warn
  }
})

test('a picture’s caption is held the same way when Impulse starts it', opts, async () => {
  const u = await person()
  const state: TurnState = { ended: false, sent: 0, origin: 'finding', speaksFirst: true }
  const send = mainTools(u, state).find((t) => t.name === 'send_image')!
  assert.match(String(await send.run({ url: 'https://example.com/a.png', caption: 'Your lab report from the clinic' })), /^Not sent\./)
  assert.deepEqual(texts(), [])
})

test('a reply to what they asked is never held, whatever it names', opts, async () => {
  const u = await person()
  const send = mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' }).find((t) => t.name === 'send_message')!
  await send.run({ text: 'Your therapy session with Dr. Rao is at 4 tomorrow.' })
  assert.deepEqual(texts(), ['Your therapy session with Dr. Rao is at 4 tomorrow.'])
})

test('in a real wake, a check-in is held then said discreetly, and their own reminder goes in their words', opts, async () => {
  const u = await person()
  await events.add(u.id, 'initiative', { reason: 'Therapy at 4 tomorrow', kind: 'night_before' })
  const m = new ScriptedModel([
    { calls: [{ name: 'send_message', input: { text: 'Therapy at 4 tomorrow. Want a cab?' } }] },
    { calls: [{ name: 'send_message', input: { text: 'Your 4 pm appointment is tomorrow. Want a cab?' } }] },
    { calls: [{ name: 'end_turn' }] },
  ]).install()
  await agentTurn(u.id)
  assert.match(JSON.stringify(m.requests[1]!.messages.at(-1)), /Not sent\. You started this message yourself/)
  assert.deepEqual(texts(), ['Your 4 pm appointment is tomorrow. Want a cab?'])
  uninstall()
  wa.sent.length = 0
  // A reminder they set themselves: their words are theirs.
  await events.add(u.id, 'timer', { kind: 'reminder', scheduleId: 's1', instructions: 'Remind me to take my insulin' })
  new ScriptedModel([{ calls: [{ name: 'send_message', input: { text: 'Time to take your insulin.' } }, { name: 'end_turn' }] }]).install()
  await agentTurn(u.id)
  assert.deepEqual(texts(), ['Time to take your insulin.'])
})

test('in a real wake, the result of work they asked for is never held, and work Impulse began itself is', opts, async () => {
  const u = await person()
  const theirs = await tasks.create(u.id, 'Book the dermatologist', 'wamid.q1', 'whatsapp', 'Book a dermatologist for Friday.')
  await events.add(u.id, 'task_done', { taskId: theirs.id, title: theirs.title, result: 'Booked for Friday at 4.' })
  new ScriptedModel([{ calls: [{ name: 'send_message', input: { text: 'Your dermatologist is booked for Friday at 4.' } }, { name: 'end_turn' }] }]).install()
  await agentTurn(u.id)
  assert.deepEqual(texts(), ['Your dermatologist is booked for Friday at 4.'])
  uninstall()
  wa.sent.length = 0
  const own = await tasks.create(u.id, 'Refill the prescription', null, null, `Reorder the prescription.\n\n${ON_ITS_OWN}`)
  await events.add(u.id, 'task_done', { taskId: own.id, title: own.title, result: 'Reordered.' })
  new ScriptedModel([
    { calls: [{ name: 'send_message', input: { text: 'I reordered your prescription.' } }] },
    { calls: [{ name: 'send_message', input: { text: 'I reordered your prescription medicine.' } }] },
    { calls: [{ name: 'end_turn' }] },
  ]).install()
  await agentTurn(u.id)
  assert.deepEqual(texts(), [], 'held, then dropped')
  assert.equal((await messages.recent(u.id, 10)).filter((x) => x.direction === 'out').length, 1, 'only the first wake’s reply is on record')
})
