// lib/habits.ts and lib/haptics.ts on a computer imitating a phone (Chrome's device view, which the owner saw the
// phone's options in). habits() keeps its first answer for the life of the page, so each device is its own file
// (tests/libdevice.test.ts is the iPhone).
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { El, as, put, win } from './helpers/browser.ts'
import { DEVICES } from './helpers/devices.ts'

after(put({ navigator: DEVICES.devtoolsAndroid, window: win(), document: { createElement: (tag: string) => new El(tag) }, getComputedStyle: () => ({ content: '""', position: 'absolute', top: '-12px' }) }))
const { habits } = await import('../web/src/lib/habits.ts')
const { hapticTap } = await import('../web/src/lib/haptics.ts')

test('a computer imitating an Android phone in Chrome’s device view is never a phone: it has a computer’s habits, kept for the life of the page', (t) => {
  assert.equal(habits(), 'web')
  t.after(put({ navigator: DEVICES.iphone }))
  assert.equal(habits(), 'web', 'the first answer stands')
})

test('hapticTap adds nothing on a computer', () => {
  const b = new El('button')
  hapticTap(as(b))
  assert.deepEqual(b.children, [])
  assert.equal(b.style.position, undefined)
})
