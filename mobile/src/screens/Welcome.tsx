// The first thing someone sees: Impulse's mark, one line that says what it is, and nothing to learn. A tap
// anywhere goes on to signing in.
import { Mark } from '@/ui/Mark'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { Screen, T } from '@/ui/kit'
import { F, useTheme } from '@/theme'
import { TYPE } from '@shared/tokens'

export default function Welcome() {
  return (
    <Screen>
      <Pressable accessibilityRole="button" accessibilityLabel="Get started" style={{ flex: 1 }} onPress={() => router.push('/signin')}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, gap: 32 }}>
          <Mark size={72} />
          <T v="heading" style={{ fontFamily: F.serif, fontSize: TYPE.heading.size, lineHeight: 32, textAlign: 'center' }}>
            A personal assistant that gets things done
          </T>
        </View>
        <T v="fine" tone="faint" style={{ textAlign: 'center', paddingBottom: 32 }}>
          Tap anywhere to get started
        </T>
      </Pressable>
    </Screen>
  )
}
