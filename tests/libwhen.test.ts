// lib/when.ts, past the cases tests/when.test.ts covers: abbreviations with full stops, ranges, noon and midnight,
// 24-hour times, sentences ended by ! and ?, and the results kept between draws. Each expectation is what when.ts's
// own comments promise; where the code does otherwise, the test is a todo naming the line.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findWhens, type When } from '../web/src/lib/when.ts'

// Sent at 8:06 PM on Thu 3 Dec 2026, local time, as in tests/when.test.ts.
const sent = new Date(2026, 11, 3, 20, 6)
/** Each phrase found, with its start (and end) as month/day hour:minute, local. */
const read = (text: string) => findWhens(text, sent).map(show)
const at = (d: Date) => `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
const show = (w: When) => [w.text, at(w.start), ...(w.end ? [at(w.end)] : []), ...(w.allDay ? ['all day'] : [])].join(' ')

test('an abbreviation’s full stop is not a sentence’s end: "8 a.m. on Friday", "Dec. 10 at 5"', () => {
  assert.deepEqual(read('Breakfast at 8 a.m. on Friday.'), ['8 a.m. on Friday 12/4 08:00'])
  assert.deepEqual(read('Renews on Dec. 10 at 5 PM.'), ['Dec. 10 at 5 PM 12/10 17:00'])
  // With a day, a bare hour is a time (a time needs a colon, AM or PM, or a day).
  const [renew] = findWhens('Renews on Dec. 10 at 5', sent)
  assert.equal(renew!.text, 'Dec. 10 at 5')
  assert.deepEqual([renew!.start.getMonth(), renew!.start.getDate(), renew!.allDay], [11, 10, false])
})

test('"8 a.m. Friday" is one phrase: Friday at 8 in the morning', { todo: 'when.ts:315 ends a sentence at "a.m. F" (a full stop before a capital), giving "8 a.m" (tomorrow) and "Friday" (all day)' }, () => {
  assert.deepEqual(read('Breakfast at 8 a.m. Friday.'), ['8 a.m. Friday 12/4 08:00'])
})

test('"8 a.m." is underlined with its own last full stop', { todo: 'when.ts:285 TRAIL takes the last "." off "8 a.m.", so "8 a.m" is marked and the stop is left out' }, () => {
  assert.deepEqual(read('Breakfast at 8 a.m., then the gym.').map((x) => x.split(' 12/')[0]), ['8 a.m.'])
})

test('ranges keep their end, on the same day as their start', () => {
  assert.deepEqual(read('The workshop is 2-4 PM tomorrow.'), ['2-4 PM tomorrow 12/4 14:00 12/4 16:00'])
  assert.deepEqual(read('Free from 10am to 12pm on Friday.'), ['10am to 12pm on Friday 12/4 10:00 12/4 12:00'])
  assert.deepEqual(read('Away Dec 10 - Dec 12.'), ['Dec 10 - Dec 12 12/10 12:00 12/12 12:00 all day'])
  assert.deepEqual(read('Away from 10 to 12 December.'), ['10 to 12 December 12/10 12:00 12/12 12:00 all day'])
})

test('noon and midnight are times; midnight is the one coming', () => {
  assert.deepEqual(read('Lunch at noon tomorrow.'), ['noon tomorrow 12/4 12:00'])
  assert.deepEqual(read('The sale ends at midnight.'), ['midnight 12/4 00:00'])
  assert.deepEqual(read('Lunch at 12 PM, then the call at 1:30.'), ['12 PM 12/4 12:00', '1:30 12/4 13:30'], '12 PM sets the afternoon')
})

test('after noon, a bare 1:30 is in the afternoon, as after 12 PM', { todo: 'when.ts:343 sets the half of the day only from a written AM or PM, so "noon, then 1:30" reads 1:30 in the morning, before the lunch' }, () => {
  assert.deepEqual(read('Lunch at noon, then the call at 1:30.'), ['noon 12/4 12:00', '1:30 12/4 13:30'])
})

test('a 24-hour time is never moved into the evening', () => {
  assert.deepEqual(read('Call at 14:00 tomorrow.'), ['14:00 tomorrow 12/4 14:00'])
  assert.deepEqual(read('Standup at 09:15 on Friday.'), ['09:15 on Friday 12/4 09:15'])
  assert.deepEqual(read('Dinner at 8 PM, the last train at 00:30.'), ['8 PM 12/4 20:00', '00:30 12/4 00:30'])
  // A 12-hour time after an evening one is moved; the same with its own day is not.
  assert.deepEqual(read('Tonight at 8 PM, the film at 10:30.'), ['Tonight at 8 PM 12/3 20:00', '10:30 12/3 22:30'])
})

test('"0:30" after an evening time is half past midnight, never half past noon', { todo: 'when.ts:344 treats only a "0" followed by another digit as 24-hour, so "0:30" after "8 PM" is moved 12 hours to 12:30' }, () => {
  assert.deepEqual(read('Dinner at 8 PM, the last train at 0:30.'), ['8 PM 12/4 20:00', '0:30 12/4 00:30'])
})

test('"Sunday 10:30" after "7 PM" keeps its own morning', { todo: 'chrono reads "7 PM, Sunday" as one phrase, so "10:30" is left without its day and is moved into Sunday evening (when.ts:347)' }, () => {
  assert.deepEqual(read('Dinner at 7 PM, Sunday 10:30 brunch.'), ['7 PM 12/4 19:00', 'Sunday 10:30 12/6 10:30'])
})

test('a sentence ends at ! and ? too, and a time after one with its own day keeps its morning', () => {
  assert.deepEqual(read('Meet at 5pm! Friday at 9:00 the dentist.'), ['5pm 12/4 17:00', 'Friday at 9:00 12/4 09:00'])
  assert.deepEqual(read('Is it at 8 PM? Friday at 9:00 then.'), ['8 PM 12/4 20:00', 'Friday at 9:00 12/4 09:00'])
  // No capital after the stop: the same sentence, so the evening carries on.
  assert.deepEqual(read('Dinner at 8 PM. 9:30 works too.'), ['8 PM 12/4 20:00', '9:30 12/4 21:30'])
})

test('what was read is kept by text and send time, and the oldest let go past 4000', () => {
  const once = findWhens('Lunch at noon tomorrow.', sent)
  assert.equal(findWhens('Lunch at noon tomorrow.', sent), once, 'read once, however often the message is drawn')
  const later = findWhens('Lunch at noon tomorrow.', new Date(2026, 11, 4, 9))
  assert.notEqual(later, once)
  assert.equal(later[0]!.start.getDate(), 5, 'tomorrow from a later send time')
  for (let i = 0; i < 4000; i++) findWhens(`nothing ${i}`, sent)
  assert.notEqual(findWhens('Lunch at noon tomorrow.', sent), once, 'let go and read again')
  assert.deepEqual(findWhens('Lunch at noon tomorrow.', sent).map(show), once.map(show))
})
