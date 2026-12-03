// The small tick WhatsApp gives under the finger: on a swipe that reaches "reply", a press and hold, Send.
//
// Android has a vibration call. An iPhone gives web pages none; the one way to a haptic there is its own switch
// control (`<input type="checkbox" switch>`, Safari 17.4+), which ticks when toggled. `hapticTap` puts a
// see-through label over a button, wired to a hidden switch, so a real tap on the button also toggles the
// switch and the phone ticks. That part is adapted from ios-haptics by tijn (MIT,
// https://github.com/tijnjh/ios-haptics). `tick` toggles the same kind of switch from code for moments with
// no tap of their own (mid-swipe); iOS honours that only on some versions, and does nothing on the rest.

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
 * A press held still has just opened something (a menu): tick now on Android, and on an iPhone when the finger
 * lifts, through a see-through switch put right under it for that lift. The lift's tap lands on it and nothing
 * else; it is taken away afterwards.
 */
export function tickAtLift(x: number, y: number, ms = 12): void {
  tick(ms)
  if (!isIos() || typeof document === 'undefined') return
  const label = document.createElement('label')
  label.setAttribute('data-haptic-lift', '')
  label.setAttribute('aria-hidden', 'true')
  Object.assign(label.style, { position: 'fixed', left: `${x - 40}px`, top: `${y - 40}px`, width: '80px', height: '80px', zIndex: '2147483647', touchAction: 'none', background: 'transparent' })
  // Nothing under the held finger may be selected: iOS's own selection would buzz and take the lift's tap.
  label.style.setProperty('-webkit-user-select', 'none')
  label.style.setProperty('user-select', 'none')
  label.style.setProperty('-webkit-touch-callout', 'none')
  label.style.setProperty('-webkit-tap-highlight-color', 'transparent')
  const sw = document.createElement('input')
  sw.type = 'checkbox'
  sw.setAttribute('switch', '')
  sw.tabIndex = -1
  Object.assign(sw.style, { position: 'absolute', width: '1px', height: '1px', margin: '0', visibility: 'hidden' })
  sw.addEventListener('click', (e) => e.stopPropagation())
  label.append(sw)
  let gone = false
  const remove = () => {
    if (gone) return
    gone = true
    label.remove()
  }
  // The lift's tap toggles the switch (the tick), and goes no further.
  label.addEventListener('click', (e) => (e.stopPropagation(), window.setTimeout(remove, 0)))
  document.body.append(label)
  window.setTimeout(remove, 1500)
}

/**
 * A tick on an iPhone from inside a touch's own end (touchend), where WebKit counts the code as the person's
 * gesture: a hidden switch is toggled by a click from code, as ios-haptics does (see above). A finger that moved
 * (a swipe) makes no click of its own, so this is the only tick an iPhone can give one, at the moment it lets go.
 */
export function tickInTouch(): void {
  if (!isIos() || typeof document === 'undefined') return
  const label = document.createElement('label')
  label.setAttribute('aria-hidden', 'true')
  Object.assign(label.style, { position: 'fixed', left: '-100px', top: '0', width: '1px', height: '1px', overflow: 'hidden', opacity: '0', pointerEvents: 'none' })
  const sw = document.createElement('input')
  sw.type = 'checkbox'
  sw.setAttribute('switch', '')
  sw.tabIndex = -1
  label.append(sw)
  document.body.append(label)
  try {
    label.click()
  } finally {
    label.remove()
  }
}
