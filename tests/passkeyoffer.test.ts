// A passkey is offered without being asked (R14.16): once on each device, when it has become possible there.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { offerPasskey } from '../web/src/lib/passkey.ts'

test('a passkey is offered once, on a device that may add one and can make one, to someone who has none', () => {
  const ready = { canAdd: true, passkeys: [] }
  const device = { canMakePasskey: true, offered: false }
  assert.equal(offerPasskey(ready, device), true)
  assert.equal(offerPasskey(undefined, device), false, 'not before it is known')
  assert.equal(offerPasskey({ canAdd: false, passkeys: [] }, device), false, 'not until the device has been signed in long enough')
  assert.equal(offerPasskey({ canAdd: true, passkeys: [{ id: 'p1' }] }, device), false, 'not to someone who already has one')
  assert.equal(offerPasskey(ready, { canMakePasskey: false, offered: false }), false, 'not on a device with no face, fingerprint or lock to make one with')
  assert.equal(offerPasskey(ready, { canMakePasskey: true, offered: true }), false, 'and never twice on the same device: "Not now" is an answer')
})
