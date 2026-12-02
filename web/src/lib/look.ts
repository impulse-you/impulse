// Which WhatsApp Chat looks like (issue #172): WhatsApp is drawn differently on an iPhone (floating round
// buttons, a pill with the name, tails at the bottom of a run, a "+" composer) than on Android and the web
// (a solid header bar, tails at the top, emoji and paperclip in the field). Chat follows the one the person
// knows from their own phone.
import { platform } from '@/lib/install'

export type Look = 'ios' | 'android'
let cached: Look | undefined
export const look = (): Look => (cached ??= platform() === 'ios' ? 'ios' : 'android')
