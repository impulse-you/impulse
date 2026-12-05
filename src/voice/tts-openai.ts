// OpenAI's gpt-4o-mini-tts as the voice-note engine (tts.ts). It read Impulse's notes until Google's Gemini TTS
// took over, and it shuts down on 6 January 2027. OpenAI names only its live Realtime API as the successor, which
// does not make a file from text (developers.openai.com/api/docs/deprecations).
import type { SpeechEngine } from './tts.ts'
import { speak, TTS_MODEL } from './speech.ts'
import { genderOf, noteVoice } from './persona.ts'

/**
 * OpenAI's thirteen voices. OpenAI describes none of them: the words on how each sounds are how it is heard.
 * marin and cedar are the two OpenAI recommends for the best quality.
 */
const SOUNDS: Array<[string, string]> = [
  ['alloy', 'even and neutral'],
  ['ash', 'clear and warm'],
  ['ballad', 'soft and expressive'],
  ['coral', 'warm and friendly'],
  ['echo', 'calm and steady'],
  ['fable', 'lively, like a storyteller'],
  ['nova', 'bright and upbeat'],
  ['onyx', 'deep and low'],
  ['sage', 'calm and soft-spoken'],
  ['shimmer', 'light and gentle'],
  ['verse', 'animated and expressive'],
  ['marin', 'natural and clear'],
  ['cedar', 'natural and warm'],
]

export const openai: SpeechEngine = {
  name: 'openai',
  model: TTS_MODEL,
  voices: SOUNDS.map(([id, sound]) => ({ id, gender: genderOf(id)!, sound })),
  defaultVoice: noteVoice,
  // 4,096 characters and 2,000 tokens a call; by hand, 4,000 English and 3,000 Hindi characters were read whole.
  partChars: () => 1500,
  // Opus at 72 kbps and MP3 at 128 kbps, at the slowest speech seen (Hindi, about 11 characters a second).
  bytesPerChar: { ogg: 900, mp3: 1500 },
  speak: (text, o) => speak(text, o.style, o.voice, o.format === 'mp3' ? 'mp3' : 'opus'),
}
