// Touches in Chat: lib/gesture.ts (drags, pinches and a press held still, as every drag in Chat decides them) and
// lib/swipe.ts (swipe a message right to reply). tests/appchat.test.ts covers the arithmetic (axisOf, atEdge, rubber,
// follow); this file drives the listeners themselves with stand-in touches on stand-in elements.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { El, as, clock, ev, finger, put, touch, win } from './helpers/browser.ts'
import { mount } from './helpers/hooks.ts'

const { gesture, longPress } = await import('../web/src/lib/gesture.ts')
const { ARM, EDGE, follow, useSwipeToReply } = await import('../web/src/lib/swipe.ts')

type Call = [string, ...unknown[]]
const clocks = new WeakMap<TestContext, ReturnType<typeof clock>>()
const clockOf = (t: TestContext) => clocks.get(t) ?? clocks.set(t, clock(t)).get(t)!

/**
 * An element with gesture() on it, recording each callback. `pinch` adds the pinch callbacks; `answers` says what
 * onStart and onPinchStart return.
 */
function dragged(t: TestContext, o: { axis?: 'x' | 'y' | 'both'; edge?: number; pinch?: boolean; answers?: { start?: boolean; pinch?: boolean } } = {}) {
  const time = clockOf(t)
  t.after(put({ window: win() }))
  const el = new El('div')
  const calls: Call[] = []
  const stop = gesture(as(el), {
    axis: o.axis ?? 'both',
    ...(o.edge === undefined ? {} : { edge: o.edge }),
    onStart: (axis) => (calls.push(['start', axis]), o.answers?.start),
    onMove: (d, axis) => void calls.push(['move', axis, d]),
    onEnd: (d, axis) => void calls.push(['end', axis, d]),
    ...(o.pinch ? { onPinchStart: () => (calls.push(['pinch start']), o.answers?.pinch), onPinch: (p) => void calls.push(['pinch', p]), onPinchEnd: () => void calls.push(['pinch end']) } : {}),
  })
  /**
   * A touch event on `target`. A touch starts on the element itself (its listener is there) with `target` inside
   * it; moves and lifts go to the target, where the gesture listens for them.
   */
  const send = (type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel', fingers: Array<ReturnType<typeof finger>>, target: El = el) => {
    const e = touch(type, fingers, { target })
    ;(type === 'touchstart' ? el : target).dispatchEvent(e)
    return e
  }
  return { el, calls, stop, time, send, names: () => calls.map((c) => c[0]) }
}

test('a tap is not a drag: nothing moves inside the slop, and the page keeps the touch', (t) => {
  const g = dragged(t)
  g.send('touchstart', [finger(200, 300)])
  const m = g.send('touchmove', [finger(209, 309)])
  g.send('touchend', [])
  assert.deepEqual(g.calls, [])
  assert.equal(m.defaultPrevented, false)
})

test('a drag begins past the slop, follows the finger with its speed, and ends where it was last seen', (t) => {
  const g = dragged(t)
  g.send('touchstart', [finger(200, 300)])
  g.time.tick(16)
  const first = g.send('touchmove', [finger(232, 302)])
  assert.equal(first.defaultPrevented, true, 'ours now: the page must not scroll under it')
  g.time.tick(16)
  g.send('touchmove', [finger(264, 304)])
  g.send('touchend', [])
  assert.deepEqual(g.calls, [
    ['start', 'x'],
    ['move', 'x', { dx: 32, dy: 2, x: 232, y: 302, vx: 2, vy: 0.125 }],
    ['move', 'x', { dx: 64, dy: 4, x: 264, y: 304, vx: 2, vy: 0.125 }],
    ['end', 'x', { dx: 64, dy: 4, x: 264, y: 304, vx: 2, vy: 0.125 }],
  ])
})

test('the first direction keeps the gesture: a sideways drag turning down stays sideways', (t) => {
  const g = dragged(t)
  g.send('touchstart', [finger(200, 300)])
  g.send('touchmove', [finger(230, 300)])
  g.send('touchmove', [finger(235, 400)])
  g.send('touchend', [])
  assert.deepEqual(g.calls.map((c) => [c[0], c[1]]), [['start', 'x'], ['move', 'x'], ['move', 'x'], ['end', 'x']])
})

