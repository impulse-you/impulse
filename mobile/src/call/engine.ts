// The sound of a call inside the app (issue #359): the microphone in, with the phone's own echo cancelling, and
// what Impulse says out, on the earpiece or the speaker. It is the one module that knows the audio library
// (react-native-audio-api). The library is native and is not in Expo Go, so it is loaded only in the app's own
// build, inside open(), and never at the top of this file.
//
// The call's sound is 8 kHz mu-law in 20 ms frames (shared/call.ts). The phone records and plays at its own rate,
// so the rate is changed on the way in and on the way out.
import { Platform } from 'react-native'
import { isRunningInExpoGo } from 'expo'
import { RATE, decode, encode, framer, resampler } from '@shared/call'
import { callSession, canCallOn } from './route'

/** True where a call can be made inside the app: the app's own build, on Android or an iPhone. Not Expo Go, and not the browser. */
export const canCall = () => canCallOn(Platform.OS, isRunningInExpoGo())

export interface Sound {
  /** What Impulse said, as it arrived from the socket. */
  play(ulaw: Uint8Array): void
  /** Drops what is waiting to be played: the person spoke over Impulse. */
  clear(): void
  mute(on: boolean): void
  speaker(on: boolean): Promise<void>
  close(): Promise<void>
}

/** The rate asked of the microphone. Twice the call's, so the change of rate is a clean halving. */
const MIC_RATE = 16000

/**
 * Opens the microphone and the output for a call, and keeps them running while the screen is locked (a foreground
 * service with its notification, which Android requires for a microphone used out of sight). `onFrame` gets each
 * 20 ms of what the person says. Must be called while the app is on screen: Android does not let a microphone
 * service start from the background.
 */
export async function open(o: { onFrame: (ulaw: Uint8Array) => void; title: string; text: string }): Promise<Sound> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const A = require('react-native-audio-api') as typeof import('react-native-audio-api')
  // A call, as the phone understands one: its echo canceller is on, and sound goes to the earpiece first (route.ts
  // says how, on each platform). A phone before Android 12 has no such session, and a tablet or an emulator has no
  // earpiece: the call still goes on there, on whatever the phone plays through, so neither failure stops it.
  const ios = Platform.OS === 'ios'
  A.AudioManager.setSystemOptions(callSession(ios ? 'ios' : 'android', false))
  const session = await A.AudioManager.setAudioSessionActivity(true).then(() => true, () => false)
  // Said in the log as plain notes, not warnings: on a tablet or an emulator they are simply so, and a warning's
  // banner in a development build covers the call's buttons.
  if (!ios && session) await A.AudioManager.setCommunicationDevice('earpiece').catch(() => console.info('[call] this phone has no earpiece to use'))
  else if (!session) console.info('[call] this phone gave no call session, so the call plays through its usual output')
  // Android keeps a microphone used out of sight only in a service with its notification. An iPhone keeps the call's
  // sound with the screen locked through the app's background audio (app.json), and has no such notification.
  if (!ios) await A.RecordingNotificationManager.show({ title: o.title, contentText: o.text }).catch(() => undefined)

  // Played as a call's voice, not as media: in a call's mode Android plays media quietly on the earpiece, and the
  // volume buttons then move the call's volume, not this one's (the owner's Samsung, 2026-12-13: barely audible). As
  // a call's voice it follows the call volume, and the echo canceller hears what is played.
  const context = new A.AudioContext({ androidOutputProfile: 'voiceCommunication' })
  const queue = context.createBufferQueueSource()
  queue.connect(context.destination)
  queue.start()
  const up = resampler(RATE, context.sampleRate)

  const recorder = new A.AudioRecorder({ androidInputPreset: 'voiceCommunication' })
  let muted = false
  let down: ((input: Float32Array) => Float32Array) | undefined
  const cut = framer()
  recorder.onAudioReady({ sampleRate: MIC_RATE, bufferLength: MIC_RATE / 50, channelCount: 1 }, (e) => {
    // The phone may give another rate than the one asked for, so the rate is read from what arrived.
    down ??= resampler(e.buffer.sampleRate, RATE)
    const heard = down(e.buffer.getChannelData(0))
    // Muted, the frames still go, as silence: the call stays alive and Impulse hears nothing.
    for (const frame of cut(encode(muted ? new Float32Array(heard.length) : heard))) o.onFrame(frame)
  })
  const started = await recorder.start()
  if (started.status !== 'success') {
    await shut(A, context, recorder)
    throw new Error('The microphone could not be opened.')
  }

  let closed = false
  return {
    play(ulaw) {
      if (closed || !ulaw.length) return
      const samples = up(decode(ulaw))
      if (!samples.length) return
      const buffer = context.createBuffer(1, samples.length, context.sampleRate)
      buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0)
      queue.enqueueBuffer(buffer)
    },
    clear() {
      if (!closed) queue.clearBuffers()
    },
    mute(on) {
      muted = on
    },
    async speaker(on) {
      if (!ios) return void (await A.AudioManager.setCommunicationDevice(on ? 'speaker' : 'earpiece'))
      // On an iPhone the speaker is an option of the call's audio setting, set again while the call goes on.
      A.AudioManager.setSystemOptions(callSession('ios', on))
      await A.AudioManager.setAudioSessionActivity(true).catch(() => undefined)
    },
    async close() {
      if (closed) return
      closed = true
      await shut(A, context, recorder)
    },
  }
}

/** Gives everything back, each step on its own so one that fails does not keep the microphone open. */
async function shut(A: typeof import('react-native-audio-api'), context: { close(): Promise<unknown> }, recorder: { clearOnAudioReady(): void; stop(): Promise<unknown> }) {
  const quietly = async (f: () => unknown) => {
    try {
      await f()
    } catch {
      // Closing is best effort: the next step still runs.
    }
  }
  await quietly(() => recorder.clearOnAudioReady())
  await quietly(() => recorder.stop())
  await quietly(() => context.close())
  await quietly(() => A.RecordingNotificationManager.hide())
  await quietly(() => A.AudioManager.setCommunicationDevice('systemDefault'))
  await quietly(() => A.AudioManager.setAudioSessionActivity(false))
}
