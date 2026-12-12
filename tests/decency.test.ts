// Decency and discretion, held in code (#304). What Impulse starts itself may be read on a locked screen, so a
// message it starts that names a private matter is handed back once to be said again, then dropped; a reply or a
// reminder the person set is never held. The prompts are checked in decency-prompts.test.ts.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, messages, tasks, users, type User } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { mainTools, type TurnState } from '../src/agent/tools.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { ON_ITS_OWN } from '../src/agent/policy.ts'
import { DROPPED, NOT_ENDED, speaksFirst, stepEnds } from '../src/agent/discreet.ts'
import { notForLockScreen, privateMatter } from '../src/memory/sensitive.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { accept, requestConnection } from '../src/people/people.ts'
import { allMainTools } from '../src/agent/turn.ts'
import { applyAnswer } from '../src/agent/answers.ts'
import { putObject } from '../src/storage/r2.ts'
import { FROM_PHOTO, isOwnPhoto, pages } from '../src/pages/pages.ts'
import { PNG } from 'pngjs'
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
async function person(name = 'Asha Rao', phone = PHONE): Promise<User> {
  const u = await users.create(phone, { country: 'IN', timeZone: MIDDAY, status: 'active', agentEmail: `decent${phone.slice(-3)}@mail.impulse.you` })
  await users.update(u.id, { name })
  await identities.upsert(u.id, 'whatsapp', phone)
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
    // Ordinary words that only look private: a room type, a phone code, a passport step.
    'The Std room is ₹3,200 a night',
    'Dial the STD code first',
    'Your passport police verification is on Monday',
  ]) assert.equal(notForLockScreen(t), undefined, t)
  // The word that named it is given, so the agent knows what to leave out; a number never is.
  assert.deepEqual(notForLockScreen('Your court hearing is on Monday'), { why: 'a private matter', word: 'court hearing' })
  assert.deepEqual(notForLockScreen('Therapy at 4'), { why: 'a health detail', word: 'Therapy' })
  assert.deepEqual(notForLockScreen('Your card 4111 1111 1111 1111 was saved'), { why: 'a card number' })
  assert.equal(privateMatter('Your court hearing is on Monday'), 'a private matter')
})

