// One touch helper for Chat's drags, swipes and pinches (chat rows, the photo viewer, sheets), so they all
// decide the same way what a finger means. The rules are the ones the best web chat apps settled on (read in
// Telegram's two web apps; written afresh here):
//
// - Nothing counts until the finger has moved a little, so a tap stays a tap.
// - The first direction to win keeps the gesture: a drag that began as a scroll never turns into a swipe.
// - A touch that starts at the very edge of the screen is the phone's own (iOS's swipe back), never ours.
// - Move and end are listened for on the element the touch started on: a phone stops reporting a touch
//   whose own element was taken away.
// - Two fingers are a pinch: how far apart they are against how far apart they began, about their midpoint.

export interface Drag {
  /** How far the finger has moved since it came down. */
  dx: number
  dy: number
  /** Where it is now. */
  x: number
  y: number
  /** How fast it was moving when last seen, in pixels a millisecond. */
  vx: number
  vy: number
}
export interface Pinch {
  /** The fingers' spread against where it began: 2 is twice as far apart. */
  scale: number
  /** Their midpoint now, and how far it has moved. */
  cx: number
  cy: number
  dx: number
  dy: number
}

export interface GestureOptions {
  /** Which way a drag may go. `both` leaves the choice to the first movement. */
  axis: 'x' | 'y' | 'both'
  /** How far the finger moves before a drag begins. */
  slop?: number
  /** Touches starting this close to the left or right edge are left to the phone. */
  edge?: number
  /** Called once when a drag begins; answer false to leave this one alone. */
  onStart?: (axis: 'x' | 'y', e: TouchEvent) => boolean | void
  onMove?: (d: Drag, axis: 'x' | 'y', e: TouchEvent) => void
  onEnd?: (d: Drag, axis: 'x' | 'y') => void
  onPinchStart?: () => boolean | void
  onPinch?: (p: Pinch) => void
  onPinchEnd?: () => void
}

/** Which way a movement is going, once it is clearly one way: the dominant direction must be 1.5 times the other. */
export function axisOf(dx: number, dy: number, slop = 10): 'x' | 'y' | undefined {
  const ax = Math.abs(dx), ay = Math.abs(dy)
  if (ax < slop && ay < slop) return undefined
  if (ax >= ay * 1.5) return 'x'
  if (ay >= ax * 1.5) return 'y'
  // Neither clearly: whichever is larger, once it has gone twice the slop.
  return Math.max(ax, ay) >= slop * 2 ? (ax > ay ? 'x' : 'y') : undefined
}

/** Whether a touch at `x` belongs to the phone's own edge swipe. */
export const atEdge = (x: number, width: number, edge = 24) => x < edge || x > width - edge

