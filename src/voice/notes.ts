// Voice notes Impulse sends: the words read in the voice and accent the person chose (voices.ts), stored, and
// sent where they are. Settings also plays a short sample of each voice, made once and kept.
//
// A note can be long: Instinct's run to a 29-minute podcast. The speech model takes a few thousand characters
// a call, so a long text is read in parts, split between paragraphs or sentences, a few at a time for one
// person, and the parts are joined into one file in the format the channel plays (audio.ts). A file too big for
// the channel to show as a voice note goes as several notes, in order. A part that fails is tried once more; if it
// fails again, what was made before it is sent, with a short text saying the rest did not come through, rather
// than a note that jumps over a missing middle. Characters read count toward a daily allowance per person.
import { randomUUID } from 'node:crypto'
import { headObject, putObject } from '../storage/r2.ts'
import { mediaUrl } from '../storage/media.ts'
import { users, type User } from '../db/repo.ts'
import { route, sendToUser, type SendResult } from '../agent/outbox.ts'
import type { Origin } from '../agent/policy.ts'
import { channels } from '../gateway/channels.ts'
import { splitText } from '../gateway/deliver.ts'
import { CAPABILITIES, type Capabilities, type ChannelKind } from '../gateway/types.ts'
import { allow, ceilings, used, windows } from '../safety/limits.ts'
import { accentStyle } from './accent.ts'
import { clipSeconds, cutClip, readClip, writeClips, type AudioFormat, type Clip } from './audio.ts'
import { findAccent, findVoice, noteStyleFor, noteVoiceFor } from './voices.ts'
import { engine, type SpeakOptions } from './tts.ts'

/** The speech model and storage. Tests put stand-ins here: no test reaches the real ones. */
export const voiceIO = {
  speak: (text: string, o: SpeakOptions): Promise<Uint8Array> => engine().speak(text, o),
  put: (key: string, data: Uint8Array | string, type?: string): Promise<void> => putObject(key, data, type),
  has: async (key: string): Promise<boolean> => !!(await headObject(key)),
}

/** The wait before a failed part is tried again. Tests shorten it. */
export const noteTiming = { retryMs: 1500 }

/** Parts read at the same time for one person, across all their notes. */
const AT_ONCE = 3

/**
 * How long one part may be on a channel: within what the speech engine takes in one call, and short enough that one
 * part's sound fits the channel's limit with room to spare, so a part is rarely cut (see cutClip).
 */
export function partChars(c: Capabilities, text = ''): number {
  const e = engine()
  const most = e.partChars(text)
  const fits = c.maxVoiceBytes ? Math.floor((c.maxVoiceBytes * 0.8) / e.bytesPerChar[c.voiceFormat ?? 'ogg']) : most
  return Math.max(300, Math.min(most, fits))
}

/** Parts being read for each person: how many, and who is waiting for a turn. Kept in memory, per copy of the server. */
const reading = new Map<string, { held: number; waiting: Array<() => void> }>()
async function inTurn<T>(who: string, fn: () => Promise<T>): Promise<T> {
  let s = reading.get(who)
  if (!s) reading.set(who, (s = { held: 0, waiting: [] }))
  const mine = s
  // A turn given back is handed straight to the next in line, so the count only falls when nobody waits.
  if (mine.held < AT_ONCE) mine.held++
  else await new Promise<void>((r) => mine.waiting.push(r))
  try {
    return await fn()
  } finally {
    const next = mine.waiting.shift()
    if (next) next()
    else if (--mine.held === 0) reading.delete(who)
  }
}

/**
 * Speech runs at 11 to 18 characters a second (English and Hindi, tried by hand). The model sometimes stops early and
 * still answers as if all was well: 1,500 characters came back as 22 seconds. Sound that short for its words is a
 * part cut short, and is treated as a failed one.
 */
const MOST_CHARS_A_SECOND = 30

/** The sound of one part, checked: an error if it is not audio of the format asked for, or is cut short. */
export function heard(words: string, audio: Uint8Array, format: AudioFormat): Clip {
  const clip = readClip(audio, format)
  const seconds = clipSeconds(clip)
  if (words.length >= 200 && words.length / Math.max(seconds, 0.01) > MOST_CHARS_A_SECOND) throw new Error(`cut short: ${seconds.toFixed(1)} s of sound for ${words.length} characters`)
  return clip
}

