// What one message may carry, and how a photo is made ready, said once for the web client and the app. The
// server holds the same count and size on its side (src/web/chat.ts): these numbers only spare a person a refusal.

/** The most items one message carries. */
export const MAX_ITEMS = 10
/** The largest file Impulse takes, in megabytes. */
export const MAX_MB = 64

/** A photo's longest edge as it is sent. */
export const LONG_EDGE = 1600
/** How hard a photo is squeezed when it is drawn again, 0 to 1. */
export const PHOTO_QUALITY = 0.82
/** A JPEG already this small, and within the longest edge, gains nothing from being drawn again. */
export const SMALL_JPEG_BYTES = 1_200_000
/** The tiny preview shown blurred while a photo loads: its longest edge, how hard it is squeezed, and its ceiling as text. */
export const THUMB_EDGE = 24
export const THUMB_QUALITY = 0.5
export const THUMB_MAX_CHARS = 2800
/** A video's first frame, sent beside it as its picture: its longest edge. */
export const POSTER_EDGE = 480

/** The size a picture is sent at: scaled so its long edge is at most `max`, never enlarged. */
export function fit(w: number, h: number, max = LONG_EDGE): { w: number; h: number } {
  const long = Math.max(w, h)
  if (!long || long <= max) return { w, h }
  const k = max / long
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) }
}

/** A moving GIF would become one still frame, and a drawing would lose its lines: both go as they are. */
export const sentAsIs = (mime: string) => mime === 'image/gif' || mime === 'image/svg+xml'

/** Whether a file is larger than Impulse takes. One whose size is not known is left to the server to weigh. */
export const tooBig = (bytes: number | undefined) => typeof bytes === 'number' && bytes > MAX_MB * 1024 * 1024

/** What is picked so far with more added, cut to what one message carries, and how many were left out. */
export function take<T>(have: T[], more: T[]): { list: T[]; left: number } {
  const room = Math.max(0, MAX_ITEMS - have.length)
  return { list: [...have, ...more.slice(0, room)], left: Math.max(0, more.length - room) }
}
