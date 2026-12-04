// A voice note's shape: how loud it was over time, as a row of bars. While recording, the microphone's level
// is sampled several times a second; at the end those samples are brought down to a fixed number of bars and
// sent with the note, so its bubble draws the real thing (the technique Telegram's web apps use).

export const BARS = 40

/** Levels (0 to 1, any number of them) as `bars` bars from 0 to 100, each the loudest of its share, scaled so the loudest bar is full. */
export function toBars(levels: number[], bars = BARS): number[] {
  if (!levels.length) return []
  const out: number[] = []
  for (let i = 0; i < bars; i++) {
    const a = Math.floor((i * levels.length) / bars)
    const b = Math.max(a + 1, Math.floor(((i + 1) * levels.length) / bars))
    let peak = 0
    for (let k = a; k < b && k < levels.length; k++) peak = Math.max(peak, levels[k]!)
    out.push(peak)
  }
  const top = Math.max(...out, 0.05)
  return out.map((v) => Math.max(8, Math.round((v / top) * 100)))
}

/**
 * How loud a slice of sound is, 0 to 1, from the bytes an analyser gives (128 is silence), as the ear hears it: in
 * decibels, -50 and quieter a dot and full scale the whole height. Read straight, speech drew only small bars (the
 * owner's iPhone, 2026-12-05).
 */
export function level(bytes: Uint8Array): number {
  let peak = 0
  for (let i = 0; i < bytes.length; i++) peak = Math.max(peak, Math.abs(bytes[i]! - 128))
  if (!peak) return 0
  return Math.min(1, Math.max(0, (20 * Math.log10(peak / 128) + 50) / 50))
}
