// What every page does when it opens: says which page it is in the tab's title (and to screen readers).
import { useEffect } from 'react'

let base = 'Impulse'
let unread = 0
const apply = () => {
  if (typeof document !== 'undefined') document.title = unread ? `(${unread}) ${base}` : base
}

/** Sets the tab title to "<page> · Impulse", after the unread count when there is one. Nothing when undefined. */
export function useTitle(title: string | undefined) {
  useEffect(() => {
    if (title === undefined) return
    base = title ? `${title} · Impulse` : 'Impulse'
    apply()
  }, [title])
}

/**
 * The unread count before the tab's title on a computer, as WhatsApp Web shows "(3)": a browser tab has no icon
 * badge of its own (issue #242).
 */
export function setTitleCount(n: number) {
  unread = n
  apply()
}

/**
 * After moving between pages inside the app, puts focus on the new page's heading, so a screen reader reads
 * where it has arrived and the keyboard starts at the top of the content, as it would after a real page load.
 */
export function focusHeading() {
  // The heading is there on the next frame, once the new page has drawn.
  requestAnimationFrame(() => {
    const h = document.querySelector<HTMLElement>('main h1, h1')
    if (!h) return
    h.setAttribute('tabindex', '-1')
    h.focus({ preventScroll: true })
    window.scrollTo(0, 0)
  })
}