/** Follows touches on `el`. Returns how to stop. */
export function gesture(el: HTMLElement, o: GestureOptions): () => void {
  const slop = o.slop ?? 10
  let target: EventTarget | undefined
  let x0 = 0, y0 = 0
  let axis: 'x' | 'y' | undefined
  let dead = false
  let last = { x: 0, y: 0, t: 0, vx: 0, vy: 0 }
  let pinch: { d: number; cx: number; cy: number } | undefined

  const spread = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY)
  const mid = (t: TouchList) => ({ x: (t[0]!.clientX + t[1]!.clientX) / 2, y: (t[0]!.clientY + t[1]!.clientY) / 2 })

  const move = (e: TouchEvent) => {
    if (dead) return
    if (e.touches.length === 2 && o.onPinch) {
      if (!pinch) {
        if (o.onPinchStart?.() === false) return void (dead = true)
        const m = mid(e.touches)
        pinch = { d: spread(e.touches) || 1, cx: m.x, cy: m.y }
        axis = undefined
      }
      if (e.cancelable) e.preventDefault()
      const m = mid(e.touches)
      return o.onPinch({ scale: spread(e.touches) / pinch.d, cx: m.x, cy: m.y, dx: m.x - pinch.cx, dy: m.y - pinch.cy })
    }
    if (pinch) return
    const t = e.touches[0]
    if (!t) return
    const dx = t.clientX - x0, dy = t.clientY - y0
    if (!axis) {
      const a = axisOf(dx, dy, slop)
      if (!a) return
      if (o.axis !== 'both' && a !== o.axis) return void (dead = true)
      if (o.onStart?.(a, e) === false) return void (dead = true)
      axis = a
    }
    // Ours now: the page must not scroll under it.
    if (e.cancelable) e.preventDefault()
    const now = performance.now()
    const dt = Math.max(1, now - last.t)
    last = { x: t.clientX, y: t.clientY, t: now, vx: (t.clientX - last.x) / dt, vy: (t.clientY - last.y) / dt }
    o.onMove?.({ dx, dy, x: t.clientX, y: t.clientY, vx: last.vx, vy: last.vy }, axis, e)
  }
  const end = (e: TouchEvent) => {
    if (pinch && e.touches.length < 2) {
      pinch = undefined
      o.onPinchEnd?.()
      // A finger left of a pinch starts no drag of its own.
      if (e.touches.length) return void (dead = true)
    }
    if (e.touches.length) return
    const a = axis
    stop()
    if (a && !dead) o.onEnd?.({ dx: last.x - x0, dy: last.y - y0, x: last.x, y: last.y, vx: last.vx, vy: last.vy }, a)
  }
  const stop = () => {
    target?.removeEventListener('touchmove', move as EventListener)
    target?.removeEventListener('touchend', end as EventListener)
    target?.removeEventListener('touchcancel', end as EventListener)
    target = undefined
  }
  const start = (e: TouchEvent) => {
    if (target) {
      // A second finger joining: let move see it.
      return
    }
    const t = e.touches[0]
    if (!t) return
    if (o.edge !== 0 && e.touches.length === 1 && atEdge(t.clientX, window.innerWidth, o.edge)) return
    x0 = t.clientX
    y0 = t.clientY
    axis = undefined
    dead = false
    pinch = undefined
    last = { x: x0, y: y0, t: performance.now(), vx: 0, vy: 0 }
    target = e.target ?? el
    target.addEventListener('touchmove', move as EventListener, { passive: false })
    target.addEventListener('touchend', end as EventListener)
    target.addEventListener('touchcancel', end as EventListener)
  }
  el.addEventListener('touchstart', start, { passive: true })
  return () => {
    el.removeEventListener('touchstart', start)
    stop()
  }
}

/** A value held inside limits, with a soft give past them (a third of the overshoot), as a phone's lists stretch. */
export function rubber(v: number, min: number, max: number): number {
  if (v < min) return min - (min - v) / 3
  if (v > max) return max + (v - max) / 3
  return v
}

/** A press held still: fires after `ms`, unless the finger moves or lifts first. Returns the handlers to spread on the element. */
export function longPress(fire: (el: HTMLElement, at: { x: number; y: number }) => void, ms = 450) {
  let timer: number | undefined
  let at = { x: 0, y: 0 }
  const clear = () => {
    window.clearTimeout(timer)
    timer = undefined
  }
  // The finger that held still then lifts, a moment later or many seconds later: that lift must not also count
  // as a tap. What opened is now on top of what was held (a menu's row may sit right under the finger), so the
  // tap would fall on that. So the click that follows the lift is swallowed, wherever it lands.
  const held = (el: HTMLElement) => {
    const swallow = (ev: Event) => {
      // The see-through switch put under the finger for the lift's tick (lib/haptics.ts) must get its tap.
      if ((ev.target as Element | null)?.closest?.('[data-haptic-lift]')) return
      ev.preventDefault()
      ev.stopPropagation()
    }
    const lifted = () => {
      for (const n of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) window.removeEventListener(n, lifted, true)
      window.addEventListener('click', swallow, { capture: true, once: true })
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 400)
    }
    for (const n of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) window.addEventListener(n, lifted, true)
    fire(el, at)
  }
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse') return
      const el = e.currentTarget
      at = { x: e.clientX, y: e.clientY }
      clear()
      timer = window.setTimeout(() => (timer = undefined, held(el)), ms)
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (timer && (Math.abs(e.clientX - at.x) > 8 || Math.abs(e.clientY - at.y) > 8)) clear()
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault()
      clear()
      fire(e.currentTarget, { x: e.clientX, y: e.clientY })
    },
  }
}
