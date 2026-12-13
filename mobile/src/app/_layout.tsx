// The app's frame: its fonts, its providers, and which screens exist for whom. The first screen (app/index.tsx)
// is always there and shows what fits the person: the welcome, the profile form, the waitlist, or their chat.
// Every other screen is guarded: the sign-in screen only for someone signed out, the rest only for someone whose
// account is open, so a screen that is not for this person cannot be reached by a link or by Back.
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { useEffect, useState } from 'react'
import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import * as SplashScreen from 'expo-splash-screen'
import { useFonts } from 'expo-font'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { Geist_400Regular } from '@expo-google-fonts/geist/400Regular'
import { Geist_500Medium } from '@expo-google-fonts/geist/500Medium'
import { Geist_600SemiBold } from '@expo-google-fonts/geist/600SemiBold'
import { Newsreader_400Regular } from '@expo-google-fonts/newsreader/400Regular'
import { Newsreader_500Medium } from '@expo-google-fonts/newsreader/500Medium'
import { ApiError } from '@/lib/api'
import { SessionProvider, standing, useSession } from '@/lib/session'
import { loadConfig } from '@/lib/device'
import { ThemeProvider, useTheme } from '@/theme'

void SplashScreen.preventAutoHideAsync().catch(() => undefined)

function Screens({ fonts }: { fonts: boolean }) {
  const { c, dark } = useTheme()
  const { status, me } = useSession()
  // What the server says of itself is asked for as the app opens: the sign-in screen's human check is then ready
  // sooner, and a signed-in person's links to Impulse's files are known for what they are.
  useQuery({ queryKey: ['config'], queryFn: loadConfig, staleTime: Infinity })
  const ready = fonts && status !== 'loading'
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined)
  }, [ready])
  if (!ready) return null
  const signedIn = status === 'in' && !!me
  const open = signedIn && standing(me) === 'open'
  return (
    <>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.paper }, animation: 'slide_from_right' }}>
        <Stack.Screen name="index" options={{ animation: 'fade' }} />
        {/* The design system's catalog, in a development build only, signed in or not (docs/design.md). */}
        <Stack.Screen name="design" />
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="signin" />
        </Stack.Protected>
        <Stack.Protected guard={open}>
          <Stack.Screen name="group/[id]" />
          <Stack.Screen name="topic/[id]" />
          <Stack.Screen name="search" options={{ animation: 'slide_from_left' }} />
          <Stack.Screen name="settings" options={{ animation: 'slide_from_bottom' }} />
          <Stack.Screen name="people" options={{ animation: 'slide_from_bottom' }} />
          <Stack.Screen name="call" options={{ animation: 'slide_from_bottom' }} />
          <Stack.Screen name="web" options={{ animation: 'slide_from_bottom' }} />
          <Stack.Screen name="join/[code]" options={{ animation: 'fade' }} />
          <Stack.Screen name="contacts" />
          <Stack.Screen name="help" />
          <Stack.Screen name="account" />
          <Stack.Screen name="privacy" />
          <Stack.Screen name="connectors" />
          <Stack.Screen name="vault" />
          <Stack.Screen name="tasks" />
          <Stack.Screen name="task/[id]" />
          <Stack.Screen name="vault-item" />
          <Stack.Screen name="export" />
        </Stack.Protected>
      </Stack>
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
