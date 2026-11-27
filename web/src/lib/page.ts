// What every page does when it opens: says which page it is in the tab's title (and to screen readers).
import { useEffect } from 'react'

/** Sets the tab title to "<page> · Impulse". */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · Impulse` : 'Impulse'
  }, [title])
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
