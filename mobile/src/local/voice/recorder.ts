// A voice note recorded through the phone's own speech recognition, on the phone where it can: one pass gives both
// the recording (kept as a WAV file, which the bubble plays) and what was said (which Impulse reads, since the model
// reads text). Shaped like expo-audio's recorder, so the composer keeps its own buttons and steps. Expo Go carries no
// speech recognition, so there the composer keeps expo-audio's recorder and the note has no words.
import { useEffect, useRef, useState } from 'react'
import { isRunningInExpoGo } from 'expo'

type Recognition = typeof import('expo-speech-recognition')
let lib: Recognition | undefined | null
/** The library, in the app's own build only (loaded here, never at the top of a file). */
export function recognition(): Recognition | undefined {
  if (lib === undefined) {
    if (isRunningInExpoGo()) lib = null
    else {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        lib = require('expo-speech-recognition') as Recognition
      } catch {
        lib = null
      }
    }
  }
  return lib ?? undefined
}

export const canListen = () => !!recognition()

/** Volume as the recognizer reports it (-2 to 10) as decibels, the way expo-audio's metering reads. */
export const meteringOf = (volume: number) => Math.max(-60, Math.min(0, -60 + (volume + 2) * 5))

export interface SpeechRecorder {
  prepareToRecordAsync(): Promise<void>
  record(): void
  stop(): Promise<void>
  uri: string | null
  transcript: string
}

/** The recorder and its state, as the composer reads them from expo-audio. */
export function useSpeechRecorder(lang?: string): { recorder: SpeechRecorder; state: { isRecording: boolean; durationMillis: number; metering: number } } {
  const [isRecording, setRecording] = useState(false)
  const [durationMillis, setDuration] = useState(0)
  const [metering, setMetering] = useState(-60)
  const started = useRef(0)
  const said = useRef<string[]>([])
  const interim = useRef('')
  const uri = useRef<string | null>(null)
  const ended = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    const r = recognition()
    if (!r) return
    const m = r.ExpoSpeechRecognitionModule
    const subs = [
      m.addListener('result', (e: { isFinal: boolean; results: Array<{ transcript: string }> }) => {
        const t = e.results[0]?.transcript ?? ''
        if (e.isFinal) {
          if (t) said.current.push(t)
          interim.current = ''
        } else interim.current = t
      }),
      m.addListener('volumechange', (e: { value: number }) => setMetering(meteringOf(e.value))),
      m.addListener('audioend', (e: { uri: string | null }) => void (uri.current = e.uri ?? uri.current)),
      m.addListener('end', () => {
        setRecording(false)
        ended.current?.()
        ended.current = undefined
      }),
    ]
    return () => subs.forEach((s) => s.remove())
  }, [])

  useEffect(() => {
    if (!isRecording) return
    const t = setInterval(() => setDuration(Date.now() - started.current), 100)
    return () => clearInterval(t)
  }, [isRecording])

  const recorder: SpeechRecorder = {
    async prepareToRecordAsync() {
      said.current = []
      interim.current = ''
      uri.current = null
      setDuration(0)
    },
    record() {
      const m = recognition()!.ExpoSpeechRecognitionModule
      started.current = Date.now()
      setRecording(true)
      m.start({
        ...(lang ? { lang } : {}),
        interimResults: true,
        continuous: true,
        requiresOnDeviceRecognition: m.supportsOnDeviceRecognition(),
        addsPunctuation: true,
        recordingOptions: { persist: true },
        volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
      })
    },
    async stop() {
      const m = recognition()?.ExpoSpeechRecognitionModule
      if (!m) return
      await new Promise<void>((resolve) => {
        ended.current = resolve
        m.stop()
        // Some phones end without saying so: the note is kept after a moment either way.
        setTimeout(resolve, 2500)
      })
    },
    get uri() {
      return uri.current
    },
    get transcript() {
      return [...said.current, interim.current].filter(Boolean).join(' ').trim()
    },
  }
  return { recorder, state: { isRecording, durationMillis, metering } }
}

/** The phone's question about the microphone and speech recognition, answered as expo-audio's is. */
export async function askToListen(): Promise<{ granted: boolean; canAskAgain: boolean }> {
  const r = recognition()
  if (!r) return { granted: false, canAskAgain: false }
  const p = await r.ExpoSpeechRecognitionModule.requestPermissionsAsync()
  return { granted: p.granted, canAskAgain: p.canAskAgain }
}
