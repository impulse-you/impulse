// Swiping a message to the right to reply in a thread on it, as in Instinct's app. A rule with nothing of the phone in
// it, so it is tested on its own.

/** How far the finger must carry the message before letting go replies. The phone taps once when it gets there. */
export const SWIPE_ARM = 56
/** The furthest the message moves, however far the finger goes. */
export const SWIPE_MAX = 84
/** The strip at the screen's left edge where a swipe belongs to Back, never to a message. */
export const SWIPE_EDGE = 28

/** Where the message is drawn for how far the finger has moved: with it up to the arming point, then held back. */
export function swipeShift(dx: number): number {
  'worklet'
  if (dx <= 0) return 0
  if (dx <= SWIPE_ARM) return dx
  return Math.min(SWIPE_MAX, SWIPE_ARM + (dx - SWIPE_ARM) * 0.35)
}

/** Whether letting go here replies. */
export function swipeArmed(dx: number): boolean {
  'worklet'
  return dx >= SWIPE_ARM
}
