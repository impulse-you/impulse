// How a phone is set up for a call inside the app (issue #392: on an iPhone as well as Android). A rule with nothing
// of the phone in it, so both platforms are tested without one. The call engine (engine.ts) applies it.
import type { SystemOptions } from 'react-native-audio-api'

/** Where a call can be made: the app's own build on Android or an iPhone. Expo Go has no call audio, a browser no app. */
export const canCallOn = (os: string, expoGo: boolean) => (os === 'android' || os === 'ios') && !expoGo

/**
 * The phone's audio set up for a call. Android goes into a call's mode, and the earpiece or the speaker is chosen
 * apart from it (setCommunicationDevice). An iPhone plays and records as a voice call, which gives the earpiece and
 * Apple's echo cancelling; the speaker is an option of the same setting, and a headset's microphone is allowed.
 */
export function callSession(os: 'android' | 'ios', speaker: boolean): SystemOptions {
  if (os === 'android') return { android: { mode: 'inCommunication' } }
  return { ios: { category: 'playAndRecord', mode: 'voiceChat', options: ['allowBluetoothHFP', ...(speaker ? (['defaultToSpeaker'] as const) : [])] } }
}
