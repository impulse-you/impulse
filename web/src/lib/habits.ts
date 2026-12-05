// Where things sit and what gestures do in Chat follow WhatsApp on the platform in the person's hand (issue
// #242): an iPhone, an Android phone, or a computer, each with its own placements (a "+" left of the field on an
// iPhone, the emoji button inside it on Android, an arrow on hover on a computer). It also picks the class on the
// chat (chat-ios, chat-android or chat-web, routes/chat.tsx) under which styles.css matches each platform's WhatsApp
// in text size, bubble corners, shadows and some colours (the wallpaper, icons, links, the recording bar). The
// typeface and the rest of the palette stay Impulse's everywhere.
// Relative, not '@/': lib/haptics.ts uses this, and the tests load that file directly.
import { platform } from './install.ts'

export type Habits = 'ios' | 'android' | 'web'
let cached: Habits | undefined
/** iPhone or iPad, Android, or anything else (a computer's browser). */
export const habits = (): Habits => (cached ??= platform() === 'ios' ? 'ios' : platform() === 'android' ? 'android' : 'web')
