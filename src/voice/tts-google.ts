// Google's Gemini TTS as the voice-note engine (tts.ts), through the Cloud Text-to-Speech API with Impulse's own
// service account (gcp.ts). It took over from OpenAI's gpt-4o-mini-tts, which shuts down on 6 January 2027 with no
// successor that makes a file from text. Why this model (docs.cloud.google.com/text-to-speech/docs/gemini-tts):
// - gemini-2.5-flash-tts is generally available (release notes, 30 September 2025), with no retirement announced.
// - Hindi (hi-IN) and English as spoken in India and the US (en-IN, en-US) are generally available for it. Read
//   back by a transcriber, its Hindi came out as close to the words as OpenAI's, and its English 96% word for word.
// - It returns OGG/Opus and MP3 itself, which audio.ts joins without re-encoding. The newer Gemini 3.8 TTS returns
//   only WAV, which would need an encoder the server does not have.
// - It has thirty voices, each described by Google in a word, against OpenAI's thirteen. Instinct offers about thirty.
// - Google's Gemini API lists Gemini 2.5 Flash TTS at $0.50 a million tokens of text in and $10 a million of sound
//   out, against OpenAI's $0.60 and $12 for gpt-4o-mini-tts (ai.google.dev/gemini-api/docs/pricing).
// It is slower: by hand, 500 characters took 24 seconds and 1,500 up to two minutes, where OpenAI took about 16.
import { accessToken } from '../gcp.ts'
import type { SpeakOptions, SpeechEngine } from './tts.ts'
import { genderOf, geminiVoice, persona } from './persona.ts'
import { fetchWith } from '../http.ts'

export const GOOGLE_TTS_MODEL = process.env.IMPULSE_GOOGLE_TTS_MODEL ?? 'gemini-2.5-flash-tts'

const API = 'https://texttospeech.googleapis.com/v1/text:synthesize'

/** The network and the access token. Tests put stand-ins here: no test reaches Google. */
export const googleIO = {
  fetch: (url: string, init: RequestInit): Promise<Response> => fetchWith('tts', url, init),
  token: (): Promise<string> => accessToken(),
}

/** The thirty voices, in Google's order, each with the word Google describes it by. */
const SOUNDS: Array<[string, string]> = [
  ['zephyr', 'bright'], ['puck', 'upbeat'], ['charon', 'informative'], ['kore', 'firm'], ['fenrir', 'excitable'],
  ['leda', 'youthful'], ['orus', 'firm'], ['aoede', 'breezy'], ['callirrhoe', 'easy-going'], ['autonoe', 'bright'],
  ['enceladus', 'breathy'], ['iapetus', 'clear'], ['umbriel', 'easy-going'], ['algieba', 'smooth'], ['despina', 'smooth'],
  ['erinome', 'clear'], ['algenib', 'gravelly'], ['rasalgethi', 'informative'], ['laomedeia', 'upbeat'], ['achernar', 'soft'],
  ['alnilam', 'firm'], ['schedar', 'even'], ['gacrux', 'mature'], ['pulcherrima', 'forward'], ['achird', 'friendly'],
  ['zubenelgenubi', 'casual'], ['vindemiatrix', 'gentle'], ['sadachbia', 'lively'], ['sadaltager', 'knowledgeable'], ['sulafat', 'warm'],
]
const VOICES = SOUNDS.map(([id, sound]) => ({ id, gender: genderOf(id)!, sound }))

/**
 * The language the words are read as. Devanagari is Hindi unless the person's language says otherwise; Latin script
 * from someone who writes English or Hindi is English, as spoken in India for someone there. Any other language is
 * named with their country. The accent itself is asked for in the prompt (accent.ts).
 */
export function languageFor(text: string, language?: string | null, country?: string | null): string {
  const [lang = '', region] = String(language ?? '').toLowerCase().split('-')
  const devanagari = /[ऀ-ॿ]/.test(text)
  const india = String(country ?? '').toUpperCase() === 'IN'
  if (!lang || lang === 'en' || lang === 'hi') return devanagari ? 'hi-IN' : india || lang === 'hi' ? 'en-IN' : 'en-US'
  return `${lang}-${(region || country || lang).toUpperCase()}`
}

async function synthesize(text: string, o: SpeakOptions, languageCode: string): Promise<Response> {
  return googleIO.fetch(API, {
    method: 'POST',
    headers: { authorization: `Bearer ${await googleIO.token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      input: { prompt: `Speak naturally, like a friendly assistant leaving a voice note.${o.style ? ` ${o.style}` : ''}`, text },
      voice: { languageCode, name: o.voice.charAt(0).toUpperCase() + o.voice.slice(1), modelName: GOOGLE_TTS_MODEL },
      audioConfig: { audioEncoding: o.format === 'mp3' ? 'MP3' : 'OGG_OPUS' },
    }),
  })
}

export const google: SpeechEngine = {
  name: 'google',
  model: GOOGLE_TTS_MODEL,
  voices: VOICES,
  // The voice calls are taken in, so a note sounds like the Impulse they speak to.
  defaultVoice: () => {
    const call = geminiVoice().toLowerCase()
    return VOICES.some((v) => v.id === call) ? call : persona() === 'female' ? 'kore' : 'charon'
  },
  // The text of one request may be 4,000 bytes. A character outside ASCII takes up to three (Devanagari does).
  partChars: (text) => (/[^\x00-\x7f]/.test(text) ? 1250 : 1500),
  // Opus and MP3 both at about 33 kbps, at the slowest speech seen (about 14 characters a second), rounded up.
  bytesPerChar: { ogg: 300, mp3: 300 },
  async speak(text, o) {
    let r = await synthesize(text, o, languageFor(text, o.language, o.country))
    // A language Google does not read is not a reason to send nothing: the model reads the words as written.
    if (r.status === 400) {
      const why = await r.clone().text()
      if (/language/i.test(why)) r = await synthesize(text, o, 'en-US')
    }
    const d = (await r.json().catch(() => ({}))) as { audioContent?: string; error?: { message?: string } }
    if (!r.ok || !d.audioContent) throw new Error(`speech ${r.status}: ${d.error?.message ?? 'no audio'}`)
    return new Uint8Array(Buffer.from(d.audioContent, 'base64'))
  },
}
