// Light or dark for the whole app: the phone's setting by default, or a choice made in Settings, kept on this
// device as WhatsApp keeps its theme per phone. index.html applies it before the first paint; this keeps it
// applied when the choice or the phone's setting changes. Every dark style keys off <html data-theme>.
import { useSyncExternalStore } from 'react'

export type ThemeChoice = 'system' | 'light' | 'dark'
const KEY = 'impulse:theme'
const PAPER = { light: '#fbfbfa', dark: '#111214' }
const listeners = new Set<() => void>()
const media = () => window.matchMedia('(prefers-color-scheme: dark)')

export function themeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : 'system'
  } catch {
    return 'system'
  }
}

/** Light or dark, as the choice and the phone's setting make it now. */
export function resolvedTheme(choice: ThemeChoice = themeChoice()): 'light' | 'dark' {
  return choice === 'system' ? (media().matches ? 'dark' : 'light') : choice
}

function apply(): void {
  const t = resolvedTheme()
  const root = document.documentElement
  if (root.dataset.theme !== t) root.dataset.theme = t
  // The page's own colour for the bar; a Chat page sets its own top colour while it is open (lib/frame.ts).
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta && !root.style.backgroundColor) meta.content = PAPER[t]
  // The standard tag says exactly what is drawn, so a browser that honours it (Chrome's own dark mode does) never
  // repaints the light theme. Samsung Internet's forced dark mode, on by default, honours nothing a page says and tells
  // it the phone is light; only the person turning it off gives Impulse the phone's real setting (Samsung, 2026-03).
  const scheme = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
  const want = t === 'dark' ? 'dark' : 'only light'
  if (scheme && scheme.content !== want) scheme.content = want
  listeners.forEach((l) => l())
}

export function setThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, choice)
  } catch {
    /* applies for this visit */
  }
  apply()
}

/** Keeps the theme applied: follows the phone while the choice is System, and other tabs' changes. */
export function startTheme(): void {
  apply()
  media().addEventListener('change', apply)
  window.addEventListener('storage', (e) => e.key === KEY && apply())
  // A browser's own dark mode can change while the app is away, and says nothing when it does.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && apply())
}

const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

/** The choice and what it makes the app now, kept current. */
export function useTheme(): { choice: ThemeChoice; theme: 'light' | 'dark' } {
  const choice = useSyncExternalStore(subscribe, themeChoice, () => 'system' as ThemeChoice)
  const theme = useSyncExternalStore(subscribe, () => resolvedTheme(), () => 'light' as const)
  return { choice, theme }
}

