// Calling Impulse from the app (issue #172, part 5): the pure parts. A call speaks the same few messages on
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

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!)
  return btoa(s)
}
export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

/** The phone sound's rate, and one frame of it: 20 ms. */
export const RATE = 8000
export const FRAME = 160

/** The address of the call socket, on the same host as the page. */
export const socketUrl = (loc: { protocol: string; host: string }) => `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/api/voice/stream`

/** What the app says first on the socket: which call this is (the id the server gave it). */
export const startMessage = (id: string) => JSON.stringify({ event: 'start', start: { streamSid: `app-${id.slice(0, 8)}`, customParameters: { call: id } } })
export const mediaMessage = (payload: string) => JSON.stringify({ event: 'media', media: { payload } })

/**
 * The worklet that carries sound both ways in 20 ms frames: what the microphone hears goes to the page to be
 * sent, and what Impulse says is queued to play. A "clear" drops what is queued, so Impulse stops at once
 * when spoken over.
 */
export const WORKLET = `
class ImpulseCall extends AudioWorkletProcessor {
  constructor() {
    super()
    this.out = []
    this.head = null
    this.at = 0
    this.buf = new Float32Array(${FRAME})
    this.n = 0
    this.port.onmessage = (e) => {
      if (e.data === 'clear') { this.out = []; this.head = null; this.at = 0 }
      else this.out.push(e.data)
    }
  }
  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0]
    if (input) for (let i = 0; i < input.length; i++) {
      this.buf[this.n++] = input[i]
      if (this.n === ${FRAME}) { this.port.postMessage(this.buf.slice(0)); this.n = 0 }
    }
    const output = outputs[0] && outputs[0][0]
    if (output) for (let i = 0; i < output.length; i++) {
      if (!this.head || this.at >= this.head.length) { this.head = this.out.shift() || null; this.at = 0 }
      output[i] = this.head ? this.head[this.at++] : 0
    }
    return true
  }
}
registerProcessor('impulse-call', ImpulseCall)
`
