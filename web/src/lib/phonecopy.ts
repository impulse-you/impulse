// The copy of the app's start kept on the phone by the service worker (web/public/sw.js), so the installed app draws
// its list at once instead of waiting for the server (owner, 2026-12-08). The app drops it before any reload for a
// new build: a reload answered from the phone would bring back the old build it is leaving.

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
