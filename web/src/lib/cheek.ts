// A call's screen at the ear (components/call-sheet.tsx). The cheek touches the screen there. WhatsApp's screen goes
// off by the proximity sensor, which a web page cannot read, and a dark screen of Impulse's own needed a finger held on
// it to come back (the owner, 2026-12-05: "Can't it be automatic?"). So the screen stays on and its buttons answer
// only a fingertip's quick tap: one finger, a fingertip's width, lifted within half a second without sliding. A
// cheek's touch is wide, long or moving, and is ignored. Nothing to do on lowering the phone.
import { useEffect, useRef, type RefObject } from 'react'

/** The widest a fingertip reads (a touch's radius, in points), the longest a tap lasts, and the furthest it slides. */
export const TAP = { wide: 40, held: 500, moved: 16 }

export function useCheekProof(ref: RefObject<HTMLElement | null>, on: boolean, log?: (body: object) => void): void {
  const say = useRef(log)
  say.current = log
  const said = useRef(-Infinity)
  useEffect(() => {
    const el = ref.current
    if (!el || !on) return
    let clean = false
    let from: { x: number; y: number; at: number; wide: number } | undefined
    const down = (e: TouchEvent) => {
      const t = e.touches[0] as (Touch & { radiusX?: number; radiusY?: number }) | undefined
      from = t && e.touches.length === 1 ? { x: t.clientX, y: t.clientY, at: performance.now(), wide: Math.max(t.radiusX || 0, t.radiusY || 0) } : undefined
      clean = false
    }
    const up = (e: TouchEvent) => {
      const t = e.changedTouches[0]
      const held = from ? performance.now() - from.at : 0
      const moved = from && t ? Math.hypot(t.clientX - from.x, t.clientY - from.y) : 0
      clean = !!from && !!t && e.touches.length === 0 && from.wide <= TAP.wide && held < TAP.held && moved < TAP.moved
      // No click comes of a touch that was not a fingertip's tap; the owner's phone notes why, now and then.
      if (!clean && e.cancelable) e.preventDefault()
      if (!clean && performance.now() - said.current > 2000) {
        said.current = performance.now()
        say.current?.({ call: 'touch-ignored', single: !!from, wide: Math.round((from?.wide ?? 0) * 10) / 10, held: Math.round(held), moved: Math.round(moved) })
      }
      from = undefined
    }
    const cancel = () => (from = undefined)
    // Before React hears it (its listener is at the page's root): a click not from a clean tap goes no further. One
    // from the keyboard or VoiceOver (no pointer, detail 0) is always let through.
    const click = (e: MouseEvent) => {
      if (e.detail !== 0 && !clean) (e.preventDefault(), e.stopPropagation())
      clean = false
    }
    el.addEventListener('touchstart', down, { passive: true })
    el.addEventListener('touchend', up, { passive: false })
    el.addEventListener('touchcancel', cancel)
    el.addEventListener('click', click, true)
    return () => {
      el.removeEventListener('touchstart', down)
      el.removeEventListener('touchend', up)
      el.removeEventListener('touchcancel', cancel)
      el.removeEventListener('click', click, true)
    }
  }, [ref, on])
}