/** Reads the parts in order, a few at a time. Returns the sound of every part up to the first that failed twice. */
async function readParts<T>(who: string, parts: string[], say: (text: string) => Promise<T>): Promise<{ made: T[]; failedAt?: number }> {
  const made: T[] = []
  let failedAt: number | undefined
  let next = 0
  const twice = async (i: number) => {
    try {
      return await say(parts[i]!)
    } catch (err) {
      console.warn(`[voice] part ${i + 1} of ${parts.length} failed, trying it again:`, String(err).slice(0, 200))
      await new Promise((r) => setTimeout(r, noteTiming.retryMs))
      try {
        return await say(parts[i]!)
      } catch (again) {
        console.error(`[voice] part ${i + 1} of ${parts.length} failed twice:`, String(again).slice(0, 200))
        return undefined
      }
    }
  }
  // Once a part has failed for good, nothing after it is started: it could not be sent anyway.
  const worker = async () => {
    while (next < parts.length && (failedAt === undefined || next < failedAt)) {
      const i = next++
      const got = await inTurn(who, () => twice(i))
      if (got) made[i] = got
      else failedAt = Math.min(failedAt ?? Infinity, i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, parts.length) }, worker))
  return { made: made.slice(0, failedAt ?? parts.length), ...(failedAt !== undefined ? { failedAt } : {}) }
}

interface Piece {
  clip: Clip
  words: string
}

/** The parts as notes the channel shows as voice notes: as few as fit within `max` bytes, in order. */
function notesOf(pieces: Piece[], max: number | undefined): Array<{ data: Uint8Array; seconds: number; words: string }> {
  const say = (g: Piece[]) => g.map((p) => p.words).filter(Boolean).join(' ')
  if (!max) return [{ ...writeClips(pieces.map((p) => p.clip)), words: say(pieces) }]
  // A part too big on its own is cut; its words go with the first piece.
  const fitting = pieces.flatMap((p) => (writeClips([p.clip]).data.length <= max ? [p] : cutClip(p.clip, max).map((clip, i) => ({ clip, words: i ? '' : p.words }))))
  const out: Array<{ data: Uint8Array; seconds: number; words: string }> = []
  let group: Piece[] = []
  let written: { data: Uint8Array; seconds: number } = { data: new Uint8Array(), seconds: 0 }
  for (const p of fitting) {
    if (group.length) {
      const tried = writeClips([...group, p].map((x) => x.clip))
      if (tried.data.length <= max) {
        group.push(p)
        written = tried
        continue
      }
      out.push({ ...written, words: say(group) })
    }
    group = [p]
    written = writeClips([p.clip])
  }
  if (group.length) out.push({ ...written, words: say(group) })
  return out
}

export interface NoteOptions {
  /** Language, accent and tone for this note only. */
  style?: string | undefined
  /** The channel the person last wrote on, to answer there. */
  channel?: string | undefined
  origin: Origin
  userScheduled?: boolean | undefined
  /** It cannot wait for their morning (agent/policy.ts): it may go at night. */
  urgent?: boolean | undefined
  /** It is about a date (agent/policy.ts): the back-off does not hold it. */
  dated?: boolean | undefined
  /** Something the person asked for: when no chat app can carry it, it goes by email (outbox.ts). */
  asked?: boolean | undefined
}

export interface NoteResult extends SendResult {
  /** Voice notes sent, the parts the text was read in, and how many of those were made. */
  notes: number
  parts: number
  made: number
  /** Some parts could not be made: what was made went, with a text saying the rest did not. */
  failed?: boolean
  /** Why nothing was read, for the agent. */
  declined?: string
  /** The notes the text came to, and why the ones after `notes` did not go. */
  total?: number
  stopped?: string
}

/** What the person is told when only part of a note could be made. */
export const REST_FAILED = "Sorry, the rest of that voice note didn't come through. Ask and I'll send it as text."

/**
 * Reads `text` in the person's voice and sends it. The person is read afresh: a voice chosen earlier in the same
 * turn ("use a deeper voice and say that again") must already be the one used.
 */
