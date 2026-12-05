// The voices a voice note can be read in, and each person's choice of one. Instinct lets people pick from about
// thirty, and for many of its users voice is the main way they use it. Impulse's notes are read by OpenAI's speech
// model (voice/speech.ts), which has the thirteen below. Its accent is steered apart from the voice (accent.ts),
// so "a female British voice" is a woman's voice with a British accent.
//
// OpenAI describes none of its voices. Whether each is a man's or a woman's comes from persona.ts, and the few
// words on how each one sounds are how it is heard, there so that "a deeper voice" can be found. Settings plays a
// sample of each, so nobody has to go by the words.
//
// The choice is kept with the person's other preferences (users.proactive, beside the pace they set) as
// { voice: { id, accent } }, either part left out for the default. Calls keep the call voice (persona.ts).
import { users } from '../db/repo.ts'
import { ACCENT_NAMES, accentNameFor, accentPlace, accentStyle, voiceNoteStyle } from './accent.ts'
import { genderOf, noteVoice, persona, type Gender } from './persona.ts'

export interface Voice {
  id: string
  gender: Gender
  /** How it sounds, as heard. */
  sound: string
}

/** OpenAI's order. marin and cedar are the two OpenAI recommends for the best quality. */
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
  ['marin', 'natural and clear, one of the two clearest'],
  ['cedar', 'natural and warm, one of the two clearest'],
]
export const VOICES: Voice[] = SOUNDS.map(([id, sound]) => ({ id, gender: genderOf(id)!, sound }))

/** A listed voice by name, however it is typed. */
export const findVoice = (name: unknown): Voice | undefined => VOICES.find((v) => v.id === String(name ?? '').trim().toLowerCase())
/** A listed accent by name ("british", "British accent"). */
export const findAccent = (name: unknown): string | undefined => {
  const want = String(name ?? '').trim().toLowerCase().replace(/\s+accent$/, '')
  return ACCENT_NAMES.find((a) => a.toLowerCase() === want)
}

export interface VoiceChoice {
  voice?: string
  accent?: string
}

/** What the person chose. A stored voice or accent that is no longer offered is ignored, so the default applies. */
export function voiceChoice(u: { proactive?: unknown } | null | undefined): VoiceChoice {
  const v = (u?.proactive as { voice?: { id?: unknown; accent?: unknown } } | null | undefined)?.voice
  const voice = findVoice(v?.id)?.id
  const accent = findAccent(v?.accent)
  return { ...(voice ? { voice } : {}), ...(accent ? { accent } : {}) }
}

type Person = { proactive?: unknown; country?: string | null; phone?: string }

/** The voice a note to this person is read in: theirs, else the one notes are read in for everyone. */
export const noteVoiceFor = (u: Person): string => voiceChoice(u).voice ?? noteVoice()

/** The accent a note to them is spoken in: the one they chose, else the one where they live. */
export const accentOf = (u: Person): string | undefined => voiceChoice(u).accent ?? accentNameFor(u.country, u.phone)

/** How a note to them should sound: a style asked for this note, else their chosen accent, else the local one. */
export function noteStyleFor(u: Person, asked?: string): string | undefined {
  if (asked) return asked
  const chosen = voiceChoice(u).accent
  if (!chosen) return voiceNoteStyle(u.country, u.phone)
  return accentStyle(chosen, chosen === accentNameFor(u.country, u.phone) ? accentPlace(u.country, u.phone) : 'there')
}

/** "a, b and c". */
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : (xs[0] ?? ''))

/** Words that mean "go back to the default". */
const DEFAULT = /^(|default|usual|normal|local|my own|none|reset)$/i

/**
 * Saves a person's choice. `voice` and `accent` left out stay as they are; "" or "default" goes back to the
 * default. Anything not offered is refused, in words that can be shown to the person as they are.
 */
export async function chooseVoice(userId: string, ask: { voice?: unknown; accent?: unknown }): Promise<{ ok: true; choice: VoiceChoice } | { ok: false; message: string }> {
  const now = voiceChoice(await users.byId(userId))
  const next: VoiceChoice = { ...now }
  if (ask.voice !== undefined && ask.voice !== null) {
    const said = String(ask.voice).trim()
    if (DEFAULT.test(said)) delete next.voice
    else {
      const v = findVoice(said)
      if (!v) return { ok: false, message: `There is no voice called "${said}". The voices are ${list(VOICES.map((x) => x.id))}.` }
      next.voice = v.id
    }
  }
  if (ask.accent !== undefined && ask.accent !== null) {
    const said = String(ask.accent).trim()
    if (DEFAULT.test(said)) delete next.accent
    else {
      const a = findAccent(said)
      if (!a) return { ok: false, message: `There is no accent called "${said}". The accents are ${list(ACCENT_NAMES)}.` }
      next.accent = a
    }
  }
  const stored = { ...(next.voice ? { id: next.voice } : {}), ...(next.accent ? { accent: next.accent } : {}) }
  await users.setPrefs(userId, { voice: Object.keys(stored).length ? stored : null })
  return { ok: true, choice: next }
}

const article = (name: string) => (/^[AEIOU]/i.test(name) ? 'an' : 'a')

/**
 * For the agent: which voice its notes to this person are read in. When that voice is of the other gender from
 * Impulse's own (persona.ts), the words of a note must match the voice that speaks them, as they do on calls.
 */
export function voiceLine(u: Person): string {
  const c = voiceChoice(u)
  const v = findVoice(c.voice ?? noteVoice())
  const id = c.voice ?? noteVoice()
  const which = v ? `${id} (${v.gender === 'male' ? "a man's" : "a woman's"} voice, ${v.sound})` : id
  const accent = c.accent ? ` with ${article(c.accent)} ${c.accent} accent` : ''
  let line = `Your voice notes to them are read in ${which}${accent}, ${c.voice || c.accent ? 'as they chose' : 'the default'}. They can choose another by asking you (set_voice) or in Settings.`
  const me = persona()
  if (v && me && v.gender !== me) line += ` In the words of a voice note, speak of yourself as a ${v.gender === 'male' ? 'man' : 'woman'}, to match that voice. In chat and on calls you stay as you are.`
  return line
}
