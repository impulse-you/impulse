// The data the server put in the page (see src/web/boot.ts on the server): who is signed in and, on
// Settings, everything the page shows. The app starts with it, so nothing is asked for before the first draw.
import type { QueryClient } from '@tanstack/react-query'

/** What the page said about who is looking at it. Cleared the moment someone signs in. */
export const visitor = { signedOut: false }

/** Seeds the app's queries from the page. Each key is a query key. Safe to call when there is nothing. */
export function startFromPage(client: QueryClient) {
  const el = document.getElementById('boot')
  if (!el?.textContent) return
  try {
    const data = JSON.parse(el.textContent) as Record<string, unknown>
    // When the server made the page. A page kept on the phone (web/public/sw.js) may be days old: its data counts as
    // made then, so each query is asked again at once and the list changes to the server's as it comes.
    const said = Number(el.getAttribute('data-at'))
    const updatedAt = Number.isFinite(said) && said > 0 ? Math.min(said, Date.now()) : Date.now()
    for (const [key, value] of Object.entries(data)) {
      // "Nobody is signed in" is an answer too: the app need not ask the server to hear it again.
      if (key === 'me' && value === null) visitor.signedOut = true
      else client.setQueryData([key], value, { updatedAt })
    }
    ;(window as { __bootAt?: number }).__bootAt = updatedAt
    ;(window as { __hadBoot?: boolean }).__hadBoot = true
  } catch {
    // A page without usable data just asks the server, as before.
  }
  el.remove()
}
