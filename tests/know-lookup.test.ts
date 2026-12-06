// Nothing is read from a person's accounts up front (#304, as Instinct). What Impulse does not remember it looks up
// in their mail and calendar when it is needed, before asking them, and the prompt says nothing that only a read of
// their past year made true.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAIN_SYSTEM } from '../src/agent/prompts.ts'

test('what is not remembered is looked up in their mail and calendar before they are asked, and not recited', () => {
  assert.match(MAIN_SYSTEM, /\n- When what you remember and Past orders do not have it and they have connected Google, search their mail and calendar before you ask \(past orders and bookings from that seller, past trips to that city, who someone is\), and ask only for what you could not find\. Use what you find quietly, without reading it back to them\.\n/)
  // Their usual, when nothing on record matches, is looked up before they are asked which one they mean.
  assert.match(MAIN_SYSTEM, /When they ask for their usual and nothing you know matches, look it up in their mail first, and ask which one they mean only if that finds nothing\./)
  assert.doesNotMatch(MAIN_SYSTEM, /nothing you know matches, ask which one they mean\./)
})

test('the prompt claims nothing that only the year-long read made true', () => {
  assert.doesNotMatch(MAIN_SYSTEM, /past year|a year of|first read|summary of what was read|read from their accounts/i)
  assert.match(MAIN_SYSTEM, /A note marked \(unconfirmed\) was noticed in their mail but may not be about them at all/)
})
