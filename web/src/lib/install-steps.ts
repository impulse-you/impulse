// Adding Impulse to the home screen on an iPhone or iPad (Android installs it in one tap and needs none of this):
// a real screen recording of it being done, and the same steps in words for the person's own browser.
import type { Browser } from './install.ts'

/**
 * The recording: the owner's own iPhone (Safari, December 2026), with everything personal blurred (contact
 * details, the people in the share sheet, the other apps on the Home Screen). It is slowed down, and before
 * each tap it stops, dims, and pulses a ring round the thing to tap, then shows the press
 * (scripts/install-video.py makes it and prints these times).
 * `steps` is when each of the five steps starts in it, in seconds: menu, Share, the list, Add, open.
 * The files are web/src/assets/install/iphone.mp4 and .jpg; the page imports them (components/install-guide.tsx),
 * so their address carries their fingerprint and a new cut is never hidden behind a cached old one.
 */
export const DEMO = { width: 590, height: 1278, seconds: 27.6, steps: [0, 4.8, 7.8, 17.27, 21.13] } as const

export interface GuideStep {
  /** The step in words. */
  text: string
  /** The part of it to show strongly (the thing to tap). */
  strong?: string
}

const DONE: GuideStep = { text: 'Impulse is on your Home Screen. Open it from there.' }
const SHEET: GuideStep = { text: 'Scroll down the list and tap Add to Home Screen.', strong: 'Add to Home Screen' }
const ADD: GuideStep = { text: 'Tap Add, at the top right.', strong: 'Add' }

export function stepsFor(b: Browser): GuideStep[] {
  switch (b) {
    case 'safari26':
      return [
        // The owner's iPhone, December 2026: the button is three lines inside the address bar itself (earlier
        // releases of this Safari had three dots beside the bar instead; both open the same menu).
        { text: 'Tap the menu button (three lines) in the address bar.', strong: 'menu button' },
        { text: 'Tap Share.', strong: 'Share' },
        { text: 'Tap View More, then scroll down and tap Add to Home Screen.', strong: 'Add to Home Screen' },
        { text: 'Leave "Open as Web App" on, and tap Add.', strong: 'Add' },
        DONE,
      ]
    case 'safari':
      return [{ text: 'Tap Share, in the middle of the bar at the bottom.', strong: 'Share' }, SHEET, ADD, DONE]
    case 'chrome-ios':
      return [{ text: 'Tap Share, at the end of the address bar.', strong: 'Share' }, SHEET, ADD, DONE]
    case 'other-ios':
      return [{ text: "Open your browser's menu and tap Share.", strong: 'Share' }, SHEET, ADD, DONE]
  }
}

/**
 * Which line of the person's own list goes with each step of the recording. Safari on a newer iPhone has the
 * recording's five steps; the others reach Share in one tap, so the recording's first two are their first.
 */
export function listStepFor(b: Browser, videoStep: number): number {
  return b === 'safari26' ? videoStep : Math.max(0, videoStep - 1)
}
/** The step of the recording that is playing at `seconds`. */
export function videoStepAt(seconds: number): number {
  let k = 0
  for (let i = 0; i < DEMO.steps.length; i++) if (seconds + 0.05 >= DEMO.steps[i]!) k = i
  return k
}

/** Said under the recording when the person's browser is not the one it was made in. */
export function demoNote(b: Browser): string | undefined {
  return b === 'safari26' ? undefined : 'The video shows Safari on a newer iPhone. Yours starts a little differently, so follow the steps below.'
}
