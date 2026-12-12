// What floats over the top of the conversation: no bar, only round buttons on the paper, with the messages
// fading as they pass beneath. On the home screen there are three: search on the left, Impulse's picture in the
// middle (it opens Settings, and turns into a spinning ring while Impulse works), and people on the right.
import { alpha } from '@shared/tokens'
import { type ReactNode } from 'react'
import { View } from 'react-native'
import { Image } from 'expo-image'
import { LinearGradient } from 'expo-linear-gradient'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTheme } from '../theme'
import { Round } from '../ui/kit'
import { Ring } from './Working'

/** The height the floating buttons take below the status bar. */
export const TOP = 64

export function TopBar({ left, middle, right }: { left?: ReactNode; middle?: ReactNode; right?: ReactNode }) {
  const { c, dark } = useTheme()
  const insets = useSafeAreaInsets()
  const clear = alpha(c.paper, 0)
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, left: 0, right: 0 }}>
      <LinearGradient pointerEvents="none" colors={[c.paper, c.paper, clear]} locations={[0, 0.45, 1]} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: insets.top + TOP + 28 }} />
      <View pointerEvents="box-none" style={{ marginTop: insets.top, height: TOP, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 }}>
        <View style={{ width: 44 }}>{left}</View>
        {middle}
        <View style={{ width: 44 }}>{right}</View>
      </View>
    </View>
  )
}

/** Impulse's picture as a button, or a ring that spins in its place while Impulse is working. */
export function ImpulseButton({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  const { dark } = useTheme()
  return (
    <Round label={busy ? 'Settings. Impulse is working' : 'Settings'} size={52} onPress={onPress}>
      {busy ? <Ring size={28} /> : <Image source={dark ? require('../../assets/brand/avatar-dark.png') : require('../../assets/brand/avatar-light.png')} style={{ width: 52, height: 52, borderRadius: 26 }} />}
    </Round>
  )
}