test('a drag the other way than the element takes is left to the page, for the whole touch', (t) => {
  const g = dragged(t, { axis: 'x' })
  g.send('touchstart', [finger(200, 300)])
  const down = g.send('touchmove', [finger(202, 340)])
  const across = g.send('touchmove', [finger(300, 340)])
  g.send('touchend', [])
  assert.deepEqual(g.calls, [])
  assert.deepEqual([down.defaultPrevented, across.defaultPrevented], [false, false])
})

test('a drag its owner turns down at the start goes no further', (t) => {
  const g = dragged(t, { answers: { start: false } })
  g.send('touchstart', [finger(200, 300)])
  const m = g.send('touchmove', [finger(240, 300)])
  g.send('touchmove', [finger(280, 300)])
  g.send('touchend', [])
  assert.deepEqual(g.names(), ['start'])
  assert.equal(m.defaultPrevented, false)
})

test('a touch at the very edge of the screen is the phone’s own swipe, unless the edge is turned off', (t) => {
  const g = dragged(t)
  g.send('touchstart', [finger(20, 300)])
  g.send('touchmove', [finger(80, 300)])
  g.send('touchend', [])
  g.send('touchstart', [finger(380, 300)])
  g.send('touchmove', [finger(300, 300)])
  g.send('touchend', [])
  assert.deepEqual(g.calls, [], '24 px at either side')
  g.send('touchstart', [finger(24, 300)])
  g.send('touchmove', [finger(80, 300)])
  g.send('touchend', [])
  assert.deepEqual(g.names(), ['start', 'move', 'end'])
  const off = dragged(t, { edge: 0 })
  off.send('touchstart', [finger(2, 300)])
  off.send('touchmove', [finger(60, 300)])
  assert.deepEqual(off.names(), ['start', 'move'])
  const wide = dragged(t, { edge: 40 })
  wide.send('touchstart', [finger(39, 300)])
  wide.send('touchmove', [finger(90, 300)])
  assert.deepEqual(wide.calls, [])
})

test('move and end are heard on the element the touch started on, and no longer once it ends', (t) => {
  const g = dragged(t)
  const inner = new El('img')
  g.send('touchstart', [finger(200, 300)], inner)
  g.send('touchmove', [finger(260, 300)], g.el)
  assert.deepEqual(g.calls, [], 'not on the outer element')
  g.send('touchmove', [finger(260, 300)], inner)
  g.send('touchend', [], inner)
  g.send('touchmove', [finger(300, 300)], inner)
  assert.deepEqual(g.names(), ['start', 'move', 'end'])
})

test('two fingers pinch: their spread against where it began, about their midpoint, and a finger left starts nothing', (t) => {
  const g = dragged(t, { pinch: true })
  g.send('touchstart', [finger(100, 300)])
  g.send('touchstart', [finger(100, 300), finger(200, 300)])
  const p = g.send('touchmove', [finger(100, 300), finger(200, 300)])
  g.send('touchmove', [finger(60, 320), finger(260, 320)])
  assert.equal(p.defaultPrevented, true)
  g.send('touchend', [finger(60, 320)])
  g.send('touchmove', [finger(160, 320)])
  g.send('touchend', [])
  assert.deepEqual(g.calls, [
    ['pinch start'],
    ['pinch', { scale: 1, cx: 150, cy: 300, dx: 0, dy: 0 }],
    ['pinch', { scale: 2, cx: 160, cy: 320, dx: 10, dy: 20 }],
    ['pinch end'],
  ])
})

test('a pinch its owner turns down goes no further; without a pinch handler two fingers drag as one', (t) => {
  const no = dragged(t, { pinch: true, answers: { pinch: false } })
  no.send('touchstart', [finger(100, 300)])
  no.send('touchmove', [finger(100, 300), finger(200, 300)])
  no.send('touchmove', [finger(50, 300), finger(250, 300)])
  no.send('touchend', [])
  assert.deepEqual(no.names(), ['pinch start'])
  const plain = dragged(t)
  plain.send('touchstart', [finger(100, 300)])
  plain.send('touchmove', [finger(150, 300), finger(200, 300)])
  plain.send('touchend', [])
  assert.deepEqual(plain.names(), ['start', 'move', 'end'])
  // Two fingers on the same point do not divide by nothing.
  const same = dragged(t, { pinch: true })
  same.send('touchstart', [finger(100, 300)])
  same.send('touchmove', [finger(100, 300), finger(100, 300)])
  same.send('touchmove', [finger(100, 300), finger(110, 300)])
  assert.deepEqual(same.calls.at(-1), ['pinch', { scale: 10, cx: 105, cy: 300, dx: 5, dy: 0 }])
})

