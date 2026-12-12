// The words of the switch that lets trusted people reach someone's Impulse (shared/trusted.ts). Turning it on is
// the person's yes to a message from a trusted person's assistant and to a call from that person (issue #359), so
// it names both, on the web and in the app alike.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CALL_ALL, CALL_LIST, CALL_THEIR, REACH, callName, callTheir, callable, theirImpulse } from '../shared/trusted.ts'

test('the switch that lets trusted people reach an Impulse says it covers a call, and that they are told', () => {
  assert.match(REACH.on, /they can call your Impulse/)
  assert.match(REACH.on, /tells you after every call/)
  assert.match(REACH.off, /Nobody can call your Impulse/)
  for (const line of Object.values(REACH)) assert.ok(!/[:;\u2014]/.test(line), line)
})

test('the web and the app both show these words, and neither keeps a copy of its own', () => {
  const web = readFileSync(new URL('../web/src/routes/connections.tsx', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../mobile/src/app/privacy.tsx', import.meta.url), 'utf8')
  for (const [name, text] of [['web', web], ['app', app]] as const) {
    assert.match(text, /REACH\.on : REACH\.off/, name)
    assert.ok(!/reaches none/.test(text), `${name} has no wording of its own`)
  }
})

test('a call to someone\u2019s Impulse is named the same everywhere', () => {
  assert.equal(callTheir('Asha'), "Call Asha's Impulse")
  assert.equal(theirImpulse('Asha'), "Asha's Impulse")
})

test('a call is named after whose Impulse it is to', () => {
  assert.equal(callName(), 'Impulse')
  assert.equal(callName({ name: 'Asha Rao' }), "Asha's Impulse")
  assert.equal(callName({ name: '  ' }), 'Their Impulse', 'a name that is missing still reads as someone else')
  assert.equal(CALL_THEIR, 'Call their Impulse')
  assert.equal(CALL_ALL, 'All trusted people')
  assert.equal(CALL_LIST, 5)
})

test('only people trusted both ways can be called, and nobody while trusted people are paused', () => {
  const contacts = [{ userId: 'a', status: 'active' }, { userId: 'b', status: 'pending_mine' }, { userId: 'c', status: 'blocked' }, { userId: 'd', status: 'active' }]
  assert.deepEqual(callable({ connectionsOn: true, contacts }).map((c) => c.userId), ['a', 'd'])
  assert.deepEqual(callable({ contacts }).map((c) => c.userId), ['a', 'd'], 'the app is not told the switch, and the server decides')
  assert.deepEqual(callable({ connectionsOn: false, contacts }), [])
  assert.deepEqual(callable(undefined), [])
})
