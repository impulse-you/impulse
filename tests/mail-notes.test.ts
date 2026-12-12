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
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIKELY_PHISHING, MAIL_WORTH_RAISING } from '../src/agent/policy.ts'
import { DISTIL_RULE } from '../src/connect/observe.ts'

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
