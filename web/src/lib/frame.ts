// Chat on a phone is pinned to what is visible: the part of the screen above the keyboard. The phone tells a
// page about that part through `visualViewport` (its height, and how far the phone has panned the page to
// show the field being typed in). The chat's frame is set to exactly that box on every change, straight on the
// element (no redraw of the conversation), and the page behind it is locked so nothing else can scroll or
// bounce. A conversation inside it keeps its newest message in place as the frame grows and shrinks, as
// WhatsApp does when the keyboard opens.
import { useEffect, useRef, useState, type RefObject } from 'react'

const PHONE = '(max-width: 639px)'

/** Pins `frame` to the visible area on a phone. Answers whether the keyboard is open. */
export function useVisibleFrame(frame: RefObject<HTMLElement | null>): boolean {
  const [keyboard, setKeyboard] = useState(false)
  useEffect(() => {
    const el = frame.current
    const vv = window.visualViewport
    if (!el || !vv || !window.matchMedia(PHONE).matches) return
    const root = document.documentElement
    const body = document.body
    const before = { rootOverflow: root.style.overflow, bodyOverflow: body.style.overflow, bodyPosition: body.style.position, bodyInset: body.style.inset, bodyWidth: body.style.width, overscroll: root.style.overscrollBehavior }
    // The page itself never scrolls while Chat is open: only the conversation does.
    root.style.overflow = 'hidden'
    root.style.overscrollBehavior = 'none'
    body.style.overflow = 'hidden'
    body.style.position = 'fixed'
    body.style.inset = '0'
    body.style.width = '100%'
    let full = Math.max(window.innerHeight, vv.height)
    let open = false
    const place = () => {
      // The tallest the visible area has been is the screen without a keyboard.
      if (vv.height > full) full = vv.height
      el.style.height = `${vv.height}px`
      el.style.transform = vv.offsetTop ? `translate3d(0, ${vv.offsetTop}px, 0)` : ''
      const now = vv.height < full - 120
      if (now !== open) {
        open = now
        setKeyboard(now)
      }
    }
    Object.assign(el.style, { position: 'fixed', top: '0', left: '0', right: '0' })
    place()
    vv.addEventListener('resize', place)
    vv.addEventListener('scroll', place)
    window.addEventListener('orientationchange', place)
    return () => {
      vv.removeEventListener('resize', place)
      vv.removeEventListener('scroll', place)
      window.removeEventListener('orientationchange', place)
      Object.assign(el.style, { position: '', top: '', left: '', right: '', height: '', transform: '' })
      root.style.overflow = before.rootOverflow
      root.style.overscrollBehavior = before.overscroll
      body.style.overflow = before.bodyOverflow
      body.style.position = before.bodyPosition
      body.style.inset = before.bodyInset
      body.style.width = before.bodyWidth
    }
  }, [frame])
  return keyboard
}

/**
 * Keeps a conversation's place from its bottom while its box changes size (the keyboard opening, the reply
 * bar appearing, the field growing): whatever was at the bottom stays at the bottom.
 */
export function useBottomAnchor(scroller: RefObject<HTMLElement | null>): void {
  const fromBottom = useRef(0)
  useEffect(() => {
    const s = scroller.current
    if (!s || typeof ResizeObserver === 'undefined') return
    let height = s.clientHeight
    const note = () => {
      // A scroll the browser made itself because the box just changed size is not the person's: the place
      // they were at is still the one to keep.
      if (s.clientHeight !== height) return
      fromBottom.current = s.scrollHeight - s.scrollTop - s.clientHeight
    }
    note()
    s.addEventListener('scroll', note, { passive: true })
    const ro = new ResizeObserver(() => {
      if (s.clientHeight === height) return
      height = s.clientHeight
      s.scrollTop = s.scrollHeight - s.clientHeight - fromBottom.current
    })
    ro.observe(s)
    return () => {
      s.removeEventListener('scroll', note)
      ro.disconnect()
    }
  }, [scroller])
}

/**
 * The date over the conversation, as WhatsApp shows it: a day's label that has left its own place and is
 * floating at the top is seen only while the conversation is being scrolled, and fades a second after it stops.
 * A label still in its own place, between two days, is always seen. (The fade is in styles.css.)
 */
export function useFloatingDates(scroller: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const s = scroller.current
    if (!s) return
    let frame = 0
    let idle = 0
    const mark = () => {
      frame = 0
      const top = s.getBoundingClientRect().top
      for (const label of s.querySelectorAll<HTMLElement>('[data-day]')) {
        const section = label.parentElement
        if (!section) continue
        // Floating once its day's own beginning has gone above the top of what is shown.
        label.toggleAttribute('data-floating', section.getBoundingClientRect().top < top - 4)
      }
    }
    const onScroll = () => {
      s.setAttribute('data-scrolling', '')
      window.clearTimeout(idle)
      idle = window.setTimeout(() => s.removeAttribute('data-scrolling'), 1000)
      if (!frame) frame = requestAnimationFrame(mark)
    }
    mark()
    // Days arrive after the first draw, and more as older messages load.
    const seen = new MutationObserver(() => !frame && (frame = requestAnimationFrame(mark)))
    seen.observe(s, { childList: true, subtree: true })
    s.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      s.removeEventListener('scroll', onScroll)
      seen.disconnect()
      window.clearTimeout(idle)
      cancelAnimationFrame(frame)
    }
  }, [scroller])
}
