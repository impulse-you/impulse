// A zip reader for files people upload (an Instinct export), on plain byte arrays so the server and the phone share
// it: each passes in its own inflater (node:zlib on the server, fflate on the phone). It reads only what it is asked
// for, by byte range, so a large export with photos in it is never held in memory: the central directory at the
// end, then the few entries wanted.
//
// Everything in a zip is the uploader's word and may lie, so:
// - a size it declares is never trusted: an entry is inflated against a hard cap, which stops a zip bomb;
// - entry names are only compared with names the caller expects, never used as a path or a storage key;
// - zip64, encrypted and any method but stored or deflated are refused, rather than half understood;
// - the central directory and the number of entries are capped before they are read.

/** Reads bytes [start, end) of the zip. */
export type ReadAt = (start: number, end: number) => Promise<Uint8Array>

export interface ZipEntry {
  name: string
  method: number
  encrypted: boolean
  compressed: number
  size: number
  offset: number
}

/** The zip cannot be read, or asks for more than is allowed. The message is for the logs, not for people. */
export class BadZip extends Error {}

/**
 * Inflates raw deflate data, never giving more than `maxBytes`: it throws a RangeError, or BadZip('entry too big'),
 * as soon as the output would pass the cap, whatever the data declares.
 */
export type Inflate = (data: Uint8Array, maxBytes: number) => Uint8Array

const u16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8)
const u32 = (b: Uint8Array, at: number) => (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16)) + b[at + 3]! * 0x1000000
const utf8 = new TextDecoder()

/** End of central directory: signature, then 18 bytes; a comment of up to 65,535 bytes may follow it. */
const EOCD = 0x06054b50
const EOCD_SIZE = 22
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
/** The most central directory read: room for tens of thousands of entries, far below memory trouble. */
const MAX_CENTRAL = 16 * 1024 * 1024

export const ZIP_CAPS = { entries: 100_000 }

/** Reads exactly [start, end), or says the file ended early. */
async function exact(readAt: ReadAt, start: number, end: number): Promise<Uint8Array> {
  const b = await readAt(start, end)
  if (b.length !== end - start) throw new BadZip('the file ended early')
  return b
}

/** The entries listed in the zip's central directory. */
export async function listZip(size: number, readAt: ReadAt, caps = ZIP_CAPS): Promise<ZipEntry[]> {
  if (!Number.isSafeInteger(size) || size < EOCD_SIZE) throw new BadZip('not a zip')
  const tailStart = Math.max(0, size - (EOCD_SIZE + 0xffff))
  const tail = await exact(readAt, tailStart, size)
  let at = -1
  for (let i = tail.length - EOCD_SIZE; i >= 0; i--) {
    if (u32(tail, i) === EOCD) {
      at = i
      break
    }
  }
  if (at < 0) throw new BadZip('not a zip')
  const count = u16(tail, at + 10)
  const cdSize = u32(tail, at + 12)
  const cdOffset = u32(tail, at + 16)
  // A zip64 file marks its sizes with all ones here; it is refused rather than read in part.
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new BadZip('zip64')
  if (count > caps.entries) throw new BadZip('too many entries')
  if (cdSize > MAX_CENTRAL || cdOffset + cdSize > tailStart + at) throw new BadZip('bad central directory')
  const cd = await exact(readAt, cdOffset, cdOffset + cdSize)
  const out: ZipEntry[] = []
  let p = 0
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || u32(cd, p) !== CENTRAL) throw new BadZip('bad central directory')
    const flags = u16(cd, p + 8)
    const nameLen = u16(cd, p + 28)
    const extraLen = u16(cd, p + 30)
    const commentLen = u16(cd, p + 32)
    const end = p + 46 + nameLen + extraLen + commentLen
    if (end > cd.length) throw new BadZip('bad central directory')
    const compressed = u32(cd, p + 20)
    const sizeOut = u32(cd, p + 24)
    const offset = u32(cd, p + 42)
    if (compressed === 0xffffffff || sizeOut === 0xffffffff || offset === 0xffffffff) throw new BadZip('zip64')
    out.push({ name: utf8.decode(cd.subarray(p + 46, p + 46 + nameLen)), method: u16(cd, p + 10), encrypted: (flags & 1) === 1, compressed, size: sizeOut, offset })
    p = end
  }
  return out
}

/** The bytes of one entry, inflated against `maxBytes` whatever size it declares. */
export async function readEntry(e: ZipEntry, size: number, readAt: ReadAt, maxBytes: number, inflate: Inflate): Promise<Uint8Array> {
  if (e.encrypted) throw new BadZip('encrypted')
  if (e.method !== 0 && e.method !== 8) throw new BadZip(`method ${e.method}`)
  // Compressed data is never larger than what it holds by much, so a compressed size past the cap is refused unread.
  if (e.compressed > maxBytes + 1024) throw new BadZip('entry too big')
  if (e.offset + 30 > size) throw new BadZip('bad entry')
  const head = await exact(readAt, e.offset, e.offset + 30)
  if (u32(head, 0) !== LOCAL) throw new BadZip('bad entry')
  const start = e.offset + 30 + u16(head, 26) + u16(head, 28)
  if (start + e.compressed > size) throw new BadZip('the file ended early')
  const data = await exact(readAt, start, start + e.compressed)
  if (e.method === 0) {
    if (data.length > maxBytes) throw new BadZip('entry too big')
    return data
  }
  try {
    const out = inflate(data, maxBytes)
    if (out.length > maxBytes) throw new BadZip('entry too big')
    return out
  } catch (err) {
    if (err instanceof BadZip) throw err
    throw new BadZip(err instanceof RangeError ? 'entry too big' : 'bad deflate data')
  }
}
