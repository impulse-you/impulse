// A voice message's shape as the bars a bubble draws.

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
