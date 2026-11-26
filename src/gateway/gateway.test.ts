import { test } from 'node:test'
import assert from 'node:assert/strict'
import { interpret, type PendingQuestions, type SeenEvents } from './interpret.ts'
import { deliver, fit } from './deliver.ts'
import { FakeChannel } from './fake.ts'

function deps(open: Record<string, string> = {}) {
  const seenIds = new Set<string>()
  const seen: SeenEvents = { firstTime: async (id) => !seenIds.has(id) && !!seenIds.add(id) }
  const questions: PendingQuestions = { find: async (thread, msg) => (open[`${thread}|${msg}`] ? { id: open[`${thread}|${msg}`]! } : undefined) }
  return { seen, questions }
}
const ME = '+14155550100'
const THREAD = `imessage:${ME}`

test('a thumbs-up on an open question is a yes; a thumbs-down is a no (R2.3)', async () => {
  const ch = new FakeChannel()
  const d = deps({ [`${THREAD}|out-7`]: 'q1' })
  const up = await interpret(ch.reaction(ME, '👍', 'out-7'), d)
  assert.deepEqual({ type: up.type, ...(up.type === 'answer' ? { q: up.questionId, yes: up.yes } : {}) }, { type: 'answer', q: 'q1', yes: true })
  const down = await interpret(ch.reaction(ME, '👎', 'out-7'), d)
  assert.equal(down.type === 'answer' && down.yes, false)
})

test('a reaction on anything else is never consent', async () => {
  const ch = new FakeChannel()
  const d = deps({ [`${THREAD}|out-7`]: 'q1' })
  assert.deepEqual(await interpret(ch.reaction(ME, '👍', 'out-8'), d), { type: 'ignore', reason: 'reaction_without_question' })
  assert.deepEqual(await interpret(ch.reaction(ME, '😂', 'out-7'), d), { type: 'ignore', reason: 'reaction_without_question' })
  // The same message id in someone else's thread is not this question.
  assert.equal((await interpret(ch.reaction('+14155550199', '👍', 'out-7'), d)).type, 'ignore')
})

test('/new and /reset start over; ordinary text is a message (R2.8)', async () => {
  const ch = new FakeChannel('whatsapp')
  const d = deps()
  assert.equal((await interpret(ch.text(ME, '/new'), d)).type, 'reset')
  assert.equal((await interpret(ch.text(ME, '  /RESET '), d)).type, 'reset')
  assert.equal((await interpret(ch.text(ME, '/new plan for friday'), d)).type, 'message')
  assert.equal((await interpret(ch.text(ME, 'book a table'), d)).type, 'message')
  assert.deepEqual(await interpret(ch.text(ME, '   '), d), { type: 'ignore', reason: 'empty' })
})

test('a webhook delivered twice is acted on once', async () => {
  const ch = new FakeChannel()
  const d = deps()
  const event = ch.text(ME, 'order the usual')
  assert.equal((await interpret(event, d)).type, 'message')
  assert.deepEqual(await interpret(event, d), { type: 'ignore', reason: 'duplicate' })
})

test('someone joining a group holds personal-agent replies (R11.6)', async () => {
  const ch = new FakeChannel()
  const intent = await interpret(ch.joined('+14155550123', 'g1'), deps())
  assert.deepEqual({ type: intent.type, ...(intent.type === 'hold_group_replies' ? { g: intent.groupId, m: intent.member } : {}) }, { type: 'hold_group_replies', g: 'g1', m: '+14155550123' })
})

test('replies degrade to text on channels that cannot carry them (R2.2, R2.6)', async () => {
  const sms = new FakeChannel('sms')
  assert.deepEqual(fit({ kind: 'reaction', emoji: '👍', target: 'in-1' }, sms), { kind: 'text', text: '👍' })
  assert.deepEqual(
    fit({ kind: 'voice_note', audio: { url: 'https://x/a.m4a', mime: 'audio/mp4' }, transcript: 'Booked for 8.' }, sms),
    { kind: 'text', text: 'Booked for 8.' },
  )
  assert.deepEqual(fit({ kind: 'text', text: 'Done', replyTo: 'in-1', effect: 'confetti' }, sms), { kind: 'text', text: 'Done' })

  const im = new FakeChannel('imessage')
  const reaction = { kind: 'reaction', emoji: '👍', target: 'in-1' } as const
  assert.deepEqual(fit(reaction, im), reaction)
  await deliver(im, THREAD, { kind: 'text', text: 'Done', effect: 'confetti' })
  await deliver(sms, 'sms:x', reaction)
  assert.deepEqual(im.sent[0]!.message, { kind: 'text', text: 'Done', effect: 'confetti' })
  assert.deepEqual(sms.transcript('sms:x'), ['👍'])
})