test('stopping lets go of the element, even mid-drag', (t) => {
  const g = dragged(t)
  g.send('touchstart', [finger(200, 300)])
  g.stop()
  g.send('touchmove', [finger(260, 300)])
  g.send('touchend', [])
  g.send('touchstart', [finger(200, 300)])
  g.send('touchmove', [finger(260, 300)])
  assert.deepEqual(g.calls, [])
  // A touch event with no finger in it changes nothing.
  const h = dragged(t)
  h.send('touchstart', [])
  h.send('touchstart', [finger(200, 300)])
  h.send('touchmove', [])
  h.send('touchmove', [finger(260, 300)])
  assert.deepEqual(h.names(), ['start', 'move'])
})

// ---- A press held still ---------------------------------------------------------------------------------------------

function held(t: TestContext) {
  const time = clock(t)
  const w = win()
  t.after(put({ window: w }))
  const fired: Array<{ el: El; at: { x: number; y: number } }> = []
  const h = longPress((el, at) => void fired.push({ el: el as unknown as El, at }))
  const el = new El('div')
  const holds: Event[] = []
  el.addEventListener('holdstart', (e) => void holds.push(e))
  const down = (x = 100, y = 200, pointerType = 'touch') => h.onPointerDown({ pointerType, currentTarget: as(el), clientX: x, clientY: y } as never)
  const click = () => {
    const c = ev('click')
    w.dispatchEvent(c)
    return c.defaultPrevented && c.cancelBubble
  }
  return { time, w, h, el, fired, holds, down, click }
}

test('a press held 450 ms opens what it holds, once, and tells the swipe it is done', (t) => {
  const p = held(t)
  p.down(100, 200)
  p.time.tick(449)
  assert.equal(p.fired.length, 0)
  p.time.tick(1)
  assert.deepEqual(p.fired, [{ el: p.el, at: { x: 100, y: 200 } }])
  assert.equal(p.holds.length, 1, 'holdstart, so a slide after it is not also a swipe to reply')
  assert.equal(p.holds[0]!.bubbles, true)
  p.time.tick(5000)
  assert.equal(p.fired.length, 1)
})

test('a press that moves more than 8 px, lifts, or is cancelled before then opens nothing; a mouse is not a press', (t) => {
  const p = held(t)
  p.down(100, 200)
  p.h.onPointerMove({ clientX: 108, clientY: 192 } as never)
  p.time.tick(450)
  assert.equal(p.fired.length, 1, '8 px is still holding still')
  p.down(100, 200)
  p.h.onPointerMove({ clientX: 100, clientY: 209 } as never)
  p.time.tick(450)
  p.down(100, 200)
  p.h.onPointerUp()
  p.time.tick(450)
  p.down(100, 200)
  p.h.onPointerCancel()
  p.time.tick(450)
  p.down(100, 200, 'mouse')
  p.time.tick(450)
  assert.equal(p.fired.length, 1)
  p.h.onPointerMove({ clientX: 500, clientY: 500 } as never)
})

test('the click after the lift of a held press is swallowed, once, however long it was held', (t) => {
  const p = held(t)
  assert.equal(p.click(), false, 'no hold: clicks are the page’s')
  p.down()
  p.time.tick(450)
  p.time.tick(5000)
  assert.equal(p.click(), false, 'still held: the swallow waits for the lift')
  p.w.dispatchEvent(new Event('touchend'))
  assert.equal(p.click(), true, 'the click that follows the lift goes nowhere')
  assert.equal(p.click(), false, 'once only')
  p.down()
  p.time.tick(450)
  p.w.dispatchEvent(new Event('pointerup'))
  p.time.tick(400)
  assert.equal(p.click(), false, 'a click 400 ms after the lift is a new tap')
})

