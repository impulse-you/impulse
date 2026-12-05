// The speech engine that reads voice notes, behind one small interface, so moving to another is one file.
//
// Google's Gemini TTS reads them (tts-google.ts). OpenAI's gpt-4o-mini-tts (tts-openai.ts) read them before and shuts
// down on 6 January 2027; IMPULSE_TTS=openai picks it until then. Calls are read by neither: they run on Gemini Live
// (gemini.ts), and so does what calls sound like.
import type { AudioFormat } from './audio.ts'
import type { Gender } from './persona.ts'
import { google } from './tts-google.ts'
import { openai } from './tts-openai.ts'

export interface Voice {
  /** Its name, in lower case. */
  id: string
  gender: Gender
  /** How it sounds, in a few words. */
  sound: string
}

export interface SpeakOptions {
  voice: string
  /** Language, accent and tone, in words. */
  style?: string | undefined
  /** What is known of the person's language and country, for engines that are told the language. */
  language?: string | null | undefined
  country?: string | null | undefined
  format: AudioFormat
}

export interface SpeechEngine {
  name: string
  /** The model, named in stored samples, so a change of model makes new ones. */
  model: string
  voices: Voice[]
  /** The voice notes are read in for someone who has chosen none. */
  defaultVoice(): string
  /** The longest part of `text` one call takes, in characters. */
  partChars(text: string): number
  /** The most bytes a character of speech takes in each format, to size parts to what a channel takes. */
  bytesPerChar: Record<AudioFormat, number>
  /** Reads `text` aloud, as a whole file in `format`. */
  speak(text: string, o: SpeakOptions): Promise<Uint8Array>
}

export const engine = (): SpeechEngine => (process.env.IMPULSE_TTS === 'openai' ? openai : google)
