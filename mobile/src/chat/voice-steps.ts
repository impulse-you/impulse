// Recording a voice note, as the steps it can take. A rule with nothing of the phone in it: the composer asks what
// a tap, a call or a Back means, and does what it is told.
//
// A tap on the mic starts it. Stop keeps what was recorded, to be played, sent or thrown away. Nothing but the
// person's own Send ever sends it: at the longest length, when a call comes in, and when the app is left, it stops
// and waits.

export type VoiceAt = 'idle' | 'recording' | 'stopped'
export type VoiceEvent =
  /** A tap on the mic, or Voice note in the plus menu. */
  | 'start'
  | 'stop'
  | 'send'
  /** The cross. */
  | 'discard'
  /** Android's Back. */
  | 'back'
  /** The longest length was reached. */
  | 'full'
  /** The app left the screen. */
  | 'away'
  /** The phone took the microphone away (a call came in). */
  | 'cut'
  /** The microphone was not allowed, or would not start. */
  | 'refused'

/** What the composer does at a step: start the recorder, end it and keep the note, send the note, or throw it away. */
export type VoiceDo = 'begin' | 'end' | 'send' | 'drop'

export function voiceStep(at: VoiceAt, event: VoiceEvent): { at: VoiceAt; do?: VoiceDo } {
  if (at === 'idle') return event === 'start' ? { at: 'recording', do: 'begin' } : { at }
  if (at === 'recording') {
    if (event === 'send') return { at: 'idle', do: 'send' }
    if (event === 'discard' || event === 'refused') return { at: 'idle', do: 'drop' }
    if (event === 'stop' || event === 'back' || event === 'full' || event === 'away' || event === 'cut') return { at: 'stopped', do: 'end' }
    return { at }
  }
  if (event === 'send') return { at: 'idle', do: 'send' }
  if (event === 'discard' || event === 'back') return { at: 'idle', do: 'drop' }
  return { at }
}
