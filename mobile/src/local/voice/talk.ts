// Calling Impulse inside the app: the person speaks, the phone's own recognition turns it into words, Impulse
// answers in the chat as it does to any message, and the phone's own voice reads the answer out. Then it listens
// again. Everything said is in the conversation afterwards, as a call there is. Nothing leaves the phone.
import { useSyncExternalStore } from 'react'
import * as Speech from 'expo-speech'
import { getLocales } from 'expo-localization'
import { onLive } from '@/lib/live'
import { messages } from '../db/repo'
import { handle } from '../routes'
import { recognition } from './recorder'

export type TalkAt = 'off' | 'listening' | 'thinking' | 'speaking' | 'muted' | 'cannot'
let at: TalkAt = 'off'
let heard = ''
const watching = new Set<() => void>()
function set(next: TalkAt, words = heard) {
  at = next
  heard = words
  for (const f of [...watching]) f()
}
// The same object for the same state, so the screen draws only when something changed.
let last: { at: TalkAt; heard: string } = { at, heard }
const snapshot = () => (last.at === at && last.heard === heard ? last : (last = { at, heard }))
export const useTalkState = () => useSyncExternalStore((f) => (watching.add(f), () => void watching.delete(f)), snapshot, snapshot)

const lang = () => getLocales()[0]?.languageTag ?? 'en-US'
let subs: Array<{ remove(): void }> = []
let offLive: (() => void) | undefined

/** Starts the call: asks for the microphone, then listens. */
export async function startTalk(): Promise<void> {
  const r = recognition()
  if (!r) return set('cannot')
  const p = await r.ExpoSpeechRecognitionModule.requestPermissionsAsync()
  if (!p.granted) return set('cannot')
  const m = r.ExpoSpeechRecognitionModule
  subs = [
    m.addListener('result', (e: { isFinal: boolean; results: Array<{ transcript: string }> }) => {
      const t = e.results[0]?.transcript ?? ''
      if (at === 'listening') set('listening', t)
      if (e.isFinal && t.trim() && at === 'listening') void send(t.trim())
    }),
    m.addListener('end', () => {
      // A pause with nothing said ends the recognizer on some phones: it listens again.
      if (at === 'listening') listen()
    }),
  ]
  listen()
}

function listen() {
  const m = recognition()?.ExpoSpeechRecognitionModule
  if (!m) return
  set('listening', '')
  m.start({ lang: lang(), interimResults: true, continuous: false, requiresOnDeviceRecognition: m.supportsOnDeviceRecognition(), addsPunctuation: true })
}

/** Sends what was said as a message, waits for Impulse's answer, and reads it out. */
async function send(words: string) {
  recognition()?.ExpoSpeechRecognitionModule.stop()
  set('thinking', words)
  const before = new Date().toISOString()
  await handle('POST', '/chat/send', { id: `call-${Date.now()}`, text: words })
  const answer = await new Promise<string>((resolve) => {
    const look = async () => {
      const recent = await messages.recent(4)
      const reply = recent.find((x) => x.sender === 'impulse' && x.at > before)
      if (reply) {
        offLive?.()
        resolve(reply.text)
      }
    }
    offLive = onLive((e) => void ((e.t === 'thread' || e.t === 'ready') && look()))
  })
  if ((at as TalkAt) === 'off') return
  set('speaking', words)
  Speech.speak(answer.replace(/https?:\/\/\S+/g, 'the link in the chat'), { language: lang(), onDone: () => (at === 'speaking' ? listen() : undefined), onStopped: () => undefined })
}

/** Stops listening for a moment, or listens again. */
export function muteTalk(muted: boolean) {
  if (muted) {
    recognition()?.ExpoSpeechRecognitionModule.abort()
    Speech.stop()
    set('muted', '')
  } else listen()
}

/** Ends the call. */
export function endTalk() {
  set('off', '')
  offLive?.()
  Speech.stop()
  recognition()?.ExpoSpeechRecognitionModule.abort()
  subs.forEach((s) => s.remove())
  subs = []
}
