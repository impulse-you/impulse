// Joining and cutting the speech model's audio without re-encoding it. A long voice note is read in parts (the
// model takes a few thousand characters at a time) and the parts are joined into one file. The server has no
// ffmpeg, and needs none: both formats Impulse sends are sequences of small independent pieces.
//
// OGG/Opus (WhatsApp, Telegram) is Opus packets carried in Ogg pages (RFC 3533, RFC 7845). Laying two files end to
// end would make a "chained" stream, which many players stop at the end of the first link. So the packets of every
// part are taken out and written again as one stream, with one header, one serial number, page numbers that run
// on, and positions counted from how long each packet says it is (RFC 6716, section 3.1).
//
// MP3 (the app, iMessage) is a run of frames, each with its own header. Joining is laying the frames end to end,
// leaving out any ID3 tag and the summary frame some encoders put first, which would give the joined file the
// length of its first part.

// ---- Ogg/Opus ------------------------------------------------------------------------------------------------

export interface OggClip {
  kind: 'ogg'
  /** The OpusHead packet: channels, pre-skip, sample rate. */
  head: Uint8Array
  /** The audio packets, in order. */
  packets: Uint8Array[]
  /** 48 kHz samples the encoder asked to be dropped at the end (the last page's position falls short of the packets). */
  trim: number
}

/** Ogg's own checksum: CRC-32 with polynomial 0x04c11db7, not reflected, starting at 0 (not zlib's). */
const TABLE = new Uint32Array(256).map((_, i) => {
  let r = i << 24
  for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1
  return r >>> 0
})
export function oggCrc(bytes: Uint8Array): number {
  let c = 0
  for (const b of bytes) c = ((c << 8) ^ TABLE[((c >>> 24) ^ b) & 0xff]!) >>> 0
  return c
}

/** How many 48 kHz samples an Opus packet holds, from its first byte (and the second, for code 3). */
export function opusSamples(packet: Uint8Array): number {
  if (!packet.length) return 0
  const config = packet[0]! >> 3
  const ms = config < 12 ? [10, 20, 40, 60][config % 4]! : config < 16 ? [10, 20][config % 2]! : [2.5, 5, 10, 20][config % 4]!
  const code = packet[0]! & 3
  const frames = code === 0 ? 1 : code < 3 ? 2 : (packet[1] ?? 0) & 0x3f
  return Math.round(ms * 48) * frames
}

const isOgg = (b: Uint8Array) => b.length > 4 && b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53

/** Reads an Ogg/Opus file into its header and audio packets. Throws on anything else. */
export function readOgg(file: Uint8Array): OggClip {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const packets: Uint8Array[] = []
  let pending: Uint8Array[] = []
  let at = 0
  let lastGranule = 0
  while (at + 27 <= file.length) {
    if (!isOgg(file.subarray(at))) throw new Error('not an Ogg page')
    const segments = file[at + 26]!
    const table = file.subarray(at + 27, at + 27 + segments)
    const granule = Number(view.getBigInt64(at + 6, true))
    let body = at + 27 + segments
    for (const lace of table) {
      pending.push(file.subarray(body, body + lace))
      body += lace
      // A lacing value under 255 ends a packet; 255 means it goes on, perhaps onto the next page.
      if (lace < 255) {
        packets.push(concat(pending))
        pending = []
      }
    }
    if (granule >= 0) lastGranule = granule
    at = body
  }
  const [head, , ...audio] = packets
  if (!head || new TextDecoder().decode(head.subarray(0, 8)) !== 'OpusHead') throw new Error('not an Opus stream')
  const preSkip = head[10]! | (head[11]! << 8)
  const total = audio.reduce((n, p) => n + opusSamples(p), 0)
  return { kind: 'ogg', head, packets: audio, trim: Math.max(0, preSkip + total - lastGranule) }
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!.slice()
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) (out.set(p, at), (at += p.length))
  return out
}

/** The comment header Impulse writes: its own name and no comments. */
const TAGS = (() => {
  const vendor = new TextEncoder().encode('impulse')
  const b = new Uint8Array(8 + 4 + vendor.length + 4)
  b.set(new TextEncoder().encode('OpusTags'))
  new DataView(b.buffer).setUint32(8, vendor.length, true)
  b.set(vendor, 12)
  return b
})()

