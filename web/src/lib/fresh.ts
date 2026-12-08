// Keeping an open page on the latest build.
//
// A page left open in a tab, and above all Impulse opened from the home screen, is not loaded again for days:
// the phone brings it back from memory as it was. It then runs an old build after a new one has gone out (an
// iPhone showed a section where it had been a day earlier). So when the page comes back into view it asks
// the server which build is current, and loads the new one if it is behind.
//
// It never reloads under someone's hands: not while a popup is open or a field has focus or holds something
// typed. Then it simply waits for the next time the page comes into view.

import { dropPhoneCopy } from './phonecopy.ts'

const mine = () => document.querySelector<HTMLMetaElement>('meta[name="impulse-build"]')?.content || undefined

/** True when nobody is in the middle of something a reload would throw away. */
export function safeToReload(doc: Document = document): boolean {
  if (doc.querySelector('[role="dialog"], [role="alertdialog"]')) return false
  const active = doc.activeElement
  if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return false
  if (active instanceof HTMLElement && active.isContentEditable) return false
  // Something typed and not yet saved.
  for (const el of doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea')) if (el.value && el.value !== el.defaultValue) return false
  return true
}

let lastAsked = 0
let reloading = false
/** `reload` loads the page again: by default where it is, and in the app the chat goes back over its list (main.tsx). */
export async function refreshIfBehind(ask: () => Promise<string | null | undefined> = current, now = Date.now(), reload: () => void = () => location.reload()): Promise<boolean> {
  const build = mine()
  // Asked at most once a minute; a page with no build on it (a local development page) is left alone.
  if (!build || reloading || now - lastAsked < 60_000) return false
  lastAsked = now
  const latest = await ask().catch(() => undefined)
  if (!latest || latest === build || !safeToReload()) return false
  reloading = true
  // The start kept on the phone is of the old build: a reload answered from it would bring that build straight back.
  await dropPhoneCopy()
  reload()
  return true
}

async function current(): Promise<string | null> {
  const r = await fetch('/api/version', { cache: 'no-store', credentials: 'same-origin' })
  return r.ok ? ((await r.json()) as { build: string | null }).build : null
}

/**
 * Starts watching: each time the page comes back into view, when it is shown again from the phone's memory, and
 * when its window is clicked back into. The last is for a laptop, where a browser window beside another window
 * never leaves view, so it would otherwise stay on the build it was opened with.
 */
export function keepFresh(reload?: () => void): () => void {
  const check = () => void refreshIfBehind(current, Date.now(), reload)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check() })
  window.addEventListener('focus', check)
  window.addEventListener('pageshow', (e) => { if (e.persisted) check() })
  return check
}
