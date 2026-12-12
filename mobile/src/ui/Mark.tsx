// Impulse's mark in the app: "im" written by hand in one stroke, with a dot (shared/mark.ts, issue #363). It is drawn
// from the same numbers as the web client's and the pictures Android shows, so there is one mark everywhere.
//
// While Impulse works, ink flows through the mark from one end to the other without stopping: a stretch of the stroke
// in full ink travels along a faint whole one, and as it leaves at one end it comes in at the other. With "reduce
// motion" on in the phone's settings the mark stays whole and still.
import { useEffect } from 'react'
import Animated, { cancelAnimation, Easing, useAnimatedProps, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated'
import Svg, { Circle, G, Path } from 'react-native-svg'
import { MARK_BOX, MARK_DOT, MARK_FLOW_MS, MARK_FLOW_PART, MARK_FLOW_UNDER, markLength, markPath, markWeight } from '@shared/mark'
import { useTheme } from '../theme'

const Stroke = Animated.createAnimatedComponent(Path)
const D = markPath()
const LENGTH = markLength()
/** How much of its disc the mark takes. */
const SCALE = 0.84

/**
 * `size` is the whole picture's width. With `disc` it sits on a round surface with a hairline, as an avatar. Without,
 * it is the mark alone, for a button that already has its own round surface.
 */
export function Mark({ size, working = false, disc = true }: { size: number; working?: boolean; disc?: boolean }) {
  const { c } = useTheme()
  const still = useReducedMotion()
  const offset = useSharedValue(0)
  const flowing = working && !still
  useEffect(() => {
    if (flowing) {
      // The pattern of ink and gap is one stroke long, so moving it by one stroke brings it back to where it began:
      // each round starts exactly where the last one ended, and nothing is seen to start over.
      offset.value = LENGTH
      offset.value = withRepeat(withTiming(0, { duration: MARK_FLOW_MS, easing: Easing.linear }), -1)
    } else {
      cancelAnimation(offset)
      offset.value = 0
    }
    return () => cancelAnimation(offset)
  }, [flowing, offset])
  const flow = useAnimatedProps(() => ({ strokeDashoffset: offset.value }))
  const scale = disc ? SCALE : 1
  const pad = (MARK_BOX * (1 - scale)) / 2
  const weight = markWeight(size * scale) / scale
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${MARK_BOX} ${MARK_BOX}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {disc ? <Circle cx={MARK_BOX / 2} cy={MARK_BOX / 2} r={MARK_BOX / 2 - 0.6} fill={c.surface} stroke={c.line} strokeWidth={1.2} /> : null}
      <G transform={`translate(${pad} ${pad}) scale(${scale})`}>
        {/* The whole mark, faint, under the ink that flows along it. */}
        {flowing ? <Path d={D} fill="none" stroke={c.ink} strokeWidth={weight * scale} strokeLinecap="round" strokeLinejoin="round" opacity={MARK_FLOW_UNDER} /> : null}
        <Stroke d={D} fill="none" stroke={c.ink} strokeWidth={weight * scale} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={flowing ? [LENGTH * MARK_FLOW_PART, LENGTH * (1 - MARK_FLOW_PART)] : undefined} animatedProps={flow} />
        <Circle cx={MARK_DOT.cx} cy={MARK_DOT.cy} r={Math.max(MARK_DOT.r, weight * scale * 0.82)} fill={c.ink} />
      </G>
    </Svg>
  )
}
