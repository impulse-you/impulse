// Calling Impulse inside the app: the person speaks, the phone's own recognition turns it into words, Impulse
// answers in the chat as it does to any message, and the phone's own voice reads the answer out. Then it listens
// again. Everything said is in the conversation afterwards, as a call there is. Nothing leaves the phone.
//
// Muting stops the listening only: an answer already coming is still read out, and the call then waits, muted,
// until the person unmutes.
import { useSyncExternalStore } from 'react'
import * as Speech from 'expo-speech'
import { onLive } from '@/lib/live'
import { messages } from '../db/repo'
import { handle } from '../routes'
import { recognition, speechLang, speechReady } from './recorder'

/**
 * Where a call is. `cannot`: this build has no speech recognition (Expo Go). `denied`: the microphone was refused.
 * `fetching` and `none`: the phone is getting its speech pack for the language, or cannot hear speech on the phone.
 */
export type TalkAt = 'off' | 'listening' | 'thinking' | 'speaking' | 'cannot' | 'denied' | 'fetching' | 'none'
export interface Talk { at: TalkAt; heard: string; muted: boolean }

/** How long a call waits for Impulse's answer before it says the answer will be in the chat, and listens again. */
export const ANSWER_WAIT_MS = 90_000
/** Said aloud when the answer takes longer than that. */
export const STILL_THINKING = 'This is taking me a while. My answer will be in the chat.'

let now: Talk = { at: 'off', heard: '', muted: false }
const watching = new Set<() => void>()
function set(next: Partial<Talk>) {
  now = { ...now, ...next }
  for (const f of [...watching]) f()
}
export const talkNow = () => now
export const useTalkState = () => useSyncExternalStore((f) => (watching.add(f), () => void watching.delete(f)), talkNow, talkNow)

const lang = speechLang
let subs: Array<{ remove(): void }> = []
let stopWaiting: (() => void) | undefined

/** Starts the call: asks for the microphone, then listens. */
export async function startTalk(): Promise<void> {
  const r = recognition()
  if (!r) return set({ at: 'cannot' })
  const m = r.ExpoSpeechRecognitionModule
  const p = await m.requestPermissionsAsync()
  if (!p.granted) return set({ at: 'denied' })
  const hearing = await speechReady(lang())
  if (hearing !== 'ready') return set({ at: hearing })
  set({ at: 'listening', heard: '', muted: false })
  subs = [
    m.addListener('result', (e: { isFinal: boolean; results: Array<{ transcript: string }> }) => {
      if (now.at !== 'listening') return
      const t = e.results[0]?.transcript ?? ''
      set({ heard: t })
      if (e.isFinal && t.trim()) void send(t.trim()).catch(() => listen())
    }),
    m.addListener('end', () => {
      // A pause with nothing said ends the recognizer on some phones: it listens again.
      if (now.at === 'listening' && !now.muted) listen()
    }),
  ]
  listen()
}

function listen() {
  const m = recognition()?.ExpoSpeechRecognitionModule
  if (!m || now.at === 'off') return
  set({ at: 'listening', heard: '' })
  if (now.muted) return
  m.start({ lang: lang(), interimResults: true, continuous: false, requiresOnDeviceRecognition: true, addsPunctuation: true })
}

/** Impulse's next answer after `since`, or nothing if none comes within the wait or the call ends. */
function answerAfter(since: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    let done = false
    let off = () => undefined as void
    const finish = (text: string | undefined) => {
      if (done) return
      done = true
      clearTimeout(timer)
      off()
      stopWaiting = undefined
      resolve(text)
    }
    const look = async () => {
      const reply = (await messages.recent(4)).find((x) => x.sender === 'impulse' && x.at > since)
      if (reply) finish(reply.text)
    }
    off = onLive((e) => void ((e.t === 'thread' || e.t === 'ready') && look().catch(() => undefined)))
    const timer = setTimeout(() => finish(undefined), ANSWER_WAIT_MS)
    stopWaiting = () => finish(undefined)
    void look().catch(() => undefined)
  })
}

/** Sends what was said as a message, waits for Impulse's answer, and reads it out. */
async function send(words: string) {
  recognition()?.ExpoSpeechRecognitionModule.stop()
  set({ at: 'thinking', heard: words })
  const since = new Date().toISOString()
  await handle('POST', '/chat/send', { id: `call-${Date.now()}`, text: words }, undefined)
  const answer = await answerAfter(since)
  if (now.at === 'off') return
  set({ at: 'speaking' })
  const out = answer === undefined ? STILL_THINKING : answer.replace(/https?:\/\/\S+/g, 'the link in the chat')
  Speech.speak(out, { language: lang(), onDone: () => (now.at === 'speaking' ? listen() : undefined) })
}

/** Stops listening, or listens again. An answer on its way is still read out. */
export function muteTalk(muted: boolean) {
  if (now.at !== 'listening' && now.at !== 'thinking' && now.at !== 'speaking') return
  set({ muted })
  if (muted) {
    recognition()?.ExpoSpeechRecognitionModule.abort()
    if (now.at === 'listening') set({ heard: '' })
  } else if (now.at === 'listening') listen()
}

/** Ends the call. */
export function endTalk() {
  set({ at: 'off', heard: '', muted: false })
  stopWaiting?.()
  Speech.stop()
  recognition()?.ExpoSpeechRecognitionModule.abort()
  subs.forEach((s) => s.remove())
  subs = []
}
