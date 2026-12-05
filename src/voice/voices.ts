// Each person's choice of the voice their voice notes are read in. Instinct lets people pick from about thirty, and
// for many of its users voice is the main way they use it. The voices are those of the speech engine (tts.ts): Google's
// Gemini TTS has thirty. Accent is steered apart from the voice (accent.ts), so "a female British voice" is a woman's
// voice with a British accent.
//
// The choice is kept with the person's other preferences (users.proactive, beside the pace they set) as
// { voice: { id, accent } }, either part left out for the default. Calls with the person use it too (calls.ts); calls to a business keep
// the call voice (persona.ts).
import { users } from '../db/repo.ts'
import { ACCENT_NAMES, accentNameFor, accentPlace, accentStyle, voiceNoteStyle } from './accent.ts'
import { genderOf, persona, type Gender } from './persona.ts'
import { engine, type Voice } from './tts.ts'

export type { Voice }

/** The voices of the engine that reads voice notes. */
export const voices = (): Voice[] => engine().voices

/** A listed voice by name, however it is typed. */
export const findVoice = (name: unknown): Voice | undefined => voices().find((v) => v.id === String(name ?? '').trim().toLowerCase())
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

/**
 * Who Impulse is to this person: a woman if they chose a woman's voice, a man if a man's, else who it is to everyone
 * (persona.ts). Their chat, tasks, voice notes and calls all go by it, so changing the voice changes all of them.
 */
export const personaFor = (u: { proactive?: unknown } | null | undefined): Gender | undefined => genderOf(voiceChoice(u).voice) ?? persona()

/** The voice a note to this person is read in: theirs, else the one notes are read in for everyone. */
export const noteVoiceFor = (u: Person): string => voiceChoice(u).voice ?? engine().defaultVoice()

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
      if (!v) return { ok: false, message: `There is no voice called "${said}". The voices are ${list(voices().map((x) => x.id))}.` }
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
 * For the agent: which voice its notes to this person are read in. A voice they chose is also who Impulse is to them
 * (personaFor). Only the default note voice can differ from that, when it is set by hand: then the words of a note
 * must match the voice that speaks them, as they do on calls.
 */
export function voiceLine(u: Person): string {
  const c = voiceChoice(u)
  const id = c.voice ?? engine().defaultVoice()
  const v = findVoice(id)
  const which = v ? `${id} (${v.gender === 'male' ? "a man's" : "a woman's"} voice, ${v.sound})` : id
  const accent = c.accent ? ` with ${article(c.accent)} ${c.accent} accent` : ''
  let line = `Your voice notes to them are read in ${which}${accent}, ${c.voice || c.accent ? 'as they chose' : 'the default'}. They can choose another by asking you (set_voice) or in Settings.`
  const me = personaFor(u)
  if (v && me && v.gender !== me) line += ` In the words of a voice note, speak of yourself as a ${v.gender === 'male' ? 'man' : 'woman'}, to match that voice. In chat and on calls you stay as you are.`
  return line
}
