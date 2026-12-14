// The app's frame: its fonts, its providers, and which screens exist when. The first screen (app/index.tsx) is always
// there and shows the setup until Impulse can think on this phone, then the chat. Every other screen exists only once
// it can, so none can be reached by a link or by Back before then.
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { useEffect, useState } from 'react'
import { LogBox } from 'react-native'
import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import * as SplashScreen from 'expo-splash-screen'
import { useFonts } from 'expo-font'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Geist_400Regular } from '@expo-google-fonts/geist/400Regular'
import { Geist_500Medium } from '@expo-google-fonts/geist/500Medium'
import { Geist_600SemiBold } from '@expo-google-fonts/geist/600SemiBold'
import { Newsreader_400Regular } from '@expo-google-fonts/newsreader/400Regular'
import { Newsreader_500Medium } from '@expo-google-fonts/newsreader/500Medium'
import { ApiError } from '@/lib/api'
import { SessionProvider, useSession } from '@/lib/session'
import { check, useSetup } from '@/local/setup'
import { BrowserWindow } from '@/local/browser/BrowserWindow'
import { ThemeProvider, useTheme } from '@/theme'

// The app answers to its own scheme and to Google's sign-in return schemes, and Expo warns that it picked one of
// them: it picks `impulse`, the right one. In a development build the warning's toast sat over the message field
// and took the first tap after every launch.
LogBox.ignoreLogs(['Linking found multiple possible URI schemes'])

void SplashScreen.preventAutoHideAsync().catch(() => undefined)

function Screens({ fonts }: { fonts: boolean }) {
  const { c, dark } = useTheme()
  const { status } = useSession()
  const setup = useSetup()
  // Where the model stands is worked out as the app opens; the setup screen draws from it once it is known.
  useEffect(() => void check(), [])
  const ready = fonts && status !== 'loading' && setup.at !== 'checking'
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined)
  }, [ready])
  if (!ready) return null
  const open = setup.at === 'ready'
  return (
    <>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.paper }, animation: 'slide_from_right' }}>
        <Stack.Screen name="index" options={{ animation: 'fade' }} />
        {/* The design system's catalog, in a development build only (docs/design.md). */}
        <Stack.Screen name="design" />
        <Stack.Screen name="probe" />
        <Stack.Protected guard={open}>
          <Stack.Screen name="topic/[id]" />
          <Stack.Screen name="search" options={{ animation: 'slide_from_left' }} />
          <Stack.Screen name="settings" options={{ animation: 'slide_from_bottom' }} />
          <Stack.Screen name="people" options={{ animation: 'slide_from_bottom' }} />
          <Stack.Screen name="call" options={{ animation: 'slide_from_bottom' }} />
          <Stack.Screen name="help" />
          <Stack.Screen name="account" />
          <Stack.Screen name="privacy" />
          <Stack.Screen name="connectors" />
          <Stack.Screen name="tasks" />
          <Stack.Screen name="task/[id]" />
          <Stack.Screen name="export" />
        </Stack.Protected>
      </Stack>
      {/* The browser Impulse works in, over every screen while a task uses it, never hidden behind them. */}
      {open ? <BrowserWindow /> : null}
    </>
  )
}

export default function Root() {
  // A font that fails to load must never keep the app shut: it opens in the phone's own typeface. Seen on a first
  // run in Expo Go, where the fonts come over the network and the first ask was refused.
  const [loaded, fontError] = useFonts({ Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Newsreader_400Regular, Newsreader_500Medium })
  // A read that fails for a reason the server gave (not signed in, not allowed) is not tried again.
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status > 0 && e.status < 500) } } }))
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        {/* Moves fields with the keyboard frame by frame, on both platforms (react-native-keyboard-controller). */}
        <KeyboardProvider>
        <QueryClientProvider client={client}>
          <ThemeProvider>
            <SessionProvider>
              <Screens fonts={loaded || !!fontError} />
            </SessionProvider>
          </ThemeProvider>
        </QueryClientProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}
