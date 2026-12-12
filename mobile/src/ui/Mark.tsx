// Impulse's mark in the app: "im" written by hand in one stroke, with a dot (shared/mark.ts, issue #363). It is drawn
// from the same numbers as the web client's and the pictures Android shows, so there is one mark everywhere.
//
// While Impulse works, ink flows in at the left border of the round button, along the whole "im", and out at the
// right border, without stopping, with nothing drawn behind it. As it leaves on the right it comes in on the left, so
// nothing is seen to start over. With "reduce motion" on in the phone's settings the mark stays whole and still.
//
// The flowing line and the still mark are two different shapes. When the work ends the still mark is drawn afresh, so
// it can never be left half drawn (it was, when one shape did both and kept the moving line's dashes).
import { useEffect } from 'react'
import Animated, { cancelAnimation, Easing, useAnimatedProps, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated'
import Svg, { Circle, ClipPath, Defs, G, Path } from 'react-native-svg'
import { MARK_BOX, MARK_DOT, MARK_FLOW_MS, MARK_FLOW_PART, markFlowLength, markFlowPath, markPath, markWeight } from '@shared/mark'
import { useTheme } from '../theme'

const Flow = Animated.createAnimatedComponent(Path)
const D = markPath()
const FLOW = markFlowPath()
const LENGTH = markFlowLength()
/** How much of its disc the mark takes. */
const SCALE = 0.84

/**
 * `size` is the whole picture's width, and the picture is round: what passes its edge is cut off. With `disc` it has
 * its own round surface and hairline, as an avatar. Without, it is the mark alone, for a button that already has a
 * round surface of the same size, so that the flowing ink reaches the button's own border.
 * `scale` is how much of the picture the mark takes.
 */
export function Mark({ size, working = false, disc = true, scale = SCALE }: { size: number; working?: boolean; disc?: boolean; scale?: number }) {
  const { c } = useTheme()
  const still = useReducedMotion()
  const offset = useSharedValue(0)
  const flowing = working && !still
  useEffect(() => {
    if (flowing) {
      // The pattern of ink and gap is one line long, so moving it by one line brings it back to where it began: each
      // round starts exactly where the last one ended.
      offset.value = LENGTH
      offset.value = withRepeat(withTiming(0, { duration: MARK_FLOW_MS, easing: Easing.linear }), -1)
    } else {
      cancelAnimation(offset)
      offset.value = 0
    }
    return () => cancelAnimation(offset)
  }, [flowing, offset])
  const flow = useAnimatedProps(() => ({ strokeDashoffset: offset.value }))
  const pad = (MARK_BOX * (1 - scale)) / 2
  const weight = markWeight(size * scale)
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${MARK_BOX} ${MARK_BOX}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Defs>
        <ClipPath id="round">
          <Circle cx={MARK_BOX / 2} cy={MARK_BOX / 2} r={MARK_BOX / 2 - 0.6} />
        </ClipPath>
      </Defs>
      {disc ? <Circle cx={MARK_BOX / 2} cy={MARK_BOX / 2} r={MARK_BOX / 2 - 0.6} fill={c.surface} stroke={c.line} strokeWidth={1.2} /> : null}
      <G clipPath="url(#round)">
        <G transform={`translate(${pad} ${pad}) scale(${scale})`}>
          {flowing ? (
            <Flow d={FLOW} fill="none" stroke={c.ink} strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={[LENGTH * MARK_FLOW_PART, LENGTH * (1 - MARK_FLOW_PART)]} animatedProps={flow} />
          ) : (
            <>
              <Path d={D} fill="none" stroke={c.ink} strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round" />
              <Circle cx={MARK_DOT.cx} cy={MARK_DOT.cy} r={Math.max(MARK_DOT.r, weight * 0.82)} fill={c.ink} />
            </>
          )}
        </G>
      </G>
    </Svg>
  )
}
