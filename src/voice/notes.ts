// Voice notes Impulse sends: the words read in the voice and accent the person chose (voices.ts), stored, and
// sent where they are. Settings also plays a short sample of each voice, made once and kept.
import { randomUUID } from 'node:crypto'
import { speak, TTS_MODEL } from './speech.ts'
import { headObject, putObject } from '../storage/r2.ts'
import { mediaUrl } from '../storage/media.ts'
import { users, type User } from '../db/repo.ts'
import { route, sendToUser, type SendResult } from '../agent/outbox.ts'
import type { Origin } from '../agent/policy.ts'
import { accentStyle } from './accent.ts'
import { findAccent, findVoice, noteStyleFor, noteVoiceFor } from './voices.ts'

/** The speech model and storage. Tests put stand-ins here: no test reaches the real ones. */
export const voiceIO = {
  speak: (text: string, style?: string, voice?: string, format?: 'opus' | 'mp3'): Promise<Uint8Array> => speak(text, style, voice, format),
  put: (key: string, data: Uint8Array | string, type?: string): Promise<void> => putObject(key, data, type),
  has: async (key: string): Promise<boolean> => !!(await headObject(key)),
}

export interface NoteOptions {
  /** Language, accent and tone for this note only. */
  style?: string | undefined
  /** The channel the person last wrote on, to answer there. */
  channel?: string | undefined
  origin: Origin
  userScheduled?: boolean | undefined
  /** Something the person asked for: when no chat app can carry it, it goes by email (outbox.ts). */
  asked?: boolean | undefined
}

/**
 * Reads `text` in the person's voice and sends it. The person is read afresh: a voice chosen earlier in the same
 * turn ("use a deeper voice and say that again") must already be the one used.
 */
export async function sendVoiceNote(person: User, text: string, o: NoteOptions): Promise<SendResult> {
  const user = (await users.byId(person.id)) ?? person
  // Where it is going decides its format: an iPhone may not play OGG in a page, so the app gets MP3.
  const to = (await route(user, o.channel))?.channel
  const mp3 = to === 'app'
  const audio = await voiceIO.speak(text, noteStyleFor(user, o.style), noteVoiceFor(user), mp3 ? 'mp3' : 'opus')
  const key = `voice/${user.id}/${randomUUID()}.${mp3 ? 'mp3' : 'ogg'}`
  await voiceIO.put(key, audio, mp3 ? 'audio/mpeg' : 'audio/ogg')
  return sendToUser(user, { kind: 'voice_note', audio: { url: mediaUrl(key), mime: mp3 ? 'audio/mpeg' : 'audio/ogg' }, transcript: text }, { origin: o.origin, ...(to ? { channel: to } : {}), ...(o.userScheduled ? { userScheduled: true } : {}), ...(o.asked ? { asked: true } : {}) })
}

/** What a sample says. The same words for every voice, so they can be compared. */
const SAMPLE = "Hi, it's Impulse. This is how your voice notes will sound in this voice."

/** Samples being made right now, so two people opening Settings at once make one. */
const making = new Map<string, Promise<string>>()

/**
 * A link to a short sample of a voice in an accent (none for plain). Each is made the first time anyone asks for
 * it and kept in storage under the speech model's name, so it is made again only when the model changes. Only
 * listed voices and accents are ever made.
 */
export function voiceSample(voice: string, accent?: string): Promise<string> {
  const v = findVoice(voice)
  if (!v) return Promise.reject(new Error(`There is no voice called "${voice}".`))
  const a = accent === undefined ? undefined : findAccent(accent)
  if (accent !== undefined && !a) return Promise.reject(new Error(`There is no accent called "${accent}".`))
  const key = `voice-samples/${TTS_MODEL}/${v.id}/${a ? a.toLowerCase().replace(/\s+/g, '-') : 'plain'}.mp3`
  let made = making.get(key)
  if (!made) {
    made = (async () => {
      if (!(await voiceIO.has(key))) await voiceIO.put(key, await voiceIO.speak(SAMPLE, a ? accentStyle(a) : undefined, v.id, 'mp3'), 'audio/mpeg')
      return mediaUrl(key)
    })().finally(() => making.delete(key))
    making.set(key, made)
  }
  return made
}
