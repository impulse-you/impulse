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
  return choice === 'system' ? (media().matches || browserDarkens() ? 'dark' : 'light') : choice
}

/**
 * Whether the browser repaints pages dark itself. Samsung Internet in its dark mode does, and tells the page the phone
 * is light (the owner's phone, Samsung Internet 31, 2026-12-04), so System alone would stay light and be repainted.
 * A Chromium browser that repaints gives the page's own background colour (Canvas) as dark even for an element marked
 * light; otherwise it is white. index.html makes the same check before the first paint.
 */
export function browserDarkens(): boolean {
  try {
    const probe = document.createElement('div')
    probe.style.cssText = 'position:absolute;width:0;height:0;color-scheme:light;background-color:Canvas'
    document.documentElement.append(probe)
    const m = /\d+/.exec(getComputedStyle(probe).backgroundColor)
    probe.remove()
    return !!m && Number(m[0]) < 128
  } catch {
    return false
  }
}

function apply(): void {
  const t = resolvedTheme()
  const root = document.documentElement
  if (root.dataset.theme !== t) root.dataset.theme = t
  // The page's own colour for the bar; a Chat page sets its own top colour while it is open (lib/frame.ts).
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta && !root.style.backgroundColor) meta.content = PAPER[t]
  // The tag a browser's own dark mode reads (Samsung Internet's does, not the stylesheet): exactly what is drawn, so
  // it never repaints the light theme dark (the owner's Android phone, 2026-12-04).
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

