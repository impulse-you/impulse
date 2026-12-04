// Light or dark for the whole app: the phone's setting by default, or a choice made in Settings, kept on this
// device as WhatsApp keeps its theme per phone. index.html applies it before the first paint; this keeps it
// applied when the choice or the phone's setting changes. Every dark style keys off <html data-theme>.
import { useSyncExternalStore } from 'react'
import { habits } from '@/lib/habits'
import { runningAsApp } from '@/lib/install'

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
  if (!root.style.backgroundColor) paintBar()
  listeners.forEach((l) => l())
}

/**
 * The colour drawn behind the status bar. index.html has one theme-color tag for light and one for dark, because an
 * iPhone picks between them itself when the phone switches, where it keeps a single tag's colour from launch. The tag
 * for the theme in force takes `colour` (a page's own, such as a chat's); the other keeps its theme's paper. A choice
 * made in Settings overrides the phone, so both tags then carry the colour.
 */
// A page's own colour per theme, kept while it is open, so switching back and forth keeps both tags on it.
let seen: Partial<Record<'light' | 'dark', string>> = {}

export function paintBar(colour?: string | { light: string; dark: string }): void {
  const choice = themeChoice()
  const t = resolvedTheme(choice)
  if (typeof colour === 'object') (seen = { ...colour }), (colour = colour[t])
  else if (colour) seen[t] = colour
  else seen = {}
  let tags = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')]
  if (!tags.length) {
    const m = document.createElement('meta')
    m.name = 'theme-color'
    document.head.append(m)
    tags = [m]
  }
  for (const m of tags) {
    const own: 'light' | 'dark' = m.media.includes('dark') ? 'dark' : m.media.includes('light') ? 'light' : t
    const content = choice !== 'system' || own === t ? (colour ?? PAPER[t]) : (seen[own] ?? PAPER[own])
    if (m.content === content) continue
    // A new tag in place of the old: an iPhone overlooks a changed colour on a tag it already read, so a fresh one is
    // its best chance of noticing (unconfirmed on a phone; the launch colours in index.html are what is certain).
    const fresh = m.cloneNode() as HTMLMetaElement
    fresh.content = content
    m.replaceWith(fresh)
  }
}

export function setThemeChoice(choice: ThemeChoice): void {
  const was = resolvedTheme()
  try {
    if (choice === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, choice)
  } catch {
    /* applies for this visit */
  }
  apply()
  // An iPhone's Home Screen app takes the colour behind its status bar only as the page loads: a change made here
  // would leave the strip in the old theme (the owner, 2026-12-04). So a choice that turns light into dark, or back,
  // loads the page again, where it is, and index.html starts the strip in the new colour. A switch of the phone's own
  // appearance needs none of this: the light and dark tags in index.html follow it.
  if (resolvedTheme() !== was && runningAsApp() && habits() === 'ios') window.setTimeout(() => window.location.reload(), 150)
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
