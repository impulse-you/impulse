// Impulse's mark in the app: "im" written by hand in one stroke, with a dot (shared/mark.ts, issue #363). It is drawn
// from the same numbers as the web client's and the pictures Android shows, so there is one mark everywhere.
//
// While Impulse works the pen writes the mark again and again: the stroke is drawn from its start to its end, rests,
// and starts over. Each time `wrote` changes it is written once (a tap on the mark in Settings). With "reduce motion"
// on in the phone's settings it stays still.
import { useEffect } from 'react'
import Animated, { cancelAnimation, Easing, useAnimatedProps, useReducedMotion, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated'
import Svg, { Circle, G, Path } from 'react-native-svg'
import { MARK_BOX, MARK_DOT, MARK_RING, MARK_WRITE_MS, MARK_WRITE_REST, markLength, markPath, markWeight } from '@shared/mark'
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
export function Mark({ size, working = false, disc = true, wrote = 0 }: { size: number; working?: boolean; disc?: boolean; wrote?: number }) {
  const { c } = useTheme()
  const still = useReducedMotion()
  const offset = useSharedValue(0)
  useEffect(() => {
    if (working && !still) {
      offset.value = LENGTH
      offset.value = withRepeat(withSequence(withTiming(0, { duration: MARK_WRITE_MS * (1 - MARK_WRITE_REST), easing: Easing.inOut(Easing.ease) }), withDelay(MARK_WRITE_MS * MARK_WRITE_REST, withTiming(LENGTH, { duration: 0 }))), -1)
    } else {
      cancelAnimation(offset)
      offset.value = 0
    }
    return () => cancelAnimation(offset)
  }, [working, still, offset])
  // Written once more, from nothing to whole, each time it is asked (not while it is already writing again and again).
  useEffect(() => {
    if (!wrote || working || still) return
    offset.value = LENGTH
    offset.value = withTiming(0, { duration: MARK_WRITE_MS * (1 - MARK_WRITE_REST), easing: Easing.inOut(Easing.ease) })
  }, [wrote, working, still, offset])
  const written = useAnimatedProps(() => ({ strokeDashoffset: offset.value }))
  const scale = disc ? SCALE : 1
  const pad = (MARK_BOX * (1 - scale)) / 2
  const weight = markWeight(size * scale) / scale
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${MARK_BOX} ${MARK_BOX}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {disc ? <Circle cx={MARK_BOX / 2} cy={MARK_BOX / 2} r={MARK_RING.r} fill={c.surface} stroke={c.line} strokeWidth={MARK_RING.width} /> : null}
      <G transform={`translate(${pad} ${pad}) scale(${scale})`}>
        <Stroke d={D} fill="none" stroke={c.ink} strokeWidth={weight * scale} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={[LENGTH, LENGTH]} animatedProps={written} />
        <Circle cx={MARK_DOT.cx} cy={MARK_DOT.cy} r={Math.max(MARK_DOT.r, weight * scale * 0.82)} fill={c.ink} />
      </G>
    </Svg>
  )
}
