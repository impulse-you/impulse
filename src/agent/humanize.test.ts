import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bubbles, plain, typingPause } from './humanize.ts'

test('chat text loses markdown and em dashes', () => {
  assert.equal(plain('## Options\n**Casa Azul** — ₹14,000 a night\n- pool\n- 6 beds'), 'Options\nCasa Azul, ₹14,000 a night\n• pool\n• 6 beds')
})

test('a long reply becomes a few short bubbles; a list stays with its lead-in', () => {
  const b = bubbles('Booked! Table for 2 at 8.\n\nHere are the options:\n\n1. Saffron\n2. Toit\n\nWant me to add it to your calendar?\n\nAlso, it might rain.')
  assert.deepEqual(b, ['Booked! Table for 2 at 8.', 'Here are the options:\n\n1. Saffron\n2. Toit', 'Want me to add it to your calendar?\n\nAlso, it might rain.'])
  assert.deepEqual(bubbles('Just one line.'), ['Just one line.'])
})

test('typing pauses grow with length, capped, and switch off for tests', () => {
  const before = process.env.IMPULSE_TYPING_DELAY
  process.env.IMPULSE_TYPING_DELAY = '1'
  assert.ok(typingPause('ok') < typingPause('a much longer message about the booking details'))
  assert.equal(typingPause('x'.repeat(5000)), 2500)
  assert.equal(typingPause('x'.repeat(5000), 3000), 0, 'time already spent thinking counts as typing')
  assert.equal(typingPause('x'.repeat(5000), 1000), 1500)
  process.env.IMPULSE_TYPING_DELAY = '0'
  assert.equal(typingPause('hello'), 0)
  if (before === undefined) delete process.env.IMPULSE_TYPING_DELAY
  else process.env.IMPULSE_TYPING_DELAY = before
})

test('semicolons become sentence breaks, but links are left alone', () => {
  assert.equal(plain('It stays logged in; if it expires I\'ll ask.'), 'It stays logged in. If it expires I\'ll ask.')
  assert.equal(plain('Open https://x.example/a;b=1 now'), 'Open https://x.example/a;b=1 now')
})

test('a reference link at the end goes out as its own message on chat channels', async () => {
  const { splitReference } = await import('./outbox.ts')
  assert.deepEqual(splitReference('Yes, Swiggy Money.\n\nhttps://blog.swiggy.com/x', 'whatsapp'), ['Yes, Swiggy Money.', 'https://blog.swiggy.com/x'])
  assert.deepEqual(splitReference('See https://a.example/x for details.', 'whatsapp'), ['See https://a.example/x for details.'])
  assert.deepEqual(splitReference('Confirm here:\nhttps://app.impulse.you/s/abc', 'whatsapp'), ['Confirm here:\nhttps://app.impulse.you/s/abc'], 'a link the sentence leads into stays with it')
  assert.deepEqual(splitReference('Answer.\n\nhttps://a.example', 'email'), ['Answer.\n\nhttps://a.example'])
})
