// What a card in the chat says, from what is true right now. A card carries only its kind (shared/chat.ts): its
// button's words and whether it can be pressed are worked out here each time it is drawn, so a card never shows a
// state that has passed. Rules with nothing of the phone in them.
import type { ChatCard } from '@shared/chat'
import type { NotifyState } from '../lib/notify-state'

export interface CardFacts {
  /** Whether the phone's contacts are connected. Undefined while it is being asked. */
  contacts?: boolean | undefined
  notifications?: NotifyState | undefined
  /** The accounts connected for each service, by its id. Undefined while it is being asked. */
  connected?: Record<string, string[]> | undefined
}

export interface CardFace {
  title: string
  /** The small line under the title. */
  line: string
  button: string
  /** What the button does, or nothing when there is nothing to do. */
  action?: 'people' | 'notify-on' | 'phone-settings' | 'connect' | 'open'
}

export function faceOf(card: Exclude<ChatCard, { kind: 'choice' | 'task' }>, f: CardFacts): CardFace {
  if (card.kind === 'contacts') return { title: 'Contacts', line: 'On this phone', button: f.contacts ? 'See who is on Impulse' : 'Connect', action: 'people' }
  if (card.kind === 'notifications') {
    const base = { title: 'Notifications', line: 'On this phone' }
    if (f.notifications === 'on') return { ...base, button: 'Notifications are on' }
    if (f.notifications === 'blocked') return { ...base, button: 'Open phone settings', action: 'phone-settings' }
    if (f.notifications === 'unavailable') return { ...base, button: 'Not available on this phone' }
    return { ...base, button: 'Turn on', action: 'notify-on' }
  }
  if (card.kind === 'connect') {
    const accounts = f.connected?.[card.provider]
    if (accounts?.length) return { title: card.name, line: accounts[0]!, button: 'Connected' }
    return { title: card.name, line: 'Your account', button: 'Connect', action: 'connect' }
  }
  return { title: card.title, line: 'A file from Impulse', button: 'Open', action: 'open' }
}
