// What Impulse notices in a person's mail is written from each mail's sender, subject and first lines. On one
// person's first two days (2026-12-10 and 11) that went wrong twice, and both were said to them unasked.
//
// A company's "Follow-up on your application" said no further down, and came from an address that takes no replies.
// It was noted as the company following up, and their first reply from Impulse told them a recruiter was waiting on
// them. The reading had raised nothing: the agent was told to tell them "the most useful part" of what was noticed,
// whatever the reading had made of it.
//
// An employer's sign-in code, which they had just asked for, came from the address of the hiring platform the
// employer uses. The reading called it likely phishing, because the rule said phishing is "a sender that is not the
// service it claims to be", and a check-in about something else then warned them off the code.
//
// What the real model makes of such mail is checked live (src/connect/observe.live.test.ts). Here: what each
// model is told, and what the agent is given after a connection.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { events, identities, memory, users } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { describeEvent } from '../src/agent/context.ts'
import { LIKELY_PHISHING, MAIL_WORTH_RAISING } from '../src/agent/policy.ts'
import { MAIN_SYSTEM } from '../src/agent/prompts.ts'
import { connectionNews, DISTIL_RULE } from '../src/connect/observe.ts'
import '../src/routes.ts'
import type { Inbound } from '../src/gateway/types.ts'
import { ScriptedModel, uninstall, type Call } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const pick = (k: string) => (k === 'whatsapp' ? wa : undefined)
const PHONE = '+12025550473'
let n = 0
const hello = (text = 'Hey Impulse!'): Inbound => ({ id: `mn${++n}`, channel: 'whatsapp', from: PHONE, threadId: PHONE, at: new Date(), kind: 'text', text } as Inbound)
const end: Call = { name: 'end_turn' }
const say = (t: string): Call => ({ name: 'send_message', input: { text: t } })

before(() => setChannels({ get: pick }))
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  wa.sent.length = 0
  process.env.IMPULSE_LIMITS = '0'
})
afterEach(() => uninstall())
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

