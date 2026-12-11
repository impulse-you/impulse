// The two ways the chat shows Impulse is working: Impulse's picture at the top turns into a ring that spins, and
// three dots sit in a small bubble where its next message will be.
import { useEffect } from 'react'
import { View } from 'react-native'
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated'
import { useTheme } from '../theme'

export function Ring({ size = 30 }: { size?: number }) {
  const { c } = useTheme()
  const turn = useSharedValue(0)
  useEffect(() => {
    turn.value = withRepeat(withTiming(1, { duration: 1100, easing: Easing.linear }), -1)
    return () => cancelAnimation(turn)
  }, [turn])
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360}deg` }] }))
  return (
    <Animated.View
      accessibilityLabel="Impulse is working"
      style={[{ width: size, height: size, borderRadius: size / 2, borderWidth: 3, borderColor: c.ink, borderTopColor: 'transparent' }, style]}
    />
  )
}

function Dot({ at }: { at: number }) {
  const { c } = useTheme()
  const seen = useSharedValue(0.3)
  useEffect(() => {
    seen.value = withDelay(at * 160, withRepeat(withSequence(withTiming(1, { duration: 360 }), withTiming(0.3, { duration: 360 }), withTiming(0.3, { duration: 240 })), -1))
    return () => cancelAnimation(seen)
  }, [at, seen])
  const style = useAnimatedStyle(() => ({ opacity: seen.value }))
  return <Animated.View style={[{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.inkSoft }, style]} />
}

export function Dots() {
  const { c } = useTheme()
  return (
    <View accessibilityLabel="Impulse is typing" style={{ marginTop: 10, marginLeft: 12, alignSelf: 'flex-start', height: 34, paddingHorizontal: 14, borderRadius: 17, backgroundColor: c.mist, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      <Dot at={0} />
      <Dot at={1} />
      <Dot at={2} />
    </View>
  )
}
