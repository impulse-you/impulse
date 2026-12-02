// Chat on a phone is pinned to what is visible: the part of the screen above the keyboard. The phone tells a
// page about that part through `visualViewport` (its height, and how far the phone has panned the page to
// show the field being typed in). The chat's frame is set to exactly that box on every change, straight on the
// element (no redraw of the conversation), and the page behind it is locked so nothing else can scroll or
// bounce. A conversation inside it keeps its newest message in place as the frame grows and shrinks, as
// WhatsApp does when the keyboard opens.
import { useEffect, useRef, useState, type RefObject } from 'react'

const PHONE = '(max-width: 639px)'
/** The iPhone keyboard's own pace, near enough: about a third of a second, fast at first and settling. */
const GLIDE = 'height 300ms cubic-bezier(0.22, 0.8, 0.26, 1)'
const KB = 'impulse:keyboard-height'
/** The keyboard's height last measured on this phone (between 150 and 600 px), or nothing. */
function recalled(): number | undefined {
  try {
    const n = Number(localStorage.getItem(KB))
    return n >= 150 && n <= 600 ? n : undefined
  } catch {
    return undefined
  }
}
function remember(h: number): void {
  if (h < 150 || h > 600) return
  try {
    if (Number(localStorage.getItem(KB)) !== Math.round(h)) localStorage.setItem(KB, String(Math.round(h)))
  } catch {
    /* measured again next time */
  }
}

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
    // Nothing set yet: the first size is set at once, so later changes have a height to glide from.
    let shown = -1
    /**
     * The frame's height, gliding when it changes by a keyboard's worth. Measured on the owner's iPhone
     * (2026-12-02): iOS reports the keyboard once, about 0.18 s after the field is tapped, already at its full
     * height, and reports it gone about 0.04 s after the field lets go, with nothing in between. Followed as
     * reported, the bar jumps; gliding at the keyboard's own pace, it rides with the keyboard as WhatsApp's does.
     */
    const size = (h: number) => {
      if (Math.abs(h - shown) < 1) return
      const big = shown >= 0 && Math.abs(h - shown) > 80
      el.style.transition = big ? GLIDE : 'none'
      el.style.height = `${h}px`
      shown = h
    }
    const setOpen = (now: boolean) => {
      if (now === open) return
      open = now
      setKeyboard(now)
    }
    const place = () => {
      // The tallest the visible area has been is the screen without a keyboard.
      if (vv.height > full) full = vv.height
      size(vv.height)
      el.style.transform = vv.offsetTop ? `translate3d(0, ${vv.offsetTop}px, 0)` : ''
      const now = vv.height < full - 120
      // The keyboard's height, remembered so the next opening can start moving at once.
      if (now) remember(full - vv.height)
      setOpen(now)
    }
    // A field tapped: start moving at once by the keyboard's height measured last time, instead of waiting for
    // the phone's report. The report then only confirms it (or corrects it, as for a hardware keyboard).
    const typing = (t: EventTarget | null) => t instanceof HTMLElement && el.contains(t) && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !/^(checkbox|radio|file|button|submit|range)$/.test((t as HTMLInputElement).type)))
    const coarse = window.matchMedia('(pointer: coarse)').matches
    const focusIn = (e: FocusEvent) => {
      const kb = recalled()
      if (!coarse || !kb || !typing(e.target) || open) return
      size(full - kb)
      setOpen(true)
    }
    // The field let go: glide back down with the keyboard, unless the cursor went straight to another field.
    let away: number | undefined
    const focusOut = (e: FocusEvent) => {
      if (!coarse || !typing(e.target)) return
      window.clearTimeout(away)
      away = window.setTimeout(() => {
        if (typing(document.activeElement)) return
        size(full)
        setOpen(false)
      }, 30)
    }
    Object.assign(el.style, { position: 'fixed', top: '0', left: '0', right: '0' })
    place()
    vv.addEventListener('resize', place)
    vv.addEventListener('scroll', place)
    window.addEventListener('orientationchange', place)
    document.addEventListener('focusin', focusIn)
    document.addEventListener('focusout', focusOut)
    return () => {
      window.clearTimeout(away)
      document.removeEventListener('focusin', focusIn)
      document.removeEventListener('focusout', focusOut)
      vv.removeEventListener('resize', place)
      vv.removeEventListener('scroll', place)
      window.removeEventListener('orientationchange', place)
      Object.assign(el.style, { position: '', top: '', left: '', right: '', height: '', transform: '', transition: '' })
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

/**
 * Pins the page itself on a phone, as the chat's frame does, so only the list inside it scrolls. A Home Screen
 * app on iOS 26 frosts the top of a page that can scroll or bounce as a whole (the band under the status bar,
 * WebKit 301994); a page that cannot is left clear, as the chat is.
 */
export function usePinnedPage(): void {
  useEffect(() => {
    if (!window.matchMedia(PHONE).matches) return
    const root = document.documentElement
    const body = document.body
    const before = { rootOverflow: root.style.overflow, overscroll: root.style.overscrollBehavior, bodyOverflow: body.style.overflow, bodyPosition: body.style.position, bodyInset: body.style.inset, bodyWidth: body.style.width }
    root.style.overflow = 'hidden'
    root.style.overscrollBehavior = 'none'
    body.style.overflow = 'hidden'
    body.style.position = 'fixed'
    body.style.inset = '0'
    body.style.width = '100%'
    return () => {
      root.style.overflow = before.rootOverflow
      root.style.overscrollBehavior = before.overscroll
      body.style.overflow = before.bodyOverflow
      body.style.position = before.bodyPosition
      body.style.inset = before.bodyInset
      body.style.width = before.bodyWidth
    }
  }, [])
}

/**
 * The colour behind the status bar while a page is open: the colour at the top of that page (a CSS variable read
 * off `el`), set as the page's theme colour and the document's background, and read again when the app turns
 * dark or light. An iPhone takes the bar's colour from the page; it kept the chat's wallpaper colour over the
 * white Chats list after moving from one to the other.
 */
export function useTopColour(el: RefObject<HTMLElement | null>, variable: string): void {
  useEffect(() => {
    const node = el.current
    if (!node) return
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (!meta) {
      meta = document.createElement('meta')
      meta.name = 'theme-color'
      document.head.append(meta)
    }
    const before = { meta: meta.content, root: document.documentElement.style.backgroundColor }
    const set = () => {
      const colour = getComputedStyle(node).getPropertyValue(variable).trim()
      if (!colour) return
      meta!.content = colour
      document.documentElement.style.backgroundColor = colour
    }
    set()
    // Light or dark changed (Settings, or the phone while on System): <html data-theme> changes with it.
    const watch = new MutationObserver(set)
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      watch.disconnect()
      document.documentElement.style.backgroundColor = before.root
      meta!.content = document.documentElement.dataset.theme === 'dark' ? '#111214' : before.meta === '#111214' ? '#fbfbfa' : before.meta
    }
  }, [el, variable])
}