test('a right click or a long press the system reports opens it at once, where it happened', (t) => {
  const p = held(t)
  p.down()
  const e = ev('contextmenu', { currentTarget: p.el, clientX: 7, clientY: 9 })
  p.h.onContextMenu(e as never)
  assert.equal(e.defaultPrevented, true, 'the browser’s own menu is held back')
  assert.deepEqual(p.fired.map((f) => f.at), [{ x: 7, y: 9 }])
  p.time.tick(450)
  assert.equal(p.fired.length, 1, 'the timer under way is cleared')
})

// ---- Swipe a message to reply ---------------------------------------------------------------------------------------

function conversation(t: TestContext) {
  const time = clock(t)
  const buzzed: number[] = []
  const made: El[] = []
  const holderPosition = { value: 'static' }
  t.after(
    put({
      window: win(),
      navigator: { vibrate: (ms: number) => buzzed.push(ms) },
      document: {
        createElement: (tag: string) => {
          const e = Object.assign(new El(tag), { animations: 0, animate: () => void e.animations++ })
          made.push(e)
          return e
        },
      },
      getComputedStyle: () => ({ position: holderPosition.value }),
    }),
  )
  const scroller = new El('div')
  const holder = new El('div')
  const row = new El('div', { 'data-swipe': 'm42' })
  const words = new El('span')
  const slider = new El('div', { role: 'slider' })
  row.append(words, slider)
  holder.append(row)
  scroller.append(holder)
  const replies: string[] = []
  const starts: Event[] = []
  row.addEventListener('swipestart', (e) => void starts.push(e))
  const h = mount(() => useSwipeToReply({ current: as(scroller) }, (id) => void replies.push(id)))
  const send = (type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel', fingers: Array<ReturnType<typeof finger>>, target: El = words) => {
    const e = touch(type, fingers, { target })
    scroller.dispatchEvent(e)
    return e
  }
  /** A finger landing on the message at `x`, then moving through each point given. */
  const swipe = (x: number, ...to: Array<[number, number]>) => {
    send('touchstart', [finger(x, 300)])
    return to.map(([dx, dy]) => send('touchmove', [finger(x + dx, 300 + dy)]))
  }
  return { time, buzzed, made, holderPosition, scroller, holder, row, slider, replies, starts, h, send, swipe, icon: () => made.find((e) => e.tagName === 'SPAN') }
}

test('a swipe right past the arming point replies to that message on letting go, with one tick as it arms', (t) => {
  const c = conversation(t)
  const moves = c.swipe(100, [12, 2], [40, 2], [ARM, 2], [ARM + 30, 2])
  assert.equal(moves[0]!.defaultPrevented, true, 'sideways: the conversation must not scroll under it')
  assert.equal(c.starts.length, 1, 'the message’s press-and-hold is told')
  assert.equal(c.row.style.transform, `translate3d(${follow(ARM + 30)}px, 0, 0)`)
  assert.deepEqual(c.buzzed, [20], 'one tick, as the reply arms')
  const icon = c.icon()!
  assert.equal(icon.animations, 1)
  assert.equal(c.holder.children[0], icon, 'the arrow sits before the message in its holder')
  assert.equal(c.holder.style.position, 'relative')
  assert.deepEqual([icon.style.opacity, icon.style.transform], ['1', 'scale(1)'])
  assert.deepEqual(c.replies, [])
  c.send('touchend', [])
  assert.deepEqual(c.replies, ['m42'], 'inside the touch, so the keyboard may open')
  assert.deepEqual([c.row.style.transform, icon.style.opacity], ['', '0'], 'springs back')
  c.time.tick(280)
  assert.deepEqual([c.row.style.transition, c.row.style.willChange], ['', ''])
  assert.deepEqual(c.holder.children, [c.row], 'the arrow is gone')
})

