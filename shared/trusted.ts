// The words of the switch that lets trusted people reach someone's Impulse, shown on the web and in the Android
// app. Turning it on is the person's yes to both ways of reaching it, so both are named (tests/contactcall.test.ts).

/** What the switch says while it is on, and while it is off. */
export const REACH = {
  label: 'Trusted people can reach your Impulse',
  on: 'Your Impulse can talk to the Impulse of each person you trust, and they can call your Impulse. It shares only what you allow, and tells you after every call.',
  off: 'Nobody’s Impulse can reach yours, and yours reaches none. Nobody can call your Impulse.',
} as const

/** The button that calls a trusted person's Impulse, and the name of that call. */
export const callTheir = (firstName: string) => `Call ${firstName}'s Impulse`
export const theirImpulse = (firstName: string) => `${firstName}'s Impulse`

/** How many people the short list beside the chat's call button names before it points to the whole list. */
export const CALL_LIST = 5
/** The row that opens the whole list. */
export const CALL_ALL = 'All trusted people'

/** The words of that button where the person's name is already on the screen. */
export const CALL_THEIR = 'Call their Impulse'
/** What a call names its other side: the person's own Impulse, or a trusted person's by their first name. */
export const callName = (to?: { name: string }) => (to ? (to.name.trim() ? theirImpulse(to.name.trim().split(' ')[0]!) : 'Their Impulse') : 'Impulse')

/**
 * The people whose Impulse can be called now: trusted both ways, with trusted people not paused. The server decides
 * again at the call (it also knows whether they paused theirs), so this only keeps buttons off that cannot work.
 */
export function callable<T extends { status: string }>(d: { connectionsOn?: boolean; contacts: T[] } | undefined): T[] {
  return d && d.connectionsOn !== false ? d.contacts.filter((c) => c.status === 'active') : []
}