export async function sendVoiceNote(person: User, text: string, o: NoteOptions): Promise<NoteResult> {
  const user = (await users.byId(person.id)) ?? person
  const send = { origin: o.origin, ...(o.userScheduled ? { userScheduled: true } : {}), ...(o.urgent ? { urgent: true } : {}), ...(o.dated ? { dated: true } : {}), ...(o.asked ? { asked: true } : {}) }
  const to = (await route(user, o.channel))?.channel as ChannelKind | undefined
  const caps = to ? (channels().get(to)?.capabilities ?? CAPABILITIES[to]) : undefined
  // A channel that cannot play one (SMS, email) gets the words, and nothing is read aloud for nobody to hear.
  if (!to || !caps?.voiceNotes) return { ...(await sendToUser(user, { kind: 'text', text }, { ...send, ...(to ? { channel: to } : {}) })), notes: 0, parts: 0, made: 0 }
  if (!text.trim()) return { sent: false, notes: 0, parts: 0, made: 0, declined: 'there are no words to read' }
  const format = caps.voiceFormat ?? 'ogg'
  // The allowance is checked before anything is read, and only what was read is counted.
  const key = `voice:chars:${user.id}`
  if (process.env.IMPULSE_LIMITS !== '0') {
    const left = Math.max(0, ceilings.voiceNoteCharsPerPersonPerDay() - (await used(key)))
    if (text.length > left) return { sent: false, notes: 0, parts: 0, made: 0, declined: `today's voice notes allowance has ${left.toLocaleString('en-US')} characters left and this note has ${text.length.toLocaleString('en-US')}; it renews a day after their first note today` }
  }
  const parts = splitText(text.trim(), partChars(caps, text))
  const style = noteStyleFor(user, o.style)
  const voice = noteVoiceFor(user)
  const { made, failedAt } = await readParts(user.id, parts, async (t) => heard(t, await voiceIO.speak(t, { voice, style, language: user.language, country: user.country, format }), format))
  await allow(key, Number.MAX_SAFE_INTEGER, windows.DAY, parts.slice(0, made.length).reduce((n, p) => n + p.length, 0))
  const counts = { parts: parts.length, made: made.length, ...(failedAt !== undefined ? { failed: true } : {}) }
  if (!made.length) return { sent: false, notes: 0, ...counts }
  const notes = notesOf(made.map((clip, i) => ({ clip, words: parts[i]! })), caps.maxVoiceBytes)
  const mime = format === 'mp3' ? 'audio/mpeg' : 'audio/ogg'
  let last: SendResult = { sent: false }
  let sent = 0
  let stopped: string | undefined
  for (const n of notes) {
    const file = `voice/${user.id}/${randomUUID()}.${format}`
    try {
      await voiceIO.put(file, n.data, mime)
      last = await sendToUser(user, { kind: 'voice_note', audio: { url: mediaUrl(file), mime, seconds: Math.round(n.seconds), size: n.data.length }, transcript: n.words }, { ...send, channel: to })
    } catch (err) {
      // Nothing went yet: the error is the agent's to see, as any failed send is. Some went: say how many, so the
      // whole note is not sent again.
      if (!sent) throw err
      stopped = String(err instanceof Error ? err.message : err).slice(0, 200)
      break
    }
    // A note that could not go (the channel closed, it is night for them) stops the rest: they would come out of order.
    if (!last.sent) {
      stopped = last.blocked && !last.blocked.ok ? last.blocked.reason : 'not delivered'
      break
    }
    sent++
  }
  if (sent && !stopped && failedAt !== undefined) await sendToUser(user, { kind: 'text', text: REST_FAILED }, { ...send, channel: to }).catch((err) => console.error('[voice] could not say the rest failed:', String(err).slice(0, 200)))
  return { ...last, sent: sent > 0, notes: sent, total: notes.length, ...(stopped ? { stopped } : {}), ...counts }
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
  const key = `voice-samples/${engine().model}/${v.id}/${a ? a.toLowerCase().replace(/\s+/g, '-') : 'plain'}.mp3`
  let made = making.get(key)
  if (!made) {
    made = (async () => {
      if (!(await voiceIO.has(key))) await voiceIO.put(key, await voiceIO.speak(SAMPLE, { voice: v.id, ...(a ? { style: accentStyle(a) } : {}), format: 'mp3' }), 'audio/mpeg')
      return mediaUrl(key)
    })().finally(() => making.delete(key))
    making.set(key, made)
  }
  return made
}
