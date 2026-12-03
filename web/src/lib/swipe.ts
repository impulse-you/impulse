// Swipe a message to the right to reply, as in WhatsApp: the bubble follows the finger (more slowly past the
// point where the reply is armed), a round reply arrow grows in at its left, the phone ticks once when it is
// armed, and on letting go the bubble springs back and the reply opens. A swipe that is more up-and-down than
// sideways is left to the conversation's own scrolling.
//
// One set of listeners on the conversation serves every message in it: a row opts in with `data-swipe="<id>"`.
import { useEffect, useRef, type RefObject } from 'react'
import { holdBuzzArm, holdBuzzDisarm, tick } from './haptics.ts'

/** How far the finger travels before a reply is armed, and the furthest a bubble follows. */
export const ARM = 56
/** On an iPhone's switch (lib/switch-scroll.ts) a shorter swipe arms it: the owner wanted even a little swipe to reply. */
export const ARM_SWITCH = 32
/** Touches starting this close to the left edge belong to the phone's swipe back (Telegram Web K keeps 30 px). */
export const EDGE = 30
const MAX = 96

/** How far the bubble moves for a finger that moved `dx`: with it up to the arming point, a third as fast after. */
export const follow = (dx: number): number => (dx <= 0 ? 0 : dx <= ARM ? dx : Math.min(MAX, ARM + (dx - ARM) / 3))

const ARROW = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11"/></svg>'

export function useSwipeToReply(scroller: RefObject<HTMLElement | null>, onReply: (id: string) => void): void {
  const cb = useRef(onReply)
  cb.current = onReply
  useEffect(() => {
    const s = scroller.current
    if (!s) return
    let row: HTMLElement | undefined
    let icon: HTMLElement | undefined
    let x0 = 0
    let y0 = 0
    let locked = false
    let armed = false
    let moved = 0

    const start = (e: TouchEvent) => {
      if (e.touches.length !== 1) return void end(true)
      const hit = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-swipe]')
      // Held anywhere on a message, an iPhone buzzes (lib/haptics.ts), the voice note's bar and a video included.
      if (hit && e.touches[0]!.clientX >= EDGE) holdBuzzArm(e.touches[0]!.clientX, e.touches[0]!.clientY)
      // A slider (the voice note's bar) keeps its own drag. The switch over a message on an iPhone is the swipe's
      // own (lib/switch-scroll.ts).
      if (!hit || (e.target as HTMLElement).closest('[role=slider], input:not([data-swipe-switch]), textarea, video')) return
      // A touch that starts at the left edge is the phone's own swipe back (iOS's edge swipe), never a reply.
      if (e.touches[0]!.clientX < EDGE) return
      row = hit
      x0 = e.touches[0]!.clientX
      y0 = e.touches[0]!.clientY
      locked = false
      armed = false
      moved = 0
    }
    const move = (e: TouchEvent) => {
      if (!row) return
      const t = e.touches[0]!
      const dx = t.clientX - x0
      const dy = t.clientY - y0
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) holdBuzzDisarm()
      if (!locked) {
        // Up-and-down first: it is a scroll. Leave it alone.
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) return void (row = undefined)
        if (dx < 10 || dx < Math.abs(dy) * 1.5) return
        locked = true
        row.style.transition = 'none'
        row.style.willChange = 'transform'
        icon = document.createElement('span')
        icon.innerHTML = ARROW
        Object.assign(icon.style, { position: 'absolute', left: '10px', top: '50%', width: '30px', height: '30px', marginTop: '-15px', borderRadius: '9999px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', background: 'rgb(11 20 26 / 0.35)', opacity: '0', transform: 'scale(0.4)', pointerEvents: 'none', zIndex: '1' })
        const holder = row.parentElement
        if (holder) {
          if (getComputedStyle(holder).position === 'static') holder.style.position = 'relative'
          holder.insertBefore(icon, row)
        }
        // The message's own press-and-hold must not fire in the middle of a swipe.
        row.dispatchEvent(new CustomEvent('swipestart', { bubbles: true }))
      }
      // Ours now: the conversation must not scroll under a sideways swipe. Not on an iPhone's switch: the phone
      // does not scroll a touch on it anyway, and stopping the move would stop the switch, and its buzz.
      if (e.cancelable && !(e.target as HTMLElement | null)?.matches?.('input[data-swipe-switch]')) e.preventDefault()
      moved = follow(dx)
      row.style.transform = `translate3d(${moved}px, 0, 0)`
      const onSwitch = !!(e.target as HTMLElement | null)?.matches?.('input[data-swipe-switch]')
      const p = Math.min(1, moved / (onSwitch ? ARM_SWITCH : ARM))
      if (icon) {
        icon.style.opacity = String(p)
        icon.style.transform = `scale(${0.4 + 0.6 * p})`
      }
      // On an iPhone's switch the reply is armed by the same thing as the buzz (lib/switch-scroll.ts): far enough,
      // and the phone following the switch. A quick flick that the phone would not buzz for does not reply either.
      // Once it has buzzed the reply stays armed to the lift, wherever the finger drifts back to.
      const sw = e.target as HTMLElement | null
      const now = sw?.matches?.('input[data-swipe-switch]') ? sw.dataset.swipeOn === '1' : moved >= ARM
      if (now && !armed) {
        // Android ticks as the reply arms, as WhatsApp does. An iPhone ticks only for a real tap on a switch, and a
        // swipe is no tap: tried on the owner's iPhone (2026-12-03), a switch flipped from code never ticks.
        tick(20)
        if (icon) icon.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 180, easing: 'ease-out' })
      }
      armed = now
    }
    const end = (cancel = false) => {
      holdBuzzDisarm()
      const r = row
      const i = icon
      // A short, quick swipe on an iPhone's switch is armed at its lift (lib/switch-scroll.ts, which runs first).
      const fire = !cancel && locked && (armed || row?.querySelector<HTMLElement>('input[data-swipe-switch]')?.dataset.swipeOn === '1')
      row = undefined
      icon = undefined
      if (!r || !locked) return
      const id = r.dataset.swipe
      // Back to its place with a little spring, as WhatsApp lets go of it.
      r.style.transition = 'transform 260ms cubic-bezier(0.2, 0.9, 0.3, 1.15)'
      r.style.transform = ''
      if (i) {
        i.style.transition = 'opacity 160ms ease-out, transform 160ms ease-out'
        i.style.opacity = '0'
        i.style.transform = 'scale(0.4)'
      }
      window.setTimeout(() => {
        r.style.transition = ''
        r.style.willChange = ''
        i?.remove()
      }, 280)
      // Inside the touch that ended the swipe, so the composer may take focus and the keyboard open.
      if (fire && id) cb.current(id)
    }
    const up = () => end(false)
    const cancel = () => end(true)
    // The message was held until its menu opened: this touch is done as a swipe. The see-through text stays for the
    // iPhone's buzz, which may come a moment after the menu.
    const held = () => {
      if (row && !locked) row = undefined
    }
    s.addEventListener('touchstart', start, { passive: true })
    s.addEventListener('touchmove', move, { passive: false })
    s.addEventListener('touchend', up)
    s.addEventListener('touchcancel', cancel)
    s.addEventListener('holdstart', held)
    return () => {
      s.removeEventListener('holdstart', held)
      s.removeEventListener('touchstart', start)
      s.removeEventListener('touchmove', move)
      s.removeEventListener('touchend', up)
      s.removeEventListener('touchcancel', cancel)
    }
  }, [scroller])
}
