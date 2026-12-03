// Swipe to reply that buzzes on an iPhone (issue #242). An iPhone buzzes for a web page only for a real tap on its
// own switch, its own text selection, and its own switch dragged on (the owner's test page, 2026-12-03). So on an
// iPhone each message carries the phone's switch, see-through, over its bubble (components/chat/bubble.tsx): as a
// finger slides a message right, the switch turns on at the point a reply arms, and the phone buzzes.
//
// A touch that lands on a switch is not scrolled by the phone (the test page, box 8), so a touch that starts on a
// message and goes up or down is scrolled here instead: the conversation follows the finger and a flick glides to
// a stop, as the owner tried and accepted (box 11). Touches between messages scroll as the phone does.
//
// A tap on a message is passed on from the lift (see `end`): WebKit would otherwise drop it, or count it as a tap
// on the switch and buzz.
// WebKit's own rules are in Source/WebCore/html/CheckboxSwitch.cpp: it follows a switch held for 200 ms, and turns
// it on where the finger crosses its middle.
import { useEffect, type RefObject } from 'react'
import { habits } from './habits.ts'
import { ARM, ARM_SWITCH } from './swipe.ts'

const WIDE = 2 * ARM + 40
// Less tall than wide, less the 20 px the finger lands in: WebKit then turns it on at its middle (taller, and a
// start near its far end, it measures from where the finger landed instead).
const TALL = 100
/** WebKit follows a switch from 200 ms after the finger lands; a swipe can arm (and buzz) only from then on. */
const FOLLOWED = 210

