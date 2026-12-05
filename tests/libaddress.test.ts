// lib/address.ts: an account name in Settings wraps after its @, and a name with none is left as it is.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { atBreak } from '../web/src/lib/address.ts'

test('an email wraps after its @, keeping both halves', () => {
  assert.deepEqual(atBreak('vivek7405@gmail.com'), ['vivek7405@', 'gmail.com'])
  assert.deepEqual(atBreak('impulse+abc@mail.impulse.you'), ['impulse+abc@', 'mail.impulse.you'])
})

test('a name with no @ (a GitHub username) is shown as it is, with no @ added', () => {
  assert.equal(atBreak('vivek7405'), undefined)
  assert.equal(atBreak(''), undefined)
})