test('phishing is judged by what a mail asks for, never by a sender on another company\'s address', () => {
  assert.match(LIKELY_PHISHING, /only when it asks them for something that could hurt them \(a password, a code, card or bank details, a payment, a file to open, details to enter at a link\) and its sender's address imitates the service it names or is plainly not a company's/)
  assert.match(LIKELY_PHISHING, /A sender on another company's address is no sign of it by itself: companies send through the platforms they use for hiring, billing, support and mail\./)
  assert.match(LIKELY_PHISHING, /A mail that only gives them a code, or only tells them something \(an application received or turned down, a receipt\), asks for nothing and is never phishing\.$/)
  assert.ok(DISTIL_RULE.includes(LIKELY_PHISHING))
  assert.doesNotMatch(DISTIL_RULE, /a sender that is not the service it claims to be/)
})

test('the reading writes what a mail says, asks for an answer it cannot see, and notes no sign-in code', () => {
  assert.match(DISTIL_RULE, /Write what a mail says, never only what its subject calls it: a subject that says follow-up, update or important tells nothing by itself, and when the line stops before what was decided or asked, write only that the mail came and what it is about\./)
  assert.match(DISTIL_RULE, /Write nothing for a mail that only gives a sign-in or verification code\./)
  assert.match(DISTIL_RULE, /threads a person is waiting on them to answer \(never a mail from an address that takes no replies, such as no-reply or donotreply\)/)
  // A mail that answers what they applied for is read in full when its first lines stop before the answer.
  assert.match(DISTIL_RULE, /read: the numbers of at most \d+ mails whose line leaves out what matters, of two kinds\. One asks them to do something, or warns that something of theirs will be suspended, cancelled, closed, charged or lost, and neither the line nor the known list says what has to be done, by when, and what happens otherwise\. The other answers something they applied or asked for \(a job, a place, a loan, a claim, a visa, a refund\), and its line stops before the answer: always list that one, after any of the first kind\./)
  // What is worth raising is still the one rule, word for word.
  assert.ok(DISTIL_RULE.includes(MAIL_WORTH_RAISING))
})

test('the agent reads a mail before it says the mail needs them, and never warns of a scam unasked', () => {
  const at = MAIN_SYSTEM.indexOf('The observations from their connected accounts were written from')
  assert.ok(at > MAIN_SYSTEM.indexOf('Being proactive'), 'in Being proactive')
  const rule = MAIN_SYSTEM.slice(at, MAIN_SYSTEM.indexOf('\n', at))
  assert.match(rule, /were written from each mail's sender, subject and first lines, so a note can leave out or mistake what the mail goes on to say\./)
  assert.match(rule, /Before you tell them unasked, from a note alone, that a mail needs their reply or an action from them, read that mail \(gmail_search, then gmail_read\) and go by what it says, not by the note\. If it cannot be found or read, leave it unsaid\./)
  // A reminder for a deadline, what cannot wait and what a connection calls most useful are never held back by it.
  assert.match(rule, /This is about your notes only: what a wake itself gives you to say \(a reminder for a deadline, something that cannot wait, what a new connection calls most useful now\) is said as given, without reading first\./)
  assert.match(rule, /A mail from an address that takes no replies is never waiting on an answer, and a decision already made \(an application turned down, a request closed\) needs nothing from them\./)
  assert.match(rule, /Never warn them unasked that a mail is a scam or phishing, and never raise a sign-in code or a security notice unasked\./)
  assert.match(rule, /When they ask whether a mail is real, read it first, then say what you see and how sure you are\./)
  // One wording of what phishing is, for the reading that writes the note and for the agent asked about a mail.
  assert.ok(rule.endsWith(LIKELY_PHISHING))
})

test('a check-in raises what it was woken for, and nothing else from the notes on their mail', () => {
  const told = describeEvent({ id: 'e', kind: 'initiative', payload: { reason: 'Their contest starts tomorrow at 17:30.' }, createdAt: new Date() } as never, 'Asia/Kolkata')
  assert.match(told, /Nobody has written, and you have a reason to speak first: Their contest starts tomorrow at 17:30\. Do it or raise it now, in one short message with a concrete next step or offer\. Raise only that: add nothing else from your notes on their mail\. Stay silent only if/)
})

test('what a new connection showed says whether anything in it is worth raising', () => {
  const noticed = [{ text: 'Acme wrote about your application on 10 Dec 2026.' }, { text: 'Your dividend is being paid by bank transfer.' }]
  assert.equal(connectionNews({ highlight: 'Your power bill of Rs 2,340 is due on the 15th. I can pay it.', observations: noticed }), 'Most useful now: Your power bill of Rs 2,340 is due on the 15th. I can pay it. Noticed: Acme wrote about your application on 10 Dec 2026. | Your dividend is being paid by bank transfer.')
  // The reading found nothing that meets the bar: the agent is told so, in words, and not left to pick one.
  assert.equal(connectionNews({ highlight: '', observations: noticed }), 'Nothing in it needs raising now. Noticed: Acme wrote about your application on 10 Dec 2026. | Your dividend is being paid by bank transfer.')
  assert.equal(connectionNews({ highlight: '', observations: [] }), '')
  // A read that found a deadline has no highlight (distil empties it, as the deadline's reminder says it): the agent
  // is told that, and never that nothing needs raising, in the very wake that reminder may be in.
  assert.equal(connectionNews({ highlight: '', observations: noticed, deadlines: [{ what: 'Pay the power bill at City Power.', by: '2026-12-15', mail: 1 }] }), 'What it shows is due has a reminder of its own, which says it: raise nothing else from it now. Noticed: Acme wrote about your application on 10 Dec 2026. | Your dividend is being paid by bank transfer.')
  assert.equal(connectionNews({ highlight: 'Pay it today.', observations: [], deadlines: [{ what: 'x', by: '2026-12-15', mail: 1 }] }), 'Most useful now: Pay it today.')
  assert.equal(connectionNews({ highlight: 'Book a cab for the 12th.', observations: [] }), 'Most useful now: Book a cab for the 12th.')
  // Only the first six are told, as before.
  assert.equal(connectionNews({ highlight: '', observations: Array.from({ length: 8 }, (_, i) => ({ text: `n${i}` })) }), 'Nothing in it needs raising now. Noticed: n0 | n1 | n2 | n3 | n4 | n5')
})

test('a first reply that carries held news with nothing worth raising is told to say only that it is connected', opts, async () => {
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'mn1@mail.impulse.you' })
  await users.update(u.id, { name: 'Sam Rao' })
  await identities.upsert(u.id, 'email', 'sam@example.com')
  await q(`INSERT INTO connectors (id, user_id, provider, account, sealed) VALUES (gen_random_uuid()::text, $1, 'google', 'sam@example.com', $2)`, [u.id, Buffer.from([0])])
  await memory.add(u.id, 'observation', 'Acme wrote about your application on 10 Dec 2026.', 'google')
  await events.add(u.id, 'connection', { provider: 'google', summary: connectionNews({ highlight: '', observations: [{ text: 'Acme wrote about your application on 10 Dec 2026.' }] }) })
  await handleInbound(hello(), { channel: pick })
  const m = new ScriptedModel([{ calls: [say("Hi Sam, I'm Impulse. Your Google is connected."), end] }]).install()
  await agentTurn(u.id)
  m.done()
  const shown = m.shown()
  assert.match(shown, /The person connected google\. Nothing in it needs raising now\. Noticed: Acme wrote about your application on 10 Dec 2026\./)
  assert.match(shown, /\(Held since then: they have not heard this yet\. This reply is their first chance to hear it: alongside your greeting or your answer, tell them briefly and naturally what it says is most useful now\. When it names nothing to raise, say of it only that the account is connected\. Anything else you were woken for here is still said\.\)/)
  // It used to be told to pick "the most useful part" itself, which is how a rejection became a recruiter waiting.
  assert.doesNotMatch(shown, /the most useful part of it/)
  // The notes are shown with what they are worth.
  assert.match(shown, /## Recent observations from their connected accounts \(written from each mail's first lines: read a mail before you say what it needs\)\n- Acme wrote about your application on 10 Dec 2026\./)
  assert.deepEqual(wa.transcript(PHONE), ["Hi Sam, I'm Impulse. Your Google is connected."])
})
