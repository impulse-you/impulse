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
