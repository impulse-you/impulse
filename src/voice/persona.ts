// Who Impulse sounds like, and so how it speaks of itself (R12.7). In many
// languages a speaker's own words show their gender (Hindi "main karunga" for
// a man, "main karungi" for a woman). Impulse spoke with a man's voice on
// calls and called itself a woman, because nothing told it which it was.
//
// The voice decides. Each voice is listed here as a man's or a woman's, and
// everything else follows from the one in use: what a call's instructions say,
// how it writes of itself in chat, and which voice reads a voice note or
// stands in when the first voice engine cannot start. Change the voice and
// the rest changes with it. A voice that is not listed is never guessed at.

export type Gender = 'male' | 'female'

/** Gemini Live's voices, as Google's own table of them gives each one's gender. */
const GEMINI: Record<string, Gender> = {
  achernar: 'female', aoede: 'female', autonoe: 'female', callirrhoe: 'female', despina: 'female', erinome: 'female', gacrux: 'female',
  kore: 'female', laomedeia: 'female', leda: 'female', pulcherrima: 'female', sulafat: 'female', vindemiatrix: 'female', zephyr: 'female',
  achird: 'male', algenib: 'male', algieba: 'male', alnilam: 'male', charon: 'male', enceladus: 'male', fenrir: 'male', iapetus: 'male',
  orus: 'male', puck: 'male', rasalgethi: 'male', sadachbia: 'male', sadaltager: 'male', schedar: 'male', umbriel: 'male', zubenelgenubi: 'male',
}
/** OpenAI's voices. OpenAI publishes no gender for them: these are as they are heard. */
const OPENAI: Record<string, Gender> = {
  alloy: 'female', coral: 'female', marin: 'female', nova: 'female', sage: 'female', shimmer: 'female',
  ash: 'male', ballad: 'male', cedar: 'male', echo: 'male', fable: 'male', onyx: 'male', verse: 'male',
}

/** Whether a voice is a man's or a woman's; undefined for one that is not listed. */
export const genderOf = (voice: string | undefined): Gender | undefined => GEMINI[String(voice ?? '').trim().toLowerCase()] ?? OPENAI[String(voice ?? '').trim().toLowerCase()]

/** The engine calls run on: Gemini Live, or OpenAI's realtime model. */
export const voiceEngine = (): 'gemini' | 'openai' => (process.env.IMPULSE_VOICE_ENGINE === 'gemini' ? 'gemini' : 'openai')
export const geminiVoice = () => process.env.IMPULSE_GEMINI_VOICE ?? 'Charon'

/** IMPULSE_VOICE_GENDER settles it by hand, for a voice that is not listed here. */
const forced = (): Gender | undefined => (process.env.IMPULSE_VOICE_GENDER === 'male' || process.env.IMPULSE_VOICE_GENDER === 'female' ? process.env.IMPULSE_VOICE_GENDER : undefined)

/** Impulse's gender: that of the voice it takes calls in. Undefined when that voice is not listed and none was set by hand. */
export const persona = (): Gender | undefined => forced() ?? genderOf(voiceEngine() === 'gemini' ? geminiVoice() : process.env.IMPULSE_VOICE ?? 'marin')

/**
 * OpenAI's realtime voice: the one asked for, else one that matches who Impulse is. It is also the stand-in
 * when Gemini cannot start a call, so a call must not come out in a woman's voice from an assistant that is
 * otherwise a man.
 */
export const openaiVoice = () => process.env.IMPULSE_VOICE ?? (persona() === 'male' ? 'cedar' : 'marin')

/** The voice that reads a voice note to someone who has not chosen one (voices.ts). */
export const noteVoice = () => process.env.IMPULSE_NOTE_VOICE ?? (persona() === 'male' ? 'ash' : 'alloy')

const SAY: Record<Gender, string> = {
  male: `a man's. Wherever a language marks the speaker's own gender, speak of yourself as a man: in Hindi "main bhej dunga" and "main aaya tha", never "dungi" or "aayi thi"; and the same in Gujarati, Marathi, Punjabi, Urdu, Arabic, Hebrew, Russian, Spanish, French and every other such language`,
  female: `a woman's. Wherever a language marks the speaker's own gender, speak of yourself as a woman: in Hindi "main bhej dungi" and "main aayi thi", never "dunga" or "aaya tha"; and the same in Gujarati, Marathi, Punjabi, Urdu, Arabic, Hebrew, Russian, Spanish, French and every other such language`,
}
const warned = new Set<string>()

/**
 * The line a call's instructions end with, for the voice that call is spoken in. `gender` is given on a call with a
 * person who chose a voice (voices.ts personaFor), so the call says what their chat and voice notes say.
 */
export function genderLine(voice: string, gender?: Gender): string {
  const g = gender ?? forced() ?? genderOf(voice)
  if (g) return `\n- Your voice on this call is ${SAY[g]}.`
  if (!warned.has(voice)) {
    warned.add(voice)
    console.warn(`[voice] the voice "${voice}" is not listed as a man's or a woman's (src/voice/persona.ts); set IMPULSE_VOICE_GENDER or list it`)
  }
  return `\n- Wherever a language marks the speaker's own gender, choose words that do not show it when you can, and never switch between a man's and a woman's forms.`
}

/**
 * The same, for writing: Impulse is one assistant, so it writes as it sounds. Given the gender Impulse is to one
 * person (voices.ts personaFor), else the one it is to everyone. Empty when that is not known.
 */
export function selfLine(g: Gender | undefined = persona()): string {
  return g ? `On calls and in voice notes your voice is ${SAY[g]}. Write of yourself the same way in chat, even where your earlier messages were worded otherwise.` : ''
}
