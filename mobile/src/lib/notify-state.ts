// Whether notifications are on for this phone, in one word, from the four things that decide it. A rule with
// nothing of the phone in it, so it can be tested without one.

/**
 * on: the phone allows them, this phone is registered with Impulse, and Impulse can send.
 * off: they can be turned on with one tap.
 * blocked: the phone was told no and will not ask again, so only its own settings can allow them.
 * unavailable: they cannot work here (Expo Go, or a server with no way to send).
 */
export type NotifyState = 'on' | 'off' | 'blocked' | 'unavailable'

export interface NotifyFacts {
  /** False in Expo Go, which cannot receive notifications from a server. */
  supported: boolean
  /** The phone allows the app to show notifications. */
  granted: boolean
  /** The phone would still show its question if asked. */
  canAskAgain: boolean
  /** This phone's token is with Impulse. */
  registered: boolean
  /** The server said it can send to phones. */
  serverOn: boolean
}

export function stateOf(f: NotifyFacts): NotifyState {
  if (!f.supported || !f.serverOn) return 'unavailable'
  if (!f.granted) return f.canAskAgain ? 'off' : 'blocked'
  return f.registered ? 'on' : 'off'
}
