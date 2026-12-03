// The small tick WhatsApp gives under the finger: on a swipe that reaches "reply", a press and hold, Send.
//
// Android has a vibration call. An iPhone gives web pages none; the one way to a haptic there is its own switch
// control (`<input type="checkbox" switch>`, Safari 17.4+), which ticks when toggled. `hapticTap` puts a
// see-through label over a button, wired to a hidden switch, so a real tap on the button also toggles the
// switch and the phone ticks. That part is adapted from ios-haptics by tijn (MIT,
// https://github.com/tijnjh/ios-haptics). `tick` toggles the same kind of switch from code for moments with
// no tap of their own (Android only: the owner's iPhone ignored a switch flipped from code, 2026-12-03).

import { habits } from './habits.ts'

const isIos = () => typeof navigator !== 'undefined' && habits() === 'ios'

/** Makes a real tap on `el` tick on an iPhone. Safe to call again on the same element, and anywhere else. */
export function hapticTap(el: HTMLElement | null | undefined): void {
  if (!el || typeof window === 'undefined' || !isIos()) return
  if (el.querySelector(':scope > [data-haptic]')) return
  const label = document.createElement('label')
  label.setAttribute('data-haptic', '')
  label.setAttribute('aria-hidden', 'true')
  Object.assign(label.style, { position: 'absolute', inset: '0', touchAction: 'manipulation' })
  label.style.setProperty('-webkit-tap-highlight-color', 'transparent')
  const sw = document.createElement('input')
  sw.type = 'checkbox'
  sw.setAttribute('switch', '')
  sw.tabIndex = -1
  // The switch never sits under the finger: WebKit would treat a touch on it as handled and cancel scrolling.
  Object.assign(sw.style, { position: 'absolute', width: '1px', height: '1px', margin: '0', visibility: 'hidden' })
  // The label passes its click on to the switch; that copy must not reach the button's own handler twice.
  sw.addEventListener('click', (e) => e.stopPropagation())
  label.append(sw)
  if (getComputedStyle(el).position === 'static') el.style.position = 'relative'
  el.append(label)
}

/** A tick from code: a short vibration on Android. An iPhone allows none from code (see above). */
export function tick(ms = 12): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return
  try {
    navigator.vibrate(ms)
  } catch {
    /* not allowed here */
  }
}

/**
 * A press held still has just opened something (a menu): a tick on Android. An iPhone gives none here: tried on
 * the owner's iPhone (2026-12-03), the lift after a hold is not a tap, so a switch put under the finger is never
 * toggled.
 */
export function tickAtLift(_x: number, _y: number, ms = 12): void {
  tick(ms)
}

/*
 * A held finger on an iPhone: its own long press selects text under the finger, with a buzz (the owner's test
 * page, box 6d, 2026-12-03). So from the first touch, see-through text lies under the finger; if the finger rests
 * long enough the phone selects it and buzzes, and the selection is cleared at once. Moving or lifting takes it
 * away, so taps and scrolls are untouched. The phone shows its magnifier while the finger stays down; the owner
 * accepted that for holding a message, and asked for no buzz on holding the mic, where this is not used.
 */
let bait: HTMLSpanElement | undefined
export function holdBuzzArm(x: number, y: number): void {
  if (!isIos() || typeof document === 'undefined') return
  holdBuzzDisarm()
  bait = document.createElement('span')
  // Several lines of it, well beyond the finger, so the phone finds text wherever under the finger it looks.
  bait.textContent = 'mmmm mmmm mmmm mmmm mmmm mmmm mmmm mmmm mmmm mmmm mmmm mmmm'
  bait.setAttribute('aria-hidden', 'true')
  bait.setAttribute('data-hold-buzz', '')
  Object.assign(bait.style, { position: 'fixed', left: `${x - 70}px`, top: `${y - 60}px`, width: '140px', height: '120px', fontSize: '30px', lineHeight: '30px', color: 'transparent', zIndex: '2147483647', overflow: 'hidden', wordBreak: 'break-all' })
  bait.style.setProperty('-webkit-user-select', 'text')
  bait.style.setProperty('user-select', 'text')
  document.body.append(bait)
}
export function holdBuzzDisarm(): void {
  bait?.remove()
  bait = undefined
}
if (typeof document !== 'undefined')
  document.addEventListener('selectionchange', () => {
    const s = document.getSelection()
    if (!bait || !s?.rangeCount || !s.anchorNode || !bait.contains(s.anchorNode)) return
    s.removeAllRanges()
    holdBuzzDisarm()
  })
