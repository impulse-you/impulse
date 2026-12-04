import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findWhens } from '../web/src/lib/when.ts'

// Sent at 8:06 PM on Thu 3 Dec 2026, local time.
const sent = new Date(2026, 11, 3, 20, 6)
const words = (t: string) => findWhens(t, sent).map((w) => w.text)

test('marks the dates and times WhatsApp marks, only the phrase itself', () => {
  assert.deepEqual(words("your call is today at 11:00 on Google Meet. A reminder at 10:50?"), ['today at 11:00', '10:50'])
  assert.deepEqual(words('Heads-up for tonight: both at 7 PM, and the webinar starts at 7:30.'), ['tonight', '7 PM', '7:30'])
  assert.deepEqual(words('Apple Music renews on Sun 6 Dec, and JioHotstar renews on 9 Dec.'), ['Sun 6 Dec', '9 Dec'])
})

test('leaves out what is not a date to keep', () => {
  assert.deepEqual(words('Twilio balance is at 88% (43.85 of 50 USD spent of a 50 cushion), balance 6.15 USD.'), [])
  assert.deepEqual(words("I'm here now. Call me in 5 minutes. Room 204, 2 people, 3 nights."), [])
  assert.deepEqual(words("Want me to find the models in stock with today's prices?"), [])
  assert.deepEqual(words('Your flight 6E512 is delayed by 45 minutes. New departure 9:25. Nothing else changes.'), ['9:25'])
})

test('a time with no day takes the day and the evening of the time before it', () => {
  const [dinner, cab] = findWhens("Tomorrow at 8 PM you've got the demo dinner. I'll book a cab for about 7:30.", sent)
  assert.equal(dinner.text, 'Tomorrow at 8 PM')
  assert.deepEqual([dinner.start.getDate(), dinner.start.getHours()], [4, 20])
  assert.equal(cab.text, '7:30')
  assert.deepEqual([cab.start.getDate(), cab.start.getHours(), cab.start.getMinutes()], [4, 19, 30])
})

test('a day with no time is a whole day', () => {
  const [w] = findWhens('It renews on 9 Dec.', sent)
  assert.equal(w.allDay, true)
  assert.deepEqual([w.start.getMonth(), w.start.getDate()], [11, 9])
})

test('a bare number or range of numbers is not a time, as WhatsApp leaves "5 to 6" alone', () => {
  const found = findWhens("I've put it in your calendar for 5 to 6, so you've still got time before the 8 PM dinner.", sent)
  assert.deepEqual(found.map((w) => w.text), ['8 PM'])
})

test('a range takes the day and the evening of a time before it, its end too', () => {
  const [, drinks] = findWhens('Tomorrow at 6 PM dinner, then drinks 9:30-11:00.', sent)
  assert.deepEqual([drinks.start.getDate(), drinks.start.getHours(), drinks.start.getMinutes()], [4, 21, 30])
  assert.deepEqual([drinks.end?.getDate(), drinks.end?.getHours()], [4, 23])
})

test('a 24-hour time does not set the evening, and one with a leading zero is never moved (review of PR #243)', () => {
  const sent = new Date(2026, 11, 3, 20, 6)
  const at = (t: string, phrase: string) => findWhens(t, sent).find((w) => w.text === phrase)!.start
  assert.equal(at('Call at 14:00 then lunch at 09:30.', '09:30').getHours(), 9)
  assert.equal(at('Dinner at 8 PM, then breakfast at 07:30.', '07:30').getHours(), 7)
  assert.equal(at('Tomorrow at 8 PM dinner, a cab for about 7:30', '7:30').getHours(), 19)
})

test('a day and month just gone keep their year; a bare weekday still looks ahead (review of PR #243)', () => {
  const sent = new Date(2026, 11, 3, 20, 6)
  const at = (t: string, phrase: string) => findWhens(t, sent).find((w) => w.text === phrase)!.start
  assert.equal(at('Your order was delivered on Mon 30 Nov.', 'Mon 30 Nov').getFullYear(), 2026)
  assert.equal(at('Back on 5 Jan', '5 Jan').getFullYear(), 2027)
  assert.ok(at('See you Friday at 5 PM', 'Friday at 5 PM') > sent)
})