test('the arrow grows with the swipe; a swipe let go short of the arming point springs back without replying', (t) => {
  const c = conversation(t)
  c.swipe(100, [12, 0], [ARM / 2, 0])
  const icon = c.icon()!
  assert.equal(icon.style.opacity, '0.5')
  assert.equal(icon.style.transform, `scale(${0.4 + 0.6 * 0.5})`)
  c.send('touchend', [])
  assert.deepEqual(c.replies, [])
  assert.deepEqual(c.buzzed, [])
  assert.equal(c.row.style.transform, '')
  // Armed, then brought back under it before letting go: no reply.
  c.swipe(100, [ARM + 10, 0], [ARM - 10, 0])
  c.send('touchend', [])
  assert.deepEqual(c.replies, [])
})

test('up-and-down first is the conversation scrolling; a slant that is not clearly sideways waits', (t) => {
  const c = conversation(t)
  const [down, across] = c.swipe(100, [5, 11], [80, 11])
  c.send('touchend', [])
  assert.deepEqual([down!.defaultPrevented, across!.defaultPrevented], [false, false])
  assert.deepEqual([c.replies, c.starts.length, c.row.style.transform], [[], 0, undefined])
  const [slant, clear] = c.swipe(100, [12, 9], [30, 9])
  assert.equal(slant!.defaultPrevented, false, '12 across and 9 down is not yet sideways')
  assert.equal(clear!.defaultPrevented, true)
  c.send('touchcancel', [])
})

test('no swipe from the screen’s left edge, on a slider, a field or a video, or off a message', (t) => {
  const c = conversation(t)
  const tries: Array<[number, El]> = [
    [EDGE - 1, c.row.children[0]!],
    [100, c.slider],
    [100, c.holder],
  ]
  for (const kind of ['input', 'textarea', 'video']) {
    const e = new El(kind)
    c.row.append(e)
    tries.push([100, e])
  }
  for (const [x, target] of tries) {
    c.send('touchstart', [finger(x, 300)], target)
    const m = c.send('touchmove', [finger(x + ARM + 40, 300)], target)
    c.send('touchend', [], target)
    assert.equal(m.defaultPrevented, false, `${target.tagName} at ${x}`)
  }
  assert.deepEqual([c.replies, c.buzzed], [[], []])
  c.send('touchstart', [finger(EDGE, 300)])
  c.send('touchmove', [finger(EDGE + ARM + 12, 300)])
  c.send('touchend', [])
  assert.deepEqual(c.replies, ['m42'], 'from 30 px in, it is ours')
})

test('a second finger, a cancelled touch, or a hold that opened the menu ends the swipe without a reply', (t) => {
  const c = conversation(t)
  c.swipe(100, [ARM + 20, 0])
  c.send('touchstart', [finger(100, 300), finger(200, 300)])
  c.send('touchend', [])
  c.swipe(100, [ARM + 20, 0])
  c.send('touchcancel', [])
  assert.deepEqual(c.replies, [])
  // Held until the menu opened, before moving: the slide after it is not a swipe.
  c.send('touchstart', [finger(100, 300)])
  c.scroller.dispatchEvent(new Event('holdstart'))
  c.send('touchmove', [finger(100 + ARM + 20, 300)])
  c.send('touchend', [])
  assert.deepEqual(c.replies, [])
  // A hold heard once the swipe is under way changes nothing.
  c.swipe(100, [20, 0])
  c.scroller.dispatchEvent(new Event('holdstart'))
  c.send('touchmove', [finger(100 + ARM + 20, 300)])
  c.send('touchend', [])
  assert.deepEqual(c.replies, ['m42'])
})

test('a holder already placed is left as it is, and a row with no holder still swipes', (t) => {
  const c = conversation(t)
  c.holderPosition.value = 'relative'
  c.swipe(100, [ARM, 0])
  assert.equal(c.holder.style.position, undefined)
  c.send('touchend', [])
  c.row.remove()
  c.swipe(100, [ARM, 0])
  c.send('touchend', [])
  assert.deepEqual(c.replies, ['m42', 'm42'])
})

test('taken down, the conversation is left alone; with no conversation, nothing is listened to', (t) => {
  const c = conversation(t)
  c.h.unmount()
  const [m] = c.swipe(100, [ARM + 20, 0])
  c.send('touchend', [])
  assert.deepEqual([m!.defaultPrevented, c.replies], [false, []])
  mount(() => useSwipeToReply({ current: null }, () => {})).unmount()
})