function page(packets: Uint8Array[], o: { granule: number; serial: number; seq: number; first?: boolean; last?: boolean }): Uint8Array {
  const lacing: number[] = []
  for (const p of packets) {
    if (p.length >= 255 * 255) throw new Error('an Opus packet too large for one page')
    for (let n = p.length; ; n -= 255) {
      lacing.push(Math.min(n, 255))
      if (n < 255) break
    }
  }
  const size = packets.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(27 + lacing.length + size)
  const v = new DataView(out.buffer)
  out.set([0x4f, 0x67, 0x67, 0x53, 0])
  out[5] = (o.first ? 2 : 0) | (o.last ? 4 : 0)
  v.setBigInt64(6, BigInt(o.granule), true)
  v.setUint32(14, o.serial, true)
  v.setUint32(18, o.seq, true)
  out[26] = lacing.length
  out.set(lacing, 27)
  let at = 27 + lacing.length
  for (const p of packets) (out.set(p, at), (at += p.length))
  v.setUint32(22, oggCrc(out), true)
  return out
}

/** A page is closed at about a second of sound, as encoders do, or when its table of segments is full. */
const PAGE_SAMPLES = 48_000

/**
 * Writes Opus clips as one Ogg/Opus file: the first clip's header, then every clip's packets in order. Only the end
 * trim of the last clip is kept; the few milliseconds the others padded with are heard as the pause they were.
 */
export function writeOgg(clips: OggClip[]): { data: Uint8Array; seconds: number } {
  const first = clips[0]
  if (!first) throw new Error('nothing to write')
  // The packets of clips with another channel count could not be read by one decoder.
  for (const c of clips) if (c.head[9] !== first.head[9] || c.head[18] !== first.head[18]) throw new Error('Opus clips of different shapes cannot be joined')
  const preSkip = first.head[10]! | (first.head[11]! << 8)
  const serial = 0x494d5055 // "IMPU"
  const pages: Uint8Array[] = [page([first.head], { granule: 0, serial, seq: 0, first: true }), page([TAGS], { granule: 0, serial, seq: 1 })]
  const packets = clips.flatMap((c) => c.packets)
  let samples = preSkip
  let held: Uint8Array[] = []
  let heldSamples = 0
  let segments = 0
  const total = preSkip + packets.reduce((n, p) => n + opusSamples(p), 0)
  const end = total - clips.at(-1)!.trim
  for (let i = 0; i < packets.length; i++) {
    const p = packets[i]!
    const lace = Math.floor(p.length / 255) + 1
    if (held.length && (segments + lace > 255 || heldSamples >= PAGE_SAMPLES)) {
      pages.push(page(held, { granule: samples, serial, seq: pages.length }))
      held = []
      heldSamples = 0
      segments = 0
    }
    held.push(p)
    segments += lace
    heldSamples += opusSamples(p)
    samples += opusSamples(p)
  }
  pages.push(page(held, { granule: Math.min(samples, end), serial, seq: pages.length, last: true }))
  return { data: concat(pages), seconds: Math.max(0, end - preSkip) / 48_000 }
}

// ---- MP3 -----------------------------------------------------------------------------------------------------

export interface Mp3Clip {
  kind: 'mp3'
  frames: Uint8Array[]
  /** Samples per second, and samples in each frame. */
  rate: number
  perFrame: number
}

const BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
}
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] } as Record<number, number[]>

/** A Layer III frame header at `at`: its length in bytes, its sample rate and samples, or undefined. */
function frameAt(b: Uint8Array, at: number): { length: number; rate: number; perFrame: number; mono: boolean; mpeg1: boolean } | undefined {
  if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1]! & 0xe0) !== 0xe0) return undefined
  const version = (b[at + 1]! >> 3) & 3 // 3: MPEG 1, 2: MPEG 2, 0: MPEG 2.5
  const layer = (b[at + 1]! >> 1) & 3 // 1: Layer III
  const bitrate = (b[at + 2]! >> 4) & 15
  const rateIndex = (b[at + 2]! >> 2) & 3
  if (version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || rateIndex === 3) return undefined
  const mpeg1 = version === 3
  const kbps = BITRATES[mpeg1 ? 1 : 2][bitrate]!
  const rate = RATES[version]![rateIndex]!
  const padding = (b[at + 2]! >> 1) & 1
  const perFrame = mpeg1 ? 1152 : 576
  return { length: Math.floor(((perFrame / 8) * kbps * 1000) / rate) + padding, rate, perFrame, mono: (b[at + 3]! >> 6) === 3, mpeg1 }
}

