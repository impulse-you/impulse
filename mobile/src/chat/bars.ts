// A voice message's shape as the bars a bubble draws, and what its pill says while it goes up.
import { fileType, size as fileSize, type ChatFile } from '@shared/chat'

const BARS = 28
/** The message's shape cut to a fixed number of bars, each 0 to 1. A message with no shape kept gets a flat line. */
export function bars(waveform: number[] | undefined, n = BARS): number[] {
  if (!waveform?.length) return Array.from({ length: n }, () => 0.25)
  return Array.from({ length: n }, (_, i) => {
    const from = Math.floor((i * waveform.length) / n)
    const to = Math.max(from + 1, Math.floor(((i + 1) * waveform.length) / n))
    const part = waveform.slice(from, to)
    return Math.min(1, Math.max(0.12, part.reduce((a, b) => a + b, 0) / part.length / 100))
  })
}

/** What stands where the length will be while a note goes up: its type and its size. */
export const goingUp = (audio: Pick<ChatFile, 'mime' | 'name' | 'size'> | undefined) =>
  audio ? [fileType({ mime: audio.mime, name: audio.name ?? 'voice.m4a' }), typeof audio.size === 'number' ? fileSize(audio.size) : ''].filter(Boolean).join(' \u2022 ') : ''