export function useSwitchScroll(scroller: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const s = scroller.current
    if (!s || habits() !== 'ios') return
    let sw: HTMLInputElement | undefined
    let x0 = 0
    let y0 = 0
    let top0 = 0
    let axis: '' | 'x' | 'y' = ''
    let on = false
    let left = 0
    let trail: Array<[number, number]> = []
    let glide = 0
    let t0 = 0
    // A touch that began on a message, with or without a switch: its tap is passed on from here (see `end`).
    let inRow = false
    let moved = false
    let menu = false
    let passedAt = -1e9
    let far = false
    let lastDx = 0
    let liftAt = -1e9

    const start = (e: TouchEvent) => {
      cancelAnimationFrame(glide)
      const t = e.touches[0]
      const target = e.target as HTMLElement | null
      sw = undefined
      moved = false
      menu = false
      inRow = e.touches.length === 1 && !!t && !!target?.closest?.('[data-swipe]')
      if (!inRow || !t) return
      x0 = t.clientX
      y0 = t.clientY
      if (!target!.matches('input[data-swipe-switch]')) return
      sw = target as HTMLInputElement
      delete sw.dataset.swipeOn
      far = false
      lastDx = 0
      top0 = s.scrollTop
      axis = ''
      on = false
      t0 = performance.now()
      trail = [[t.clientY, performance.now()]]
      sw.checked = false
      // Laid out from the finger: it lands 20 px in from the off end and the switch turns on ARM px to the right.
      const b = (sw.offsetParent as HTMLElement | null)?.getBoundingClientRect()
      if (!b) return
      left = x0 - (WIDE / 2 - ARM) - b.left
      Object.assign(sw.style, { left: `${left}px`, top: `${y0 - b.top - TALL / 2}px`, width: `${WIDE}px`, height: `${TALL}px`, right: 'auto', bottom: 'auto' })
    }
    const move = (e: TouchEvent) => {
      const t = e.touches[0]
      if (!inRow || !t) return
      const dx = t.clientX - x0
      const dy = t.clientY - y0
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) moved = true
      lastDx = dx
      if (!sw) return
      if (!axis && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
      // The swipe arms: it has gone far enough, and the phone is following the switch by now (from 200 ms after the
      // finger lands). A quick swipe is far enough before the phone follows, and may have stopped at the screen's
      // edge by then: it arms at its next move, however small, as long as it is still to the right of where it began.
      // Told to the swipe (lib/swipe.ts): on an iPhone the buzz and the reply are one and the same moment.
      if (axis === 'x' && dx >= ARM_SWITCH) far = true
      if (!on && far && axis === 'x' && dx >= 8 && performance.now() - t0 >= FOLLOWED) {
        on = true
        sw.dataset.swipeOn = '1'
      }
      if (axis === 'y') {
        s.scrollTop = top0 - dy
        trail.push([t.clientY, performance.now()])
        if (trail.length > 5) trail.shift()
      }
    }
    /*
     * The switch goes with the finger. Until the swipe arms, the finger stays short of the switch's middle, so the
     * phone cannot turn it on (and buzz) by itself, early or on a scroll that drifts sideways. As it arms the
     * switch is set so the finger is past its middle: WebKit, handling this same move after every listener, turns
     * it on, with the buzz. From then on the finger stays past the middle, so there is no second buzz. This runs
     * on the document, after the swipe (lib/swipe.ts) has slid the message, the switch inside it, along: the
     * switch is placed from where the message now is.
     */
    const place = (e: TouchEvent) => {
      const t = e.touches[0]
      const b = (sw?.offsetParent as HTMLElement | null)?.getBoundingClientRect()
      if (!sw || !t || !b) return
      sw.style.left = `${t.clientX - (on ? WIDE / 2 + 40 : WIDE / 2 - ARM) - b.left}px`
    }
    /*
     * The lift. WebKit passes a tap on only when what is under the finger is the same at the lift as when it
     * landed (WebPage::commitPotentialTap), and the switch, or the see-through text laid down for a hold
     * (lib/haptics.ts), is in the way of that. So a tap on a message is passed on from here: the phone's own click
     * is called off, and what lies under the finger is clicked. A link opens, a picture shows, a play button plays
     * (the lift is the person's own gesture). After any touch the switch is made anew: left half-followed, WebKit
     * would send later taps anywhere on the page to it (it captures them while it follows a finger).
     */
    const end = (e: TouchEvent) => {
      if (!inRow) return
      inRow = false
      const w = sw
      sw = undefined
      const lifted = e.type === 'touchend'
      const tap = lifted && !moved && !menu
      // A short, quick swipe: far enough, but lifted before the phone followed the switch, so it has not buzzed.
      // The owner wants it to reply all the same. Its lift is left to WebKit, which counts a tap on the switch at
      // the lift of a touch it took, and a tap on a switch is what buzzes: the buzz, if the phone gives one for
      // such a lift, comes as the reply opens.
      const quick = !!w && lifted && !on && far && axis === 'x' && lastDx >= 8
      if (quick) {
        w!.dataset.swipeOn = '1'
        liftAt = performance.now()
      }
      // A message held until its menu opened, the thumb still: the switch has not buzzed (it turns on only as a
      // finger moves). This lift too is left to WebKit, for the tap it counts on the switch and that tap's buzz. If
      // the thumb did move and it has buzzed already, WebKit gives no second one (CheckboxSwitch::didToggleForClick).
      const heldLift = !!w && lifted && menu && !axis
      if (heldLift) liftAt = performance.now()
      // Otherwise every lift on a switch is ours: left to WebKit, the switch would count a tap of its own and buzz.
      if (lifted && e.cancelable && (w || tap) && !quick && !heldLift) e.preventDefault()
      if (tap && e.defaultPrevented) {
        // An icon is a drawn shape with no click of its own: its nearest ordinary element is clicked.
        let under: Element | null | undefined = document.elementsFromPoint(x0, y0).find((n) => !n.matches('input[data-swipe-switch], [data-hold-buzz]'))
        while (under && !(under instanceof HTMLElement)) under = under.parentElement
        if (under) {
          passedAt = performance.now()
          under.click()
        }
      }
      if (!w) return
      const anew = () => {
        Object.assign(w.style, { left: '', top: '', width: '', height: '', right: '', bottom: '' })
        w.removeAttribute('switch')
        w.checked = false
        w.setAttribute('switch', '')
        delete w.dataset.swipeOn
      }
      // A touch the phone took away is still WebKit's to finish; then the switch is made anew.
      if (e.defaultPrevented) anew()
      else window.setTimeout(anew, 0)
      if (axis === 'y' && trail.length > 1) {
        // A flick glides on and slows, close to the phone's own.
        const [a, b] = [trail[0]!, trail.at(-1)!]
        let v = -((b[0] - a[0]) / Math.max(1, b[1] - a[1])) * 16
        const step = () => {
          v *= 0.95
          const before = s.scrollTop
          s.scrollTop += v
          if (Math.abs(v) > 0.3 && s.scrollTop !== before) glide = requestAnimationFrame(step)
        }
        glide = requestAnimationFrame(step)
      }
    }
    // Any other touch on the conversation stops a glide, as the phone's own does.
    const stop = () => cancelAnimationFrame(glide)
    // The message was held until its menu opened (lib/gesture.ts): the hold's buzz. The phone's own long press (its
    // text selection) does not start on a switch, and the lift after a hold is no tap. So the switch is moved under
    // the still finger to well past its middle; a finger is never quite still, and at its next tremble WebKit turns
    // the switch on, with the buzz, as the menu appears.
    const onHold = () => {
      if (inRow) menu = true
      if (!sw || axis || on) return
      on = true
      sw.style.left = `${left - ARM - 40}px`
    }
    s.addEventListener('holdstart', onHold)
    // The switch's own click at the end of a swipe goes no further. Nor does a click of the phone's own that comes
    // through after a tap was passed on: it would press the same thing twice (play, and at once pause).
    //
    // A tap that comes to a switch all the same was not for it. A tap that lands just beside a small button is given
    // by the phone to the nearest thing that can be tapped, and with a switch on every message that is sometimes a
    // switch (the owner's iPhone: the reply's close button and the jump-down button worked only sometimes, with a
    // buzz when they did not). It is handed to the button the finger was on; a tap on the switch itself, where
    // messages are being picked and no touch is handled here, goes to what lies under it.
    const swallow = (e: Event) => {
      const w = e.target as HTMLInputElement | null
      if (!w?.matches?.('input[data-swipe-switch]')) {
        if (e.isTrusted && performance.now() - passedAt < 500 && s.contains(w)) (e.stopPropagation(), e.preventDefault())
        return
      }
      e.stopPropagation()
      e.preventDefault()
      // The tap WebKit counts at the lift of a short swipe (see `end`) is only for its buzz.
      if (!e.isTrusted || performance.now() - liftAt < 500) return
      window.setTimeout(() => (w.removeAttribute('switch'), (w.checked = false), w.setAttribute('switch', '')), 0)
      const from = touched?.target
      let to: Element | null | undefined
      if (from === w) to = document.elementsFromPoint(touched!.x, touched!.y).find((n) => !n.matches('input[data-swipe-switch], [data-hold-buzz]'))
      else if (from instanceof Element && !from.closest('[data-swipe]')) to = from.closest('button, a[href], [role=button], label')
      while (to && !(to instanceof HTMLElement)) to = to.parentElement
      to?.click()
    }
    // Where the last finger landed, anywhere on the page.
    let touched: { target: EventTarget | null; x: number; y: number } | undefined
    const note = (e: TouchEvent) => {
      const t = e.touches[0]
      if (t) touched = { target: e.target, x: t.clientX, y: t.clientY }
    }
    document.addEventListener('touchstart', note, { passive: true, capture: true })
    // Such a tap is the phone's own click, sent anywhere under the conversation's frame.
    document.addEventListener('click', swallow, true)
    s.addEventListener('touchstart', stop, { passive: true, capture: true })
    s.addEventListener('touchstart', start, { passive: true })
    s.addEventListener('touchmove', move, { passive: true })
    document.addEventListener('touchmove', place, { passive: true })
    s.addEventListener('touchend', end)
    s.addEventListener('touchcancel', end)
    return () => {
      cancelAnimationFrame(glide)
      document.removeEventListener('click', swallow, true)
      document.removeEventListener('touchstart', note, { capture: true })
      s.removeEventListener('holdstart', onHold)
      s.removeEventListener('touchstart', stop, { capture: true })
      s.removeEventListener('touchstart', start)
      s.removeEventListener('touchmove', move)
      document.removeEventListener('touchmove', place)
      s.removeEventListener('touchend', end)
      s.removeEventListener('touchcancel', end)
    }
  }, [scroller])
}
