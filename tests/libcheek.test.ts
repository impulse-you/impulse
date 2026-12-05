// lib/cheek.ts: a call's screen at the ear. Its buttons answer only a fingertip's quick tap: one finger, a
// fingertip's width, lifted within half a second without sliding. A cheek's touch (wide, long, sliding, or more
// than one point) must never reach a button, and a click from the keyboard or VoiceOver always does.
//
// useCheekProof is driven without React (tests/helpers/hooks.ts), on a stand-in element: the listeners are the
// hook's own, and each case below changes one thing from a tap that gets through.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { El, as, clock, ev, finger, touch } from './helpers/browser.ts'
import { mount } from './helpers/hooks.ts'

const { TAP, useCheekProof } = await import('../web/src/lib/cheek.ts')

test('a fingertip is at most 40 points wide, a tap under half a second, and slides under 16 points', () => {
  assert.deepEqual(TAP, { wide: 40, held: 500, moved: 16 })
})

/** A call screen's button area with the hook on it, a clock, and what the hook noted. */
const clocks = new WeakMap<TestContext, ReturnType<typeof clock>>()
function screen(t: TestContext, on = true) {
  const time = clocks.get(t) ?? clocks.set(t, clock(t)).get(t)!
  const el = new El('div')
  const notes: Array<Record<string, unknown>> = []
  let live = on
  const h = mount(() => useCheekProof({ current: as(el) }, live, (b) => void notes.push(b as Record<string, unknown>)))
  /** One touch: down at 100,100 with `radius`, held `ms`, lifted `dx`,`dy` away. Answers whether its click got through. */
  const press = (o: { radius?: number; ms?: number; dx?: number; dy?: number; fingers?: number; stillDown?: number } = {}) => {
    const r = o.radius ?? 10
    const down = Array.from({ length: o.fingers ?? 1 }, (_, i) => finger(100 + i * 50, 100, { radiusX: r, radiusY: r / 2 }))
    el.dispatchEvent(touch('touchstart', down))
    time.tick(o.ms ?? 80)
    const end = touch('touchend', Array.from({ length: o.stillDown ?? 0 }, () => finger(150, 100)), { changedTouches: [finger(100 + (o.dx ?? 0), 100 + (o.dy ?? 0))] })
    el.dispatchEvent(end)
    return { lift: end, through: click(1) }
  }
  const click = (detail: number) => {
    const c = ev<MouseEvent>('click', { detail })
    el.dispatchEvent(c)
    return !c.defaultPrevented && !c.cancelBubble
  }
  return {
    el,
    notes,
    time,
    press,
    click,
    set(on: boolean) {
      live = on
      h.redraw()
    },
    unmount: () => h.unmount(),
  }
}

test('a fingertip’s quick tap gets through, and its lift is left alone', (t) => {
  const s = screen(t)
  const { lift, through } = s.press({ radius: 10, ms: 120, dx: 3, dy: 4 })
  assert.equal(through, true)
  assert.equal(lift.defaultPrevented, false)
  assert.deepEqual(s.notes, [])
})

test('one tap lets one click through, not the next', (t) => {
  const s = screen(t)
  assert.equal(s.press().through, true)
  assert.equal(s.click(1), false, 'a second click with no tap of its own')
})

test('a touch wider than a fingertip does not get through', (t) => {
  const s = screen(t)
  assert.equal(s.press({ radius: 40 }).through, true, '40 is still a fingertip')
  const wide = s.press({ radius: 40.1 })
  assert.equal(wide.through, false)
  assert.equal(wide.lift.defaultPrevented, true, 'no click is made of its lift')
})

test('a touch held half a second or more does not get through', (t) => {
  const s = screen(t)
  assert.equal(s.press({ ms: 499 }).through, true)
  assert.equal(s.press({ ms: 500 }).through, false)
})

test('a touch that slides 16 points or more does not get through', (t) => {
  const s = screen(t)
  assert.equal(s.press({ dx: 15.9 }).through, true)
  assert.equal(s.press({ dx: 16 }).through, false)
  assert.equal(s.press({ dx: 10, dy: 13 }).through, false, 'measured as the crow flies: 10 across and 13 down is 16.4')
})

test('two points on the glass do not get through, nor a lift with another still down', (t) => {
  const s = screen(t)
  assert.equal(s.press({ fingers: 2 }).through, false)
  assert.equal(s.press({ stillDown: 1 }).through, false)
})

test('a touch the phone cancelled does not get through', (t) => {
  const s = screen(t)
  s.el.dispatchEvent(touch('touchstart', [finger(100, 100)]))
  s.el.dispatchEvent(touch('touchcancel', []))
  const lift = touch('touchend', [], { changedTouches: [finger(100, 100)] })
  s.el.dispatchEvent(lift)
  assert.equal(s.click(1), false)
  // A lift with no touch before it at all.
  s.el.dispatchEvent(touch('touchend', [], { changedTouches: [finger(100, 100)] }))
  assert.equal(s.click(1), false)
})

test('a lift the browser will not let be cancelled is not cancelled, and its click is still stopped', (t) => {
  const s = screen(t)
  s.el.dispatchEvent(touch('touchstart', [finger(100, 100, { radiusX: 60 })]))
  const lift = ev<TouchEvent>('touchend', { touches: [], changedTouches: [finger(100, 100)] }, false)
  s.el.dispatchEvent(lift)
  assert.equal(lift.defaultPrevented, false)
  assert.equal(s.click(1), false)
})

test('a click from the keyboard or VoiceOver (detail 0) always gets through', (t) => {
  const s = screen(t)
  assert.equal(s.click(0), true, 'with no touch at all')
  s.press({ radius: 80 })
  assert.equal(s.click(0), true, 'after a cheek’s touch')
})

test('a touch ignored is noted with why, at most once every two seconds', (t) => {
  const s = screen(t)
  s.press({ radius: 44, ms: 620, dx: 30 })
  assert.deepEqual(s.notes, [{ call: 'touch-ignored', single: true, wide: 44, held: 620, moved: 30 }])
  s.time.tick(1000)
  s.press({ fingers: 2 })
  assert.equal(s.notes.length, 1, 'not again within two seconds')
  s.time.tick(1500)
  s.press({ fingers: 2 })
  assert.deepEqual(s.notes.at(-1), { call: 'touch-ignored', single: false, wide: 0, held: 0, moved: 0 })
})

test('a touch with no size reported reads as a fingertip', (t) => {
  const s = screen(t)
  s.el.dispatchEvent(touch('touchstart', [finger(100, 100)]))
  s.time.tick(50)
  s.el.dispatchEvent(touch('touchend', [], { changedTouches: [finger(100, 100)] }))
  assert.equal(s.click(1), true)
})

test('off, or once gone, every click is left alone', (t) => {
  const off = screen(t, false)
  assert.equal(off.click(1), true)
  const s = screen(t)
  assert.equal(s.click(1), false)
  s.set(false)
  assert.equal(s.click(1), true, 'turned off')
  s.press({ radius: 80 })
  assert.equal(s.click(1), true)
  s.set(true)
  assert.equal(s.click(1), false, 'on again')
  s.unmount()
  assert.equal(s.click(1), true, 'taken down')
  const nothing = mount(() => useCheekProof({ current: null }, true))
  nothing.unmount()
})
