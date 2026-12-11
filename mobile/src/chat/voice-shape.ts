// The shape of a voice note as it is recorded: how loud each moment was, as the bars its bubble will draw. The
// server keeps up to 64 bars of 0 to 100 with the note (src/web/chat.ts), the same as a note recorded on the web.

/** A note shorter than this is a slip of the finger, not a note: it is not sent (as the web client does). */
export const MIN_SECONDS = 0.8
/** The longest note, in seconds. */
export const MAX_SECONDS = 600
/** How many bars the server keeps. */
const BARS = 64
/** Quieter than this, in decibels, is drawn as silence. */
const FLOOR_DB = -60

/** Loudness in decibels (0 is the loudest the phone can hear) as a bar from 0 to 100. */
export function level(db: number | undefined): number {
  if (typeof db !== 'number' || !Number.isFinite(db)) return 0
  return Math.round(Math.max(0, Math.min(1, (db - FLOOR_DB) / -FLOOR_DB)) * 100)
}

/** The whole note as at most 64 bars: each is the loudest moment of its part, so a word is not averaged away. */
export function shape(levels: number[], n = BARS): number[] {
  if (levels.length <= n) return levels.map((l) => Math.round(l))
  return Array.from({ length: n }, (_, i) => {
    const from = Math.floor((i * levels.length) / n)
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / n))
    return Math.round(Math.max(...levels.slice(from, to)))
  })
}

export const worthKeeping = (seconds: number) => seconds >= MIN_SECONDS

/**
 * Whether a recording that reaches the longest length is sent. One the person locked is, as it stands. One still
 * marked as held is thrown away: nobody holds a thumb down for ten minutes, so the lift was lost, and what the
 * phone heard since was never meant for anyone.
 */
export const sentWhenFull = (mode: 'idle' | 'held' | 'locked') => mode === 'locked'