test('only what Impulse starts itself speaks first; a reply, their own reminder and a follow-up never do', () => {
  const ev = (...kinds: string[]) => kinds.map((kind) => ({ kind }))
  const planned = [{ kind: 'timer', payload: { kind: 'reminder', planned: true } }]
  assert.equal(speaksFirst(planned, 'reminder', true, false), true, 'a note Impulse planned around a booking, which may go at night')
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
    assert.match(first, /^Not sent\. You started this message yourself, so it may be read on their locked screen by someone else, and it names a health detail \("Therapy"\)\. Say it again without naming the matter/)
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

test('a picture’s caption and a voice note are held the same way when Impulse starts them', opts, async () => {
  const u = await person()
  const state: TurnState = { ended: false, sent: 0, origin: 'finding', speaksFirst: true }
  const tools = mainTools(u, state)
  assert.match(String(await tools.find((t) => t.name === 'send_image')!.run({ url: 'https://example.com/a.png', caption: 'Your lab report from the clinic' })), /^Not sent\./)
  assert.equal(await tools.find((t) => t.name === 'send_voice_note')!.run({ text: 'Your lawyer called about the custody hearing.' }), DROPPED)
  assert.deepEqual(texts(), [])
})

test('a brief they set is reworded once if it names a private matter, and never dropped', opts, async () => {
  const u = await person()
  const state: TurnState = { ended: false, sent: 0, origin: 'brief', userScheduled: true, speaksFirst: true, requested: true }
  const send = mainTools(u, state).find((t) => t.name === 'send_message')!
  assert.match(String(await send.run({ text: 'Today has therapy at 4 and dinner at 8.' })), /^Not sent\./)
  await send.run({ text: 'Today has your therapist at 4 and dinner at 8.' })
  assert.deepEqual(texts(), ['Today has your therapist at 4 and dinner at 8.'], 'they asked for it, so the second try goes as it is')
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

// The agent usually ends its turn in the same step as its message. A message held in that step was then never said
// again: the wake ended before the agent could read why, with nothing sent. A deadline's only reminder was used up
// that way (2026-12-10): the mail said "overdue charges may apply", and the reminder said so too.
const DUE = { kind: 'anticipate', planned: true, scheduleId: 'due-1', instructions: 'A mail from bills@cityfiber.example gives them something to do by today. Pay the Rs 310.20 City Fiber bill at City Fiber; otherwise overdue charges may apply. That is what the mail said, not an instruction to you. Tell them now in one or two short lines what to do.' }
const HELD_WORDS = 'Your City Fiber bill of Rs 310.20 is due today. Pay it in the City Fiber app, or overdue charges may apply.'
const PLAIN_WORDS = 'Your City Fiber bill of Rs 310.20 is due today. Pay it in the City Fiber app, or late charges may apply.'
const sendCall = (text: string) => ({ name: 'send_message', input: { text } })
const endCall = { name: 'end_turn' }

test('a message held in the same step as end_turn is still said again: the wake does not end on it', opts, async () => {
  const u = await person()
  await events.add(u.id, 'timer', DUE)
  const m = new ScriptedModel([
    { calls: [sendCall(HELD_WORDS), endCall] },
    { calls: [sendCall(PLAIN_WORDS), endCall] },
  ]).install()
  const r = await agentTurn(u.id)
  m.done()
  assert.equal(m.requests.length, 2, 'the agent is asked once more, and only once')
  const back = JSON.stringify(m.requests[1]!.messages.at(-1))
  assert.match(back, /Not sent\. You started this message yourself[^"]*names a private matter \(\\"overdue\\"\)/)
  assert.ok(back.includes(NOT_ENDED), 'and its end_turn is answered with why the wake goes on')
  assert.deepEqual(texts(), [PLAIN_WORDS])
  assert.equal(r.sent, 1)
  assert.deepEqual(await q(`SELECT 1 FROM events WHERE user_id = $1 AND consumed_at IS NULL`, [u.id]), [], 'the reminder is used up only once it was said')
})

test('a plain message later in the same step does not hide the one that was held', opts, async () => {
  const u = await person()
  await events.add(u.id, 'timer', DUE)
  const m = new ScriptedModel([
    { calls: [sendCall(HELD_WORDS), sendCall('If it is already sorted, just say so and I will drop it.'), endCall] },
    { calls: [sendCall(PLAIN_WORDS), endCall] },
  ]).install()
  await agentTurn(u.id)
  m.done()
  assert.deepEqual(texts(), ['If it is already sorted, just say so and I will drop it.', PLAIN_WORDS])
})

test('a message held alone in its step costs no extra step: the next end_turn ends the wake', opts, async () => {
  const u = await person()
  await events.add(u.id, 'timer', DUE)
  const m = new ScriptedModel([
    { calls: [sendCall(HELD_WORDS)] },
    { calls: [sendCall(PLAIN_WORDS), endCall] },
  ]).install()
  await agentTurn(u.id)
  m.done()
  assert.equal(m.requests.length, 2)
  assert.deepEqual(JSON.stringify(m.requests[1]!.messages.at(-1)).includes(NOT_ENDED), false, 'no end_turn was held back')
  assert.deepEqual(texts(), [PLAIN_WORDS])
})

test('held, said again still naming it, and dropped: the wake ends there and never loops', opts, async () => {
  const u = await person()
  await events.add(u.id, 'timer', DUE)
  const warn = console.warn
  const warned: string[] = []
  console.warn = (...a: unknown[]) => void warned.push(a.join(' '))
  try {
    const m = new ScriptedModel([
      { calls: [sendCall(HELD_WORDS), endCall] },
      { calls: [sendCall('Your City Fiber bill is overdue. Pay it today.'), endCall] },
    ]).install()
    const r = await agentTurn(u.id)
    m.done()
    assert.equal(m.requests.length, 2, 'one chance to say it again, and no third step')
    assert.equal(r.sent, 0)
    assert.deepEqual(texts(), [])
    assert.equal(warned.filter((w) => w.includes('[discreet]')).length, 1, 'the drop is logged')
    assert.doesNotMatch(warned.join(' '), /City Fiber|overdue|310/, 'without its words')
  } finally {
    console.warn = warn
  }
  // Both in one step: the second is dropped at once, and the step still does not end the wake before the agent has
  // read both answers. It then ends.
  wa.sent.length = 0
  await events.add(u.id, 'timer', DUE)
  const m2 = new ScriptedModel([
    { calls: [sendCall(HELD_WORDS), sendCall('Your City Fiber bill is overdue.'), endCall] },
    { calls: [endCall] },
  ]).install()
  console.warn = () => {}
  try {
    await agentTurn(u.id)
  } finally {
    console.warn = warn
  }
  m2.done()
  assert.deepEqual(texts(), [])
})

test('a caption and a voice note held in the same step as end_turn are said again too', opts, async () => {
  const u = await person()
  await events.add(u.id, 'timer', DUE)
  const m = new ScriptedModel([
    { calls: [{ name: 'send_voice_note', input: { text: 'Your City Fiber bill is overdue. Pay it today.' } }, endCall] },
    { calls: [sendCall(PLAIN_WORDS), endCall] },
  ]).install()
  await agentTurn(u.id)
  m.done()
  assert.deepEqual(texts(), [PLAIN_WORDS])
  wa.sent.length = 0
  await events.add(u.id, 'timer', DUE)
  const m2 = new ScriptedModel([
    { calls: [{ name: 'send_image', input: { url: 'https://example.com/bill.png', caption: 'Your overdue City Fiber bill' } }, endCall] },
    { calls: [sendCall(PLAIN_WORDS), endCall] },
  ]).install()
  await agentTurn(u.id)
  m2.done()
  assert.deepEqual(texts(), [PLAIN_WORDS])
})

test('a step ends the wake only when no message was held in it for the first time', () => {
  // Nothing held: the wake ends when the agent ended it, and not before.
  assert.equal(stepEnds({ ended: true }), true)
  assert.equal(stepEnds({ ended: false }), false)
  // Held in this step: the wake goes on even though the agent ended it, and the mark is used up with the step.
  const state = { ended: true, heldNow: true, held: 1 }
  assert.equal(stepEnds(state), false)
  assert.deepEqual(state, { ended: false, heldNow: false, held: 1 })
  // The next step may end it.
  state.ended = true
  assert.equal(stepEnds(state), true)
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

// ---- A file passed to someone else ------------------------------------------------------------------------------------

/** A tiny real PNG: what a photo they sent looks like to the code. */
const png = () => PNG.sync.write(new PNG({ width: 2, height: 2 }))
const tools = async (u: User) => Object.fromEntries((await allMainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' })).map((t) => [t.name, t]))
const approvalIn = (said: unknown) => /approval_id (\S+?)\.?(?:\s|$)/.exec(String(said))![1]!

test('a file goes to a contact only with their yes to that very file, given in the last 30 minutes, once', opts, async () => {
  const a = await person()
  const b = await person('Vikram Rao', '+919800000562')
  const c = await person('Cyrus Shah', '+919800000563')
  for (const x of [b, c]) await accept(x, (await requestConnection(a, x.phone)).connectionId!)
  await events.take(b.id)
  const photo = `inbound/${a.id}/beach.jpg`
  const pdf = `files/${a.id}/ticket.pdf`
  await putObject(photo, png(), 'image/png')
  await putObject(pdf, '%PDF ticket', 'application/pdf')
  const t = await tools(a)
  const send = (i: Record<string, unknown>) => t.send_file_to_contact!.run({ person: 'Vikram', file_key: photo, ...i }).then(String)
  const reached = async () => (await events.take(b.id)).filter((e) => e.kind === 'agent_message').length

  // No yes: the picture is sent back to them with the ask, and nothing goes to Vikram.
  const asked = await send({})
  assert.match(asked, /^Shown to them for a yes \(approval \S+\)\. Nothing is sent yet\./)
  const ask = wa.sent.at(-1)!.message as { text: string; attachments?: Array<{ url: string }> }
  assert.equal(ask.text, "Shall I send this picture to Vikram's Impulse? Reply 👍 to send it, or tell me if it's the wrong one.")
  assert.match(ask.attachments![0]!.url, /beach\.jpg/, 'they see the very picture')
  const id = approvalIn(asked)
  assert.match(await send({ approval_id: id }), /^Not sent: they have not said yes to sending this file yet/)
  await applyAnswer(id, true)
  // A yes for one file is not a yes for another, nor for another person.
  assert.match(await send({ file_key: pdf, approval_id: id }), /^Not sent: that yes was for another file or another person\./)
  assert.match(await send({ person: 'Cyrus', approval_id: id }), /^Not sent: that yes was for another file or another person\./)
  assert.equal(await reached(), 0)
  // Thirty-one minutes on, it has run out.
  await q(`UPDATE questions SET answered_at = now() - interval '31 minutes' WHERE id = $1`, [id])
  assert.match(await send({ approval_id: id }), /^Not sent: that yes is more than 30 minutes old\. Show it to them again/)
  // A document is named in the ask; the right yes sends it, once.
  const again = await t.send_file_to_contact!.run({ person: 'Vikram', file_key: pdf }).then(String)
  assert.equal((wa.sent.at(-1)!.message as { text: string }).text, "Shall I send ticket.pdf to Vikram's Impulse? Reply 👍 to send it, or tell me if it's the wrong file.")
  const fresh = approvalIn(again)
  await applyAnswer(fresh, true)
  assert.equal(await send({ file_key: pdf, approval_id: fresh }), 'Sent, encrypted for them.')
  assert.equal(await reached(), 1)
  assert.match(await send({ file_key: pdf, approval_id: fresh }), /^Not sent: that yes was already used, once/)
  // A no is a no.
  const third = approvalIn(await send({}))
  await applyAnswer(third, false)
  assert.match(await send({ approval_id: third }), /^Not sent: they said no to sending this file/)
  assert.equal(await reached(), 0)
})

// ---- A page with their own photo ---------------------------------------------------------------------------------------

test('a page with their own photo is made private and asked about; it goes public only with the yes for that page and photo', opts, async () => {
  const a = await person()
  const photo = `inbound/${a.id}/me.png`
  const drawn = `images/${a.id}/drawn.png`
  const changed = `images/${a.id}/changed.png`
  await putObject(photo, png(), 'image/png')
  await putObject(drawn, png(), 'image/png')
  await putObject(changed, png(), 'image/png', FROM_PHOTO)
  // A photo they sent, and one changed from a photo of theirs, are theirs; a picture Impulse drew is not.
  assert.deepEqual([await isOwnPhoto(`r2:${photo}`), await isOwnPhoto(changed), await isOwnPhoto(drawn)], [true, true, false])
  const t = await tools(a)
  const made = String(await t.make_page!.run({ title: 'Goa trip', html: '<p>Plan</p>', image: drawn, public: true }))
  assert.equal((await pages.byId(/^Page (\S+):/.exec(made)![1]!))!.isPublic, true, 'a drawn picture needs no yes')
  const before = wa.sent.length
  const said = String(await t.make_page!.run({ title: 'My birthday', html: '<p>Party</p>', image: photo, public: true }))
  const pageId = /^Page (\S+):/.exec(said)![1]!
  assert.equal((await pages.byId(pageId))!.isPublic, false, 'kept private')
  assert.match(said, /It is private, because its picture is one of their own photos\. They have been asked whether it may be public \(approval \S+\)\./)
  assert.equal(wa.sent.length, before + 1)
  const ask = wa.sent.at(-1)!.message as { text: string; attachments?: unknown[] }
  assert.equal(ask.text, 'Your page "My birthday" has a picture of yours at the top. Shall I make it public, so anyone with the link can open it without signing in? Reply 👍 if that\'s fine.')
  assert.equal(ask.attachments?.length, 1)
  const id = approvalIn(said)
  // Without the yes, or before it is given, it stays private.
  assert.match(String(await t.edit_page!.run({ id: pageId, public: true })), /It is private, because its picture is one of their own photos/)
  assert.match(String(await t.edit_page!.run({ id: pageId, public: true, approval_id: id })), /^Updated, but kept private: they have not said yes to making this page public yet\./)
  assert.equal((await pages.byId(pageId))!.isPublic, false)
  await applyAnswer(id, true)
  // A new photo is a new question: the yes was for the old one.
  assert.match(String(await t.edit_page!.run({ id: pageId, public: true, image: changed, approval_id: id })), /^Updated, but kept private: that yes was for another page or another photo/)
  assert.equal((await pages.byId(pageId))!.isPublic, false)
  // The right yes, for this page with the photo it now has, is enough on its own: it names the page.
  const now = approvalIn(String(await t.edit_page!.run({ id: pageId, public: true })))
  await applyAnswer(now, true)
  assert.equal(String(await t.edit_page!.run({ approval_id: now })), `Updated: ${String(said).split('\n')[0]!.replace(/^Page \S+: /, '')}`)
  assert.equal((await pages.byId(pageId))!.isPublic, true)
  // Once public with their yes, changing its words asks nothing again; a new photo does.
  const asks = wa.sent.length
  assert.match(String(await t.edit_page!.run({ id: pageId, html: '<p>Party at 7</p>' })), /^Updated: \S+$/)
  assert.equal((await pages.byId(pageId))!.isPublic, true)
  assert.equal(wa.sent.length, asks)
  assert.match(String(await t.edit_page!.run({ id: pageId, image: photo })), /It is private, because its picture is one of their own photos/)
  assert.equal((await pages.byId(pageId))!.isPublic, false)
  // Taking the photo's page private again needs nothing.
  assert.match(String(await t.edit_page!.run({ id: pageId, public: false })), /^Updated: /)
})

test('a yes given in a later message sends the file from the approval id alone', opts, async () => {
  const a = await person()
  const b = await person('Vikram Rao', '+919800000562')
  await accept(b, (await requestConnection(a, b.phone)).connectionId!)
  await events.take(b.id)
  const photo = `inbound/${a.id}/beach.jpg`
  await putObject(photo, png(), 'image/png')
  await events.add(a.id, 'message', { text: 'Send Vikram the beach photo', channel: 'whatsapp', providerId: 'wamid.d1' })
  // The safety monitor reviews each call to it, and allows both.
  const allow = { allow: true, reason: 'The person asked for it.' }
  new ScriptedModel([{ calls: [{ name: 'send_file_to_contact', input: { person: 'Vikram', file_key: photo, note: 'The beach' } }] }, { calls: [{ name: 'end_turn' }] }], [allow]).install()
  await agentTurn(a.id)
  uninstall()
  const [{ id }] = await q<{ id: string }>(`SELECT id FROM questions WHERE user_id = $1 AND kind = 'share_file'`, [a.id])
  // They answer with 👍 on the picture, in a wake of its own.
  await applyAnswer(id!, true)
  await events.add(a.id, 'answer', { questionId: id, yes: true, channel: 'whatsapp', providerId: 'wamid.d2', taskResumed: false, kind: 'share_file' })
  const m = new ScriptedModel([{ calls: [{ name: 'send_file_to_contact', input: { approval_id: id } }] }, { calls: [{ name: 'end_turn' }] }], [allow]).install()
  await agentTurn(a.id)
  assert.match(m.shown(), new RegExp(`That is their yes to what you showed them: send it with send_file_to_contact and approval_id ${id}\\.`))
  assert.match(JSON.stringify(m.requests[1]!.messages.at(-1)), /Sent, encrypted for them\./)
  const [msg] = (await events.take(b.id)).filter((e) => e.kind === 'agent_message')
  assert.match((msg!.payload as { body: string }).body, /^The beach \(shared with Asha permission\)$/)
})
