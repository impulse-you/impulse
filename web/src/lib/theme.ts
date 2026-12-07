// Light or dark for the whole app: the phone's setting by default, or a choice made in Settings, kept on this
// device as WhatsApp keeps its theme per phone. index.html applies it before the first paint; this keeps it
// applied when the choice or the phone's setting changes. Every dark style keys off <html data-theme>.
import { useSyncExternalStore } from 'react'

export type ThemeChoice = 'system' | 'light' | 'dark'
const KEY = 'impulse:theme'
const PAPER = { light: '#fbfbfa', dark: '#111214' }
const listeners = new Set<() => void>()
const media = () => window.matchMedia('(prefers-color-scheme: dark)')
/** The choice made on this visit where the device would not keep it (private browsing): it applies until a reload. */
let visit: ThemeChoice | undefined

export function themeChoice(): ThemeChoice {
  if (visit) return visit
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : 'system'
  } catch {
    return 'system'
  }
}

/**
 * Whether this is the app installed from Samsung Internet. Its forced dark mode repaints a light page dark on its
 * own, ignoring everything a page says, and tells the page the phone is light, so a light theme there comes out
 * mangled. A page that is already dark leaves it little to change, so there the app is always dark (owner,
 * 2026-12-07). index.html makes the same test before the first paint.
 */
export function samsungApp(): boolean {
  return /SamsungBrowser\//.test(navigator.userAgent) && window.matchMedia('(display-mode: standalone)').matches
}

/** Light or dark, as the choice and the phone's setting make it now. */
export function resolvedTheme(choice: ThemeChoice = themeChoice()): 'light' | 'dark' {
  if (samsungApp()) return 'dark'
  return choice === 'system' ? (media().matches ? 'dark' : 'light') : choice
}

function apply(): void {
  const t = resolvedTheme()
  const root = document.documentElement
  if (root.dataset.theme !== t) root.dataset.theme = t
  // The page's own colour for the bar; a Chat page sets its own top colour while it is open (lib/frame.ts).
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta && !root.style.backgroundColor) meta.content = PAPER[t]
  listeners.forEach((l) => l())
}

export function setThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, choice)
    visit = undefined
  } catch {
    // Kept in memory, so apply() reads it back: storage that refuses the write would give System instead.
    visit = choice
  }
  apply()
}

/** Keeps the theme applied: follows the phone while the choice is System, and other tabs' changes. */
export function startTheme(): void {
  apply()
  media().addEventListener('change', apply)
  window.addEventListener('storage', (e) => e.key === KEY && apply())
}

const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

/** The choice and what it makes the app now, kept current. */
export function useTheme(): { choice: ThemeChoice; theme: 'light' | 'dark' } {
  const choice = useSyncExternalStore(subscribe, themeChoice, () => 'system' as ThemeChoice)
  const theme = useSyncExternalStore(subscribe, () => resolvedTheme(), () => 'light' as const)
  return { choice, theme }
}
