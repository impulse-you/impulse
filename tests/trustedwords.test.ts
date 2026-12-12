// The words of the switch that lets trusted people reach someone's Impulse (shared/trusted.ts). Turning it on is
// the person's yes to a message from a trusted person's assistant and to a call from that person (issue #359), so
// it names both, on the web and in the app alike.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { REACH, callTheir, theirImpulse } from '../shared/trusted.ts'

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
