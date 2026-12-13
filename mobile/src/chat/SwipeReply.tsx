// A message swiped to the right replies to it, as in Instinct's app: it follows the finger, a reply arrow shows
// behind it, and the phone taps once when letting go would reply. A swipe that starts at the screen's left edge is
// Back's, never a message's. A mostly upright move is the list scrolling, and is left to it.
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import * as Haptics from 'expo-haptics'
import { Reply } from 'lucide-react-native'
import { useTheme } from '../theme'
import { SWIPE_ARM, SWIPE_EDGE, swipeArmed, swipeShift } from './swipe-rules'
import { MOTION, RADIUS } from '@shared/tokens'

const tap = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined)

export function SwipeReply({ enabled, onReply, children }: { enabled: boolean; onReply: () => void; children: ReactNode }) {
  const { c } = useTheme()
  const dx = useSharedValue(0)
  const armed = useSharedValue(false)
  const pan = Gesture.Pan()
    .enabled(enabled)
    .activeOffsetX(14)
    .failOffsetX(-14)
    .failOffsetY([-12, 12])
    .onTouchesDown((e, m) => {
      const x = e.allTouches[0]?.absoluteX ?? 0
      if (x < SWIPE_EDGE) m.fail()
    })
    .onUpdate((e) => {
      dx.value = swipeShift(e.translationX)
      const now = swipeArmed(e.translationX)
      if (now && !armed.value) runOnJS(tap)()
      armed.value = now
    })
    .onEnd(() => {
      if (armed.value) runOnJS(onReply)()
    })
    .onFinalize(() => {
      armed.value = false
      dx.value = withTiming(0, { duration: MOTION.base })
    })
  const moved = useAnimatedStyle(() => ({ transform: [{ translateX: dx.value }] }))
  const arrow = useAnimatedStyle(() => ({ opacity: Math.min(1, dx.value / SWIPE_ARM), transform: [{ scale: 0.6 + 0.4 * Math.min(1, dx.value / SWIPE_ARM) }] }))
  if (!enabled) return <>{children}</>
  return (
    <GestureDetector gesture={pan}>
      <View>
        <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: 18, top: 0, bottom: 0, justifyContent: 'center' }, arrow]}>
          <View style={{ width: 32, height: 32, borderRadius: RADIUS.round, backgroundColor: c.mist, alignItems: 'center', justifyContent: 'center' }}>
            <Reply size={16} color={c.inkSoft} />
          </View>
        </Animated.View>
        <Animated.View style={moved}>{children}</Animated.View>
      </View>
    </GestureDetector>
  )
}
