// The real shape of a voice note recorded outside the app (on WhatsApp, or Impulse's own spoken reply), worked
// out on the phone the first time its bubble comes into view, as Signal does: the sound is fetched and decoded,
// and its loudness becomes the bars. At most two at a time; nothing over 15 minutes; the result is kept on the
// device by message, so each note is worked out once. Where a phone cannot decode the format, the bubble keeps
// its made-up shape. Nothing is sent anywhere.

const KEY = (id: string) => `impulse:shape:${id}`
const MAX_SECONDS = 15 * 60
const MAX_BYTES = 12 * 1024 * 1024
const BARS = 40

let running = 0
const waiting: Array<() => void> = []
const next = () => {
  if (running >= 2) return
  const job = waiting.shift()
  if (job) job()
}

/** The loudest part of each of `n` equal slices of the sound, scaled so the loudest bar is full (0 to 100). */
export function shapeOf(samples: Float32Array, n = BARS): number[] {
  if (!samples.length) return []
  const out: number[] = []
  const step = samples.length / n
  for (let i = 0; i < n; i++) {
    let peak = 0
    const a = Math.floor(i * step), b = Math.min(samples.length, Math.floor((i + 1) * step))
    // Every 8th sample is plenty to find a slice's loudest moment.
    for (let k = a; k < b; k += 8) peak = Math.max(peak, Math.abs(samples[k]!))
    out.push(peak)
  }
  const top = Math.max(...out, 0.02)
  return out.map((v) => Math.max(8, Math.round((v / top) * 100)))
}

async function work(src: string): Promise<number[] | undefined> {
  const r = await fetch(src, { credentials: 'same-origin' })
  if (!r.ok) return undefined
  const data = await r.arrayBuffer()
  if (data.byteLength > MAX_BYTES) return undefined
  const Ctx = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext
  if (!Ctx) return undefined
  const ctx = new Ctx(1, 1, 22050)
  const audio = await ctx.decodeAudioData(data)
  if (audio.duration > MAX_SECONDS) return undefined
  return shapeOf(audio.getChannelData(0))
}

/** Calls `done` with the note's real shape once it is known; returns a function that stops waiting for it. */
export function realShape(el: HTMLElement, src: string, id: string, done: (bars: number[]) => void): () => void {
  try {
    const kept = localStorage.getItem(KEY(id))
    if (kept) {
      const bars = JSON.parse(kept) as number[] | 0
      if (Array.isArray(bars)) done(bars)
      return () => {}
    }
  } catch {
    /* worked out again */
  }
  let stopped = false
  const job = () => {
    running++
    void work(src)
      .then((bars) => {
        try {
          // A note that cannot be decoded here is remembered as such (0), so it is not fetched again.
          localStorage.setItem(KEY(id), JSON.stringify(bars ?? 0))
        } catch {
          /* not kept */
        }
        if (bars && !stopped) done(bars)
      })
      .catch(() => {
        try {
          localStorage.setItem(KEY(id), '0')
        } catch {
          /* not kept */
        }
      })
      .finally(() => {
        running--
        next()
      })
  }
  const seen = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      seen.disconnect()
      if (stopped) return
      waiting.push(job)
      next()
    },
    { rootMargin: '200px 0px' },
  )
  seen.observe(el)
  return () => {
    stopped = true
    seen.disconnect()
    const at = waiting.indexOf(job)
    if (at >= 0) waiting.splice(at, 1)
  }
}
