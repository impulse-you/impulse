// The data the server put in the page (see src/web/boot.ts on the server): who is signed in and, on
// Settings, everything the page shows. The app starts with it, so nothing is asked for before the first draw.
import type { QueryClient } from '@tanstack/react-query'

/** Seeds the app's queries from the page. Each key is a query key. Safe to call when there is nothing. */
export function startFromPage(client: QueryClient) {
  const el = document.getElementById('boot')
  if (!el?.textContent) return
  try {
    const data = JSON.parse(el.textContent) as Record<string, unknown>
    for (const [key, value] of Object.entries(data)) client.setQueryData([key], value)
    ;(window as { __hadBoot?: boolean }).__hadBoot = true
  } catch {
    // A page without usable data just asks the server, as before.
  }
  el.remove()
}
