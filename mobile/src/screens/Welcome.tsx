// The first thing someone sees: Impulse's mark, one line that says what it is, and nothing to learn. A tap
// anywhere goes on to signing in.
import { Pressable, View } from 'react-native'
import { Image } from 'expo-image'
import { router } from 'expo-router'
import { Screen, T } from '@/ui/kit'
import { F, useTheme } from '@/theme'

export default function Welcome() {
  const { dark } = useTheme()
  return (
    <Screen>
      <Pressable accessibilityRole="button" accessibilityLabel="Get started" style={{ flex: 1 }} onPress={() => router.push('/signin')}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, gap: 28 }}>
          <Image source={dark ? require('../../assets/brand/avatar-dark.png') : require('../../assets/brand/avatar-light.png')} style={{ width: 72, height: 72 }} contentFit="contain" />
          <T v="heading" style={{ fontFamily: F.serif, fontSize: 24, lineHeight: 32, textAlign: 'center' }}>
            A personal assistant that gets things done
          </T>
        </View>
        <T v="fine" tone="faint" style={{ textAlign: 'center', paddingBottom: 28 }}>
          Tap anywhere to get started
        </T>
      </Pressable>
    </Screen>
  )
}
