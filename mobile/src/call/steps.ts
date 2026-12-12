// The steps of a call inside the app, as one rule with nothing of the phone in it (issue #359). A call asks for the
// microphone, rings (the server is asked for the call and the socket opens), is live from the first sound Impulse
// makes, and ends. The screen and the sound follow what this says, so the order can be tested without a phone.

export type CallAt = 'idle' | 'asking' | 'ringing' | 'live' | 'ended' | 'failed'
export type CallEvent =
  /** The person tapped a call button. */
  | 'start'
  /** The phone's answer about the microphone. */
  | 'allowed' | 'refused'
  /** The first sound from Impulse arrived. */
  | 'answered'
  /** The socket closed, or something broke. */
  | 'dropped' | 'error'
  /** The person tapped End. */
  | 'hangup'
  /** The person left the screen of a call that is over. */
  | 'done'
export type CallDo = 'ask' | 'ring' | 'stop'

export function callStep(at: CallAt, event: CallEvent): { at: CallAt; do?: CallDo } {
  const over = at === 'idle' || at === 'ended' || at === 'failed'
  if (event === 'start') return over ? { at: 'asking', do: 'ask' } : { at }
  if (event === 'done') return over ? { at: 'idle' } : { at }
  if (at === 'asking') {
    if (event === 'allowed') return { at: 'ringing', do: 'ring' }
    if (event === 'refused' || event === 'error') return { at: 'failed' }
    if (event === 'hangup') return { at: 'ended' }
    return { at }
  }
  if (at === 'ringing') {
    if (event === 'answered') return { at: 'live' }
    if (event === 'hangup') return { at: 'ended', do: 'stop' }
    // A call that never got through is a failure the person is told about, not a call that ended.
    if (event === 'dropped' || event === 'error') return { at: 'failed', do: 'stop' }
    return { at }
  }
  if (at === 'live') {
    // The other side ending the call is how every call with Impulse ends when it says goodbye.
    if (event === 'hangup' || event === 'dropped' || event === 'error') return { at: 'ended', do: 'stop' }
    return { at }
  }
  return { at }
}

/** Whether a call is going on, so a second one is not started and the bar that returns to it shows. */
export const onCall = (at: CallAt) => at === 'asking' || at === 'ringing' || at === 'live'

/** The line under the name on the call screen. */
export function callLine(at: CallAt, seconds: number, why?: string): string {
  if (at === 'asking') return 'Asking for the microphone'
  if (at === 'ringing') return 'Calling'
  if (at === 'live') return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
  if (at === 'failed') return why ?? 'The call did not connect. Please try again.'
  if (at === 'ended') return 'Call ended'
  return ''
}

/** Said when the phone refused the microphone. */
export const NO_MICROPHONE = 'Impulse needs the microphone for a call. You can allow it in the phone’s settings.'

/** Whether the call's screen closes by itself a moment after (ENDED_SHOWN_MS): a call that ended does, a failed one stays with why. */
export const closesBySelf = (at: CallAt) => at === 'ended'
