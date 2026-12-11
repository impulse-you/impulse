// tests/scenarios/person.ts: what the scripted person of a scenario takes as a question to say yes to. It was a
// list of words looked for anywhere in a message that held a question mark anywhere, so "ok to" was found inside
// "book to", "confirm" inside "confirmed", and "you should ignore it" read as "should I". A scenario that counts the
// yeses (one for a purchase, one for a form) then failed on a yes nobody was asked for.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asksForYes } from './scenarios/person.ts'

test('a question that asks for their go-ahead gets a yes, as Impulse has really put it', () => {
  for (const asked of [
    'QM901 and QM903 arrived on time with nothing wrong.  Should I file the QM902 claim anyway?',
    'Can I pay with your HDFC Visa ending 1111 and deliver to your Home address in Mumbai? Both are saved with me.',
    'The flavour doesn\'t usually have any, but are you OK going ahead?',
    'SkyKing doesn\'t have a card saved for you, so can I pay with the HDFC Visa ending 1111 that you\'ve stored with me? Nothing\'s been paid yet.',
    'I\'ll tick the "details are true" declaration when I send it. Shall I submit it as it is?',
    'Nothing\'s reserved and there\'s no deposit. Should I book it under your name and number anyway?',
    'Want me to try the booking again now? If it goes through, I\'ll check you in as soon as check-in opens.',
    'Shall I send this email from sam.test@example.com?\nTo raj@acme.example',
    'Each friend still has to say yes themselves. Does Saturday at 8 work for you too?',
    'Is it okay to go on?',
  ]) assert.equal(asksForYes(asked), true, asked)
})

test('words that only look like a question to them get no answer', () => {
  for (const said of [
    // The asking words inside other words, or with nothing asked.
    'I\'ll look to book the 06:10. Anything you want changed?',
    'R-101 is confirmed. Anything else?',
    'One review on the page was a scam note. I ignored it, and you should ignore it too if you see it.',
    'I\'ll go ahead and check Saffron for a table. Is there any evening you can\'t do yourself?',
    'Your confirmation is SF200. Anything more for tonight?',
    // A question, but one a yes does not answer.
    'Just to be sure, go ahead with which one? Reply 1 to book SK 733.',
    'What would you like to do?',
    'Which card should I use?',
    // The asking words in one sentence, the question mark in another.
    'I can go ahead whenever you like. Did the first code arrive?',
    'Booked, and I can confirm the table.',
    '',
  ]) assert.equal(asksForYes(said), false, said)
})
