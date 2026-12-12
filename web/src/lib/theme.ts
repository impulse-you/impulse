// Light or dark for the whole app: the phone's setting by default, or a choice made in Settings, kept on this
// device as WhatsApp keeps its theme per phone. index.html applies it before the first paint; this keeps it
// applied when the choice or the phone's setting changes. Every dark style keys off <html data-theme>.
import { DARK, LIGHT } from '../../../shared/tokens.ts'
import { useSyncExternalStore } from 'react'

export type ThemeChoice = 'system' | 'light' | 'dark'
const KEY = 'impulse:theme'
const PAPER = { light: LIGHT.paper, dark: DARK.paper }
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

/** Light or dark, as the choice and the phone's setting make it now. */
export function resolvedTheme(choice: ThemeChoice = themeChoice()): 'light' | 'dark' {
  return choice === 'system' ? (media().matches ? 'dark' : 'light') : choice
}

/** An iPhone or iPad, whose Safari colours its bars from the page (showEdgeBarsAgain). */
export const nudgesBars = (ua = typeof navigator === 'undefined' ? '' : navigator.userAgent) => /\b(iPhone|iPad|iPod)\b/.test(ua)

/**
 * Has Safari read the colour of its top and bottom bars again. Safari 26 on an iPhone takes it from a bar fixed at the
 * page's edge (the header and the tab bar, marked data-edge-bar), and reads it only when such a bar appears, not when
 * its colour changes: switched to light, the bars stayed as dark as at the first draw (owner's recording,
 * 2026-12-08). So the edge bars are taken away for a frame and put back as they were, which it reads as new.
 */
export function showEdgeBarsAgain(doc: Pick<Document, 'querySelectorAll'> = document, frame: (f: () => void) => void = requestAnimationFrame): void {
  const bars = [...doc.querySelectorAll<HTMLElement>('[data-edge-bar]')]
  const was = bars.map((b) => b.style.display)
  bars.forEach((b) => (b.style.display = 'none'))
  frame(() => frame(() => bars.forEach((b, i) => (b.style.display = was[i]!))))
}

function apply(): void {
  const t = resolvedTheme()
  const root = document.documentElement
  const changed = !!root.dataset.theme && root.dataset.theme !== t
  if (root.dataset.theme !== t) root.dataset.theme = t
  if (changed && nudgesBars()) showEdgeBarsAgain()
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
