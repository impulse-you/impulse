// The small tick WhatsApp gives under the finger: on a swipe that reaches "reply", a press and hold, Send.
//
// Android has a vibration call. An iPhone gives web pages none; the one way to a haptic there is its own switch
// control (`<input type="checkbox" switch>`, Safari 17.4+), which ticks when toggled. `hapticTap` puts a
// see-through label over a button, wired to a hidden switch, so a real tap on the button also toggles the
// switch and the phone ticks. That part is adapted from ios-haptics by tijn (MIT,
// https://github.com/tijnjh/ios-haptics). `tick` toggles the same kind of switch from code for moments with
// no tap of their own (mid-swipe); iOS honours that only on some versions, and does nothing on the rest.

const isIos = () => typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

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

let hidden: HTMLLabelElement | undefined
/** A tick from code: a short vibration on Android; on an iPhone, a toggle of a hidden switch (best effort). */
export function tick(ms = 12): void {
  if (typeof navigator === 'undefined') return
  if (typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(ms)
    } catch {
      /* not allowed here */
    }
    return
  }
  if (!isIos() || typeof document === 'undefined') return
  if (!hidden) {
    hidden = document.createElement('label')
    hidden.setAttribute('aria-hidden', 'true')
    Object.assign(hidden.style, { position: 'fixed', left: '-100px', top: '0', width: '1px', height: '1px', overflow: 'hidden', opacity: '0', pointerEvents: 'none' })
    const sw = document.createElement('input')
    sw.type = 'checkbox'
    sw.setAttribute('switch', '')
    sw.tabIndex = -1
    hidden.append(sw)
    document.body.append(hidden)
  }
  hidden.click()
}
