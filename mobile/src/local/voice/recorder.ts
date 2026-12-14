// A voice note recorded through the phone's own speech recognition, on the phone where it can: one pass gives both
// the recording (kept as a WAV file, which the bubble plays) and what was said (which Impulse reads, since the model
// reads text). Shaped like expo-audio's recorder, so the composer keeps its own buttons and steps. Expo Go carries no
// speech recognition, so there the composer keeps expo-audio's recorder and the note has no words.
import { useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import { isRunningInExpoGo } from 'expo'
import { getLocales } from 'expo-localization'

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

/** The language the phone is set to, which speech is heard in. */
export const speechLang = () => getLocales()[0]?.languageTag ?? 'en-US'

/**
 * Whether the phone can hear speech in `lang` on the phone itself. Speech is only ever heard there, never sent to a
 * service, so a phone without it has no voice notes. An Android phone that can but lacks the language's pack is asked
 * to fetch it (it shows its own dialog), and the answer is "fetching" until it has.
 */
export type Hearing = 'ready' | 'fetching' | 'none'
export async function speechReady(lang = speechLang()): Promise<Hearing> {
  const m = recognition()?.ExpoSpeechRecognitionModule
  if (!m || !m.supportsOnDeviceRecognition()) return 'none'
  if (Platform.OS !== 'android') return 'ready'
  const same = (l: string) => l.toLowerCase().replace('_', '-') === lang.toLowerCase()
  try {
    const { installedLocales, locales } = await m.getSupportedLocales({})
    if (installedLocales.some(same)) return 'ready'
    // Android 12 and earlier list nothing: there the recognizer itself says whether it can.
    if (!locales.length && !installedLocales.length) return 'ready'
    // The phone asks the person and downloads on its own; its answer comes only when the download ends, so it is not
    // waited for here.
    m.androidTriggerOfflineModelDownload({ locale: lang }).catch(() => undefined)
    return 'fetching'
  } catch {
    return 'ready'
  }
}

/** What the person is told when speech cannot be heard yet, or at all. Shared by voice notes and calls. */
export const HEARING_WORDS = {
  fetching: 'Your phone is getting what it needs to understand speech in your language. Try again once it has finished.',
  none: 'This phone cannot turn speech into words on the phone itself, so Impulse cannot hear you. You can type instead.',
  failed: 'Impulse could not hear that. Please try again.',
} as const

/** Volume as the recognizer reports it (-2 to 10) as decibels, the way expo-audio's metering reads. */
export const meteringOf = (volume: number) => Math.max(-60, Math.min(0, -60 + (volume + 2) * 5))

export interface SpeechRecorder {
  prepareToRecordAsync(): Promise<void>
  record(): void
  stop(): Promise<void>
  uri: string | null
  transcript: string
  /** The recognizer stopped with an error, rather than the person stopping it. */
  failed: boolean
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
  const failed = useRef(false)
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
      // Nothing said is not a failure: the note is simply too short. Anything else is.
      m.addListener('error', (e: { error: string }) => void (failed.current = e.error !== 'no-speech' && e.error !== 'aborted')),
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
      failed.current = false
      setDuration(0)
    },
    record() {
      const m = recognition()!.ExpoSpeechRecognitionModule
      started.current = Date.now()
      setRecording(true)
      m.start({
        lang: lang ?? speechLang(),
        interimResults: true,
        continuous: true,
        requiresOnDeviceRecognition: true,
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
    get failed() {
      return failed.current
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