/** Reads an MP3 file into its frames, leaving out ID3 tags and a leading Xing, Info or VBRI summary frame. */
export function readMp3(file: Uint8Array): Mp3Clip {
  let at = 0
  // ID3v2: "ID3", version, flags, then the size in four bytes of seven bits each; a footer adds ten bytes.
  if (file[0] === 0x49 && file[1] === 0x44 && file[2] === 0x33 && file.length >= 10) {
    at = 10 + ((file[6]! << 21) | (file[7]! << 14) | (file[8]! << 7) | file[9]!) + (file[5]! & 0x10 ? 10 : 0)
  }
  const frames: Uint8Array[] = []
  let rate = 0
  let perFrame = 0
  while (at < file.length) {
    const f = frameAt(file, at)
    if (!f || at + f.length > file.length) break
    const frame = file.subarray(at, at + f.length)
    // The summary frame sits where the side information ends, which depends on the version and channels.
    const side = 4 + (f.mpeg1 ? (f.mono ? 17 : 32) : f.mono ? 9 : 17)
    const tag = new TextDecoder().decode(frame.subarray(side, side + 4))
    const summary = !frames.length && (tag === 'Xing' || tag === 'Info' || new TextDecoder().decode(frame.subarray(36, 40)) === 'VBRI')
    if (!summary) frames.push(frame)
    rate = f.rate
    perFrame = f.perFrame
    at += f.length
  }
  if (!frames.length) throw new Error('not an MP3 file')
  return { kind: 'mp3', frames, rate, perFrame }
}

/** Writes MP3 clips as one file: their frames end to end. */
export function writeMp3(clips: Mp3Clip[]): { data: Uint8Array; seconds: number } {
  const frames = clips.flatMap((c) => c.frames)
  const seconds = clips.reduce((s, c) => s + (c.frames.length * c.perFrame) / c.rate, 0)
  return { data: concat(frames), seconds }
}

// ---- Either --------------------------------------------------------------------------------------------------

export type Clip = OggClip | Mp3Clip
export type AudioFormat = 'ogg' | 'mp3'

export const readClip = (file: Uint8Array, format: AudioFormat): Clip => (format === 'ogg' ? readOgg(file) : readMp3(file))

/** How long a clip plays, in seconds. */
export const clipSeconds = (c: Clip): number =>
  c.kind === 'ogg' ? Math.max(0, c.packets.reduce((n, p) => n + opusSamples(p), 0) - c.trim) / 48_000 : (c.frames.length * c.perFrame) / c.rate

export function writeClips(clips: Clip[]): { data: Uint8Array; seconds: number } {
  if (clips.every((c): c is OggClip => c.kind === 'ogg')) return writeOgg(clips)
  if (clips.every((c): c is Mp3Clip => c.kind === 'mp3')) return writeMp3(clips)
  throw new Error('clips of different formats cannot be joined')
}

/**
 * Cuts one clip into pieces that each fit in `maxBytes` once written. Only for a part too long on its own for a
 * channel, which the size of the parts makes rare. A cut falls between packets or frames, and for Opus at the
 * smallest packet in the last quarter of what fits: a small packet is a quiet one, so the cut lands in a pause
 * between words where there is one.
 */
export function cutClip(clip: Clip, maxBytes: number): Clip[] {
  const units = clip.kind === 'ogg' ? clip.packets : clip.frames
  // What each unit adds once written: an Opus packet its lacing bytes, and a share of its page's header (at most
  // 50 packets a page, so under a byte each); an MP3 frame nothing. The file's own header pages fit in the rest.
  const cost = (u: Uint8Array) => u.length + (clip.kind === 'ogg' ? Math.floor(u.length / 255) + 2 : 0)
  const room = Math.max(1, maxBytes - 512)
  const out: Clip[] = []
  let from = 0
  while (from < units.length) {
    let size = 0
    let to = from
    while (to < units.length && size + cost(units[to]!) <= room) size += cost(units[to++]!)
    if (to === from) to = from + 1
    if (to < units.length && clip.kind === 'ogg') {
      const start = from + Math.floor((to - from) * 0.75)
      let quiet = to
      for (let i = start; i < to; i++) if (units[i]!.length < units[quiet - 1]!.length) quiet = i + 1
      to = Math.max(from + 1, quiet)
    }
    const piece = units.slice(from, to)
    out.push(clip.kind === 'ogg' ? { ...clip, packets: piece, trim: to === units.length ? clip.trim : 0 } : { ...clip, frames: piece })
    from = to
  }
  return out
}
