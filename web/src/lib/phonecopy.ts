// The copy of the app's start kept on the phone by the service worker (web/public/sw.js), so the installed app draws
// its list at once instead of waiting for the server (owner, 2026-12-08). The app drops it before any reload for a
// new build: a reload answered from the phone would bring back the old build it is leaving.
import type { QueryClient } from '@tanstack/react-query'

/** The cache the worker keeps the start's pages in. The worker names it the same (tests/sw-start.test.ts). */
export const PHONE_PAGES = 'impulse-pages-v1'

/**
 * Starts the worker that keeps the start on the phone, for someone signed in, once the page is up: registering it
 * never holds back the first draw. The same worker shows notifications (lib/push.ts registers the same file).
 */
export function keepStartOnPhone(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const go = () => void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {})
  if (document.readyState === 'complete') setTimeout(go, 1000)
  else window.addEventListener('load', () => setTimeout(go, 1000), { once: true })
}

/** Drops the kept pages; never fails, and never waits more than a moment. */
export function dropPhoneCopy(): Promise<void> {
  if (typeof caches === 'undefined') return Promise.resolve()
  return Promise.race([caches.delete(PHONE_PAGES).then(() => undefined, () => undefined), new Promise<void>((r) => setTimeout(r, 500))])
}

/** A page older than this came from the phone: one straight from the server is read within a second or two of being made. */
export const KEPT_AFTER_MS = 5000
/** The longest a first tap waits for the server's list, and the longest the list is waited for at all. */
export const TAP_WAIT_MS = 800
const SETTLE_MS = 3000

let settling: Promise<void> | undefined
/**
 * At a start drawn from the phone, the list on screen is last time's until the server's arrives, a moment later. An
 * iPhone pictures the list as a chat opens over it, for the swipe back: opened from last time's list, the picture
 * would be out of date and the list would change under the person's finger as the swipe ended (the flash the owner
 * saw, 2026-12-05). So until the server's list is in (three seconds at most), a tap on a row waits for it
 * (listSettling, chat/row.tsx).
 */
export function watchKeptList(client: QueryClient, bootAt: number, now = Date.now()): void {
  if (bootAt > now - KEPT_AFTER_MS) return
  // Everything the page brought is asked for again as it is shown, however recent, so the wait below always ends.
  void client.invalidateQueries()
  settling = new Promise<void>((resolve) => {
    let un = () => {}
    const done = () => {
      un()
      clearTimeout(cap)
      settling = undefined
      resolve()
    }
    const cap = setTimeout(done, SETTLE_MS)
    un = client.getQueryCache().subscribe(() => {
      const s = client.getQueryState(['chats'])
      if (s && s.fetchStatus === 'idle' && (s.dataUpdatedAt > bootAt || s.errorUpdatedAt > bootAt)) done()
    })
  })
}

/** While a start's list from the phone waits for the server's: a promise that ends when it is in. */
export const listSettling = (): Promise<void> | undefined => settling
