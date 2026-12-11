// Impulse lets people in a few at a time. Someone who signed up while it is full sees this, and is told on their
// phone the moment their place opens. The screen asks again when it comes back to the front, so it moves on by
// itself once they are in.
import { useEffect } from 'react'
import { AppState, View } from 'react-native'
import { Image } from 'expo-image'
import { useSession } from '@/lib/session'
import { Button, Screen, T } from '@/ui/kit'
import { useTheme } from '@/theme'

export default function Waitlist() {
  const { dark } = useTheme()
  const session = useSession()
  useEffect(() => {
    const sub = AppState.addEventListener('change', (now) => {
      if (now === 'active') void session.refresh().catch(() => undefined)
    })
    return () => sub.remove()
  }, [session])
  return (
    <Screen>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 20 }}>
        <Image source={dark ? require('../../assets/brand/avatar-dark.png') : require('../../assets/brand/avatar-light.png')} style={{ width: 64, height: 64 }} />
        <T v="title" accessibilityRole="header" style={{ textAlign: 'center' }}>You are on the waitlist</T>
        <T tone="soft" style={{ textAlign: 'center' }}>We are letting people in a few at a time. We will text you the moment your spot opens.</T>
      </View>
      <View style={{ paddingHorizontal: 24, paddingBottom: 24 }}>
        <Button label="Sign out" kind="quiet" size="md" onPress={() => void session.signOut()} />
      </View>
    </Screen>
  )
}
