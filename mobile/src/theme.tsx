// Impulse's look in the app: ink on paper, Geist for the interface, Newsreader for headings, in light and dark.
// The colours are the web client's (shared/tokens.ts). Which of the two is shown follows the phone unless the
// person chose one in Settings (System, Light, Dark), and the choice is kept on the phone, as the web keeps its own.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useColorScheme } from 'react-native'
import * as SystemUI from 'expo-system-ui'
import { DARK, LIGHT, type Palette } from '@shared/tokens'
import { kept } from './lib/store'

/** The font files loaded at start (app/_layout.tsx), by the names styles use. */
export const F = {
  sans: 'Geist_400Regular',
  medium: 'Geist_500Medium',
  semi: 'Geist_600SemiBold',
  serif: 'Newsreader_400Regular',
  serifMedium: 'Newsreader_500Medium',
} as const

export type ThemeChoice = 'system' | 'light' | 'dark'
const KEY = 'theme'

export interface Theme {
  c: Palette
  dark: boolean
  choice: ThemeChoice
  setChoice: (c: ThemeChoice) => void
}

const Ctx = createContext<Theme>({ c: LIGHT, dark: false, choice: 'system', setChoice: () => undefined })

export function ThemeProvider({ children }: { children: ReactNode }) {
  const phone = useColorScheme()
  const [choice, set] = useState<ThemeChoice>('system')
  useEffect(() => {
    void kept.get<ThemeChoice>(KEY).then((c) => (c === 'light' || c === 'dark' ? set(c) : undefined))
  }, [])
  const setChoice = useCallback((c: ThemeChoice) => {
    set(c)
    void (c === 'system' ? kept.remove(KEY) : kept.set(KEY, c))
  }, [])
  const dark = choice === 'system' ? phone === 'dark' : choice === 'dark'
  const c = dark ? DARK : LIGHT
  // The window behind every screen, so nothing white shows through in dark while a screen slides in.
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(c.paper).catch(() => undefined)
  }, [c.paper])
  const value = useMemo(() => ({ c, dark, choice, setChoice }), [c, dark, choice, setChoice])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useTheme = () => useContext(Ctx)

/** The hairline ring and soft shadow of a card or a round button on the paper. */
export function ring(c: Palette, dark: boolean) {
  return dark
    ? { borderWidth: 1, borderColor: c.line }
    : { borderWidth: 1, borderColor: 'rgba(22,23,26,0.07)', shadowColor: '#16171a', shadowOpacity: 0.06, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 1 }
}
