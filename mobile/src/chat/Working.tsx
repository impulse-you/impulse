// How the chat shows Impulse is working: three dots sit in a small bubble where its next message will be. (Its
// mark at the top is written again and again meanwhile: ui/Mark.tsx.)
import { useEffect } from 'react'
import { View } from 'react-native'
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated'
import { useTheme } from '../theme'
import { MOTION, RADIUS } from '@shared/tokens'

function Dot({ at }: { at: number }) {
  const { c } = useTheme()
  const seen = useSharedValue(0.3)
  useEffect(() => {
    seen.value = withDelay(at * 160, withRepeat(withSequence(withTiming(1, { duration: MOTION.slow }), withTiming(0.3, { duration: MOTION.slow }), withTiming(0.3, { duration: MOTION.base })), -1))
    return () => cancelAnimation(seen)
  }, [at, seen])
  const style = useAnimatedStyle(() => ({ opacity: seen.value }))
  return <Animated.View style={[{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.inkSoft }, style]} />
}

export function Dots() {
  const { c } = useTheme()
  return (
    <View accessibilityLabel="Impulse is typing" style={{ marginTop: 12, marginLeft: 12, alignSelf: 'flex-start', height: 34, paddingHorizontal: 16, borderRadius: RADIUS.round, backgroundColor: c.mist, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Dot at={0} />
      <Dot at={1} />
      <Dot at={2} />
    </View>
  )
}
