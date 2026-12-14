// The words of setting Impulse up on a phone, kept apart from the screen so they are read and tested in one place.
// Copy shown to people has no colons, semicolons or em dashes (AGENTS.md, Words).

export const SETUP = {
  title: 'Impulse on this phone',
  line: 'Impulse thinks right here on your phone. Nothing you say leaves it unless you ask it to.',
  download: (gb: string, name: string) => `First it needs its brain, a one time download of ${gb} GB (${name}). Wi-Fi is best.`,
  start: 'Download',
  pause: 'Pause',
  resume: 'Continue download',
  going: (pct: number) => `Downloading. ${pct} percent done.`,
  checking: 'Getting ready.',
  memory: 'This phone does not have enough memory to run Impulse. It needs at least 6 GB.',
  space: (gb: string) => `This phone needs ${gb} GB of free space for Impulse. Free some up, then come back.`,
  none: 'Impulse has no model to think with here. In Expo Go, start one on your computer with npm run model in mobile, then open the app with the address it prints.',
  failed: 'Try again',
} as const

/** Bytes as gigabytes, one decimal. */
export const gb = (bytes: number) => (bytes / 1e9).toFixed(1)

/** The browser Impulse works in, over the chat. */
export const BROWSER_WORDS = {
  open: (title: string) => `Watch Impulse work on ${title}`,
  small: 'Make it small again',
  takeOver: 'Take over',
  handBack: 'Hand back',
  yours: 'You have the page. Hand it back when you are done.',
} as const
