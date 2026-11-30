// The steps of adding Impulse to the home screen, for each browser: what to tap, in words, and which drawing
// goes with it (components/install-guide.tsx draws them).
import type { Browser } from './install.ts'

export type Scene = 'safari' | 'safari26' | 'safari26-menu' | 'chrome' | 'other' | 'sheet' | 'confirm' | 'confirm26' | 'home' | 'android-bar' | 'android-menu' | 'android-confirm' | 'drawer' | 'drag'
export interface GuideStep {
  scene: Scene
  /** The step in words. */
  text: string
  /** The part of it to show strongly (the thing to tap). */
  strong?: string
}

const DONE: GuideStep = { scene: 'home', text: 'Impulse is on your Home Screen. Open it from there.' }
const SHEET: GuideStep = { scene: 'sheet', text: 'Scroll down the list and tap Add to Home Screen.', strong: 'Add to Home Screen' }
const ADD: GuideStep = { scene: 'confirm', text: 'Tap Add, at the top right.', strong: 'Add' }

export function stepsFor(b: Browser): GuideStep[] {
  switch (b) {
    case 'safari26':
      return [
        // The owner's iPhone, December 2026: the button is three lines inside the address bar itself (earlier
        // releases of this Safari had three dots beside the bar instead; both open the same menu).
        { scene: 'safari26', text: 'Tap the menu button (three lines) in the address bar.', strong: 'menu button' },
        { scene: 'safari26-menu', text: 'Tap Share.', strong: 'Share' },
        SHEET,
        { scene: 'confirm26', text: 'Leave "Open as Web App" on, and tap Add.', strong: 'Add' },
        DONE,
      ]
    case 'safari':
      return [{ scene: 'safari', text: 'Tap Share, in the middle of the bar at the bottom.', strong: 'Share' }, SHEET, ADD, DONE]
    case 'chrome-ios':
      return [{ scene: 'chrome', text: 'Tap Share, at the end of the address bar.', strong: 'Share' }, SHEET, ADD, DONE]
    case 'other-ios':
      return [{ scene: 'other', text: "Open your browser's menu and tap Share.", strong: 'Share' }, SHEET, ADD, DONE]
    case 'android':
      return [
        { scene: 'android-bar', text: 'Tap the menu (three dots) at the top of your browser.', strong: 'menu' },
        { scene: 'android-menu', text: 'Tap Add to Home screen. It may say Install app.', strong: 'Add to Home screen' },
        { scene: 'android-confirm', text: 'Tap Install, or Add.', strong: 'Install' },
        DONE,
      ]
  }
}

/**
 * After Android has installed it. The phone decides where a new app's icon goes: on many it lands only in the
 * list of all apps, not on the home screen, and a page has no say in that. So the person is shown the one
 * thing left to do.
 */
export const AFTER_INSTALL: GuideStep[] = [
  { scene: 'drawer', text: 'Impulse is installed. Open your list of apps and find it.', strong: 'list of apps' },
  { scene: 'drag', text: 'Press and hold Impulse, then drag it onto your Home screen.', strong: 'Press and hold' },
  { scene: 'home', text: 'Impulse is on your Home screen. Open it from there.' },
]

/** Which way a finger's drag turns the demo: 1 for the next step, -1 for the one before, 0 for neither (too short, or mostly up and down). */
export function swipeTurn(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return 0
  return dx < 0 ? 1 : -1
}
