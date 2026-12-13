// The bar that shows while a call is going on and its screen is not open. A tap returns to the call. On the chat
// it floats under the round buttons at the top (`floating`); elsewhere it sits in the page.
import { Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { router } from 'expo-router'
import { Phone } from 'lucide-react-native'
import { T } from '@/ui/kit'
import { F, useTheme } from '@/theme'
import { useCallSeconds } from './clock'
import { calleeName, useCall } from './session'
import { callLine, onCall } from './steps'

export function CallBar({ floating }: { floating?: number } = {}) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const call = useCall()
  const seconds = useCallSeconds(call.since, call.at === 'live')
  if (!onCall(call.at)) return null
  const bar = (
    <Pressable accessibilityRole="button" accessibilityLabel={`Return to the call with ${calleeName(call.to)}`} onPress={() => router.push('/call')} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 12, marginBottom: 8, paddingHorizontal: 16, minHeight: 44, borderRadius: 22, backgroundColor: c.ink }}>
      <Phone size={16} color={c.paper} />
      <T tone="paper" style={{ flex: 1, fontFamily: F.medium }} numberOfLines={1}>{calleeName(call.to)}</T>
      <T tone="paper">{callLine(call.at, seconds)}</T>
    </Pressable>
  )
  return floating === undefined ? bar : <View pointerEvents="box-none" style={{ position: 'absolute', top: insets.top + floating, left: 0, right: 0 }}>{bar}</View>
}
