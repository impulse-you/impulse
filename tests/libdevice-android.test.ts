// lib/habits.ts and lib/haptics.ts on an Android phone. habits() keeps its first answer for the life of the page, so
// each device is its own file (tests/libdevice.test.ts is the iPhone).
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { El, as, put, win } from './helpers/browser.ts'
import { DEVICES } from './helpers/devices.ts'

after(put({ navigator: DEVICES.android, window: win(), document: { createElement: (tag: string) => new El(tag) }, getComputedStyle: () => ({ content: '""', position: 'absolute', top: '-12px' }) }))
const { habits } = await import('../web/src/lib/habits.ts')
const { hapticTap } = await import('../web/src/lib/haptics.ts')

test('an Android phone has an Android phone’s habits, kept for the life of the page', (t) => {
  assert.equal(habits(), 'android')
  t.after(put({ navigator: DEVICES.iphone }))
  assert.equal(habits(), 'android', 'the first answer stands')
})

test('hapticTap adds nothing on Android, which has its own vibration call', () => {
  const b = new El('button')
  hapticTap(as(b))
  assert.deepEqual(b.children, [])
  assert.equal(b.style.position, undefined)
})
