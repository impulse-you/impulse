// Calling Impulse from the web and from the phone app (issues #172 and #359): the parts both share. A call speaks the same few messages on
// the same socket as a phone call does (start naming the call, media, clear, stop), in the same sound: 8 kHz
// mu-law in 20 ms frames, so the relay, the Gemini voice, the limits and the saved transcript are used as
// they are. These must match the server's own conversion (src/voice/gemini.ts); a test checks that they do.

const TABLE = new Int16Array(256)
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff
  const t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4)
  TABLE[i] = u & 0x80 ? 0x84 - t : t - 0x84
}

/** One 16-bit sample as one mu-law byte. */
export function toUlaw(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0
  const s = Math.min(32635, Math.abs(sample)) + 0x84
  let exp = 7
  for (let mask = 0x4000; (s & mask) === 0 && exp > 0; mask >>= 1) exp--
  const mantissa = (s >> (exp + 3)) & 0x0f
  return ~(sign | (exp << 4) | mantissa) & 0xff
}
export const fromUlaw = (b: number) => TABLE[b & 0xff]!

/** Samples from the microphone (-1 to 1) as mu-law bytes. */
export function encode(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length)
  for (let i = 0; i < samples.length; i++) out[i] = toUlaw(Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767))
  return out
}
/** Mu-law bytes from Impulse as samples to play (-1 to 1). */
export function decode(bytes: Uint8Array): Float32Array {
  const out = new Float32Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) out[i] = fromUlaw(bytes[i]!) / 32768
  return out
}

// Base64 written out here, so the phone app needs no atob or btoa of its own (not every engine it runs on has them).
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const UN64 = new Uint8Array(128).fill(255)
for (let i = 0; i < 64; i++) UN64[B64.charCodeAt(i)] = i

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    s += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]! + (b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!) + (c === undefined ? '=' : B64[c & 63]!)
  }
  return s
}
/** Bytes from base64. Anything that is not base64 (a line break, padding) is skipped. */
export function fromBase64(b64: string): Uint8Array {
  const out = new Uint8Array(Math.floor((b64.length * 3) / 4))
  let n = 0
  let held = 0
  let bits = 0
  for (let i = 0; i < b64.length; i++) {
    const v = UN64[b64.charCodeAt(i) & 127]!
    if (v === 255 || b64.charCodeAt(i) > 127) continue
    held = (held << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[n++] = (held >> bits) & 0xff
    }
  }
  return out.subarray(0, n)
}

/** The phone sound's rate, and one frame of it: 20 ms. */
/**
 * How long "Call ended" stays on screen before the call's screen closes by itself, on the web and in the app, as a phone's
 * own call screen does (the owner, 2026-12-13: in the app it stayed for ever). A failed call stays, with its reason.
 */
export const ENDED_SHOWN_MS = 1200

export const RATE = 8000
export const FRAME = 160

/** The address of the call socket, on the same host as the page (the web) or as the server the app talks to. */
export const socketUrl = (loc: { protocol: string; host: string }) => `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/api/voice/stream`
/** The same address from a server's own address, such as https://app.impulse.you. */
export const socketFor = (server: string) => `${server.replace(/^http/, 'ws').replace(/\/$/, '')}/api/voice/stream`

/** What the app says first on the socket: which call this is (the id the server gave it). */
export const startMessage = (id: string) => JSON.stringify({ event: 'start', start: { streamSid: `app-${id.slice(0, 8)}`, customParameters: { call: id } } })
export const mediaMessage = (payload: string) => JSON.stringify({ event: 'media', media: { payload } })


/**
 * Changes sound from one rate to another, a piece at a time: what a phone's microphone gives (16 or 48 kHz) down
 * to the call's 8 kHz, and what Impulse says up to what the phone plays at. Going down, each sample out is the
 * mean of the samples it stands for, which is enough to keep speech clean. Going up, the line between neighbours.
 * It remembers where one piece ended, so pieces of any length join without a click.
 */
export function resampler(from: number, to: number): (input: Float32Array) => Float32Array {
  if (from === to) return (input) => input
  const step = from / to
  let at = 0
  let last = 0
  if (step > 1) {
    let sum = 0
    let n = 0
    return (input) => {
      const out = new Float32Array(Math.ceil((input.length + n) / step) + 1)
      let o = 0
      for (let i = 0; i < input.length; i++) {
        sum += input[i]!
        n++
        at += 1
        if (at >= step) {
          out[o++] = sum / n
          sum = 0
          n = 0
          at -= step
        }
      }
      return out.subarray(0, o)
    }
  }
  // Going up. `at` is where the next sample out falls among the samples in, where -1 is the last of the piece before.
  return (input) => {
    if (!input.length) return input
    const out = new Float32Array(Math.ceil((input.length - 1 - at) / step) + 1)
    let o = 0
    while (at < input.length - 1) {
      const i = Math.floor(at)
      const a = i < 0 ? last : input[i]!
      const b = input[i + 1]!
      out[o++] = a + (b - a) * (at - i)
      at += step
    }
    at -= input.length
    last = input[input.length - 1]!
    return out.subarray(0, o)
  }
}

/** Cuts a run of bytes into frames of one size, keeping what is left over for the next piece. */
export function framer(size = FRAME): (bytes: Uint8Array) => Uint8Array[] {
  let kept = new Uint8Array(0)
  return (bytes) => {
    const all = new Uint8Array(kept.length + bytes.length)
    all.set(kept)
    all.set(bytes, kept.length)
    const frames: Uint8Array[] = []
    let i = 0
    for (; i + size <= all.length; i += size) frames.push(all.subarray(i, i + size))
    kept = all.slice(i)
    return frames
  }
}

/**
 * Whether the call the server made is the one that was asked for. A server from before calls to someone else's
 * Impulse ignores who was named and makes a call to the person's own: it must never be shown under another name.
 */
export const callIsFor = (asked: string | undefined, answer: { to?: string | null }) => (asked ? answer.to === asked : !answer.to)
/** Said when it is not. */
export const NOT_YET = 'Calling someone else’s Impulse is not available yet. Please try again in a little while.'

/** What the server says on the call socket. */
export type FromServer = { event: 'media'; payload: Uint8Array } | { event: 'clear' } | undefined
export function readMessage(text: string): FromServer {
  try {
    const m = JSON.parse(text) as { event?: string; media?: { payload?: string } }
    if (m.event === 'media' && typeof m.media?.payload === 'string') return { event: 'media', payload: fromBase64(m.media.payload) }
    if (m.event === 'clear') return { event: 'clear' }
  } catch {
    // Not one of the call's messages.
  }
  return undefined
}
export const STOP_MESSAGE = JSON.stringify({ event: 'stop' })
