// A small zip writer for the data export, on node:zlib alone (no dependency). Entries are written one after
// another to a file on disk, never all held in memory, and the central directory is added when it is closed.
//
// What it does not do, on purpose: zip64. The export is capped well under zip's 4 GB and 65,535 entry limits
// (2 GB and 60,000 by default), so every size and offset fits the classic format that every unzip opens.
// Names are UTF-8 and say so (flag bit 11), so a page called "Café" opens as "Café" on a Mac, Windows and Linux.
import { open, type FileHandle } from 'node:fs/promises'
import { crc32, deflateRaw } from 'node:zlib'
import { promisify } from 'node:util'

const deflate = promisify(deflateRaw)

export const MAX_BYTES = 2 * 1024 ** 3
export const MAX_ENTRIES = 60_000

/** A file that had to go in did not fit under the caps. */
export class ZipFull extends Error {}

export interface AddOptions {
  /** Kept as it is, not compressed: pictures, audio and video are compressed already. */
  store?: boolean
  /** Bytes to leave free for what must still be written after this (the README, the conversation). */
  keep?: number
  /** It must go in: past the caps is an error (ZipFull) rather than false. */
  must?: boolean
  /** Its date in the zip. */
  at?: Date
}

const LOCAL = 30
const CENTRAL = 46
const END = 22
const UTF8 = 0x0800

/**
 * Whether a name is safe to write: no part empty, "." or "..", no leading slash, no backslash, no control
 * characters. Unzip reads a name as a path, so "../x" would be written outside the folder it is unpacked into.
 */
function safeEntry(name: string): boolean {
  return !!name && !/[\u0000-\u001f\u007f\\]/.test(name) && name.split('/').every((p) => p !== '' && p !== '.' && p !== '..')
}

const WINDOWS_DEVICES = /^(con|prn|aux|nul|com\d|lpt\d)$/i

/**
 * A folder or file name made from a title someone wrote: no slashes or characters a Mac, Windows or Linux refuses,
 * no leading dot (a hidden file) and short. `taken` holds the names already used in the same folder; a second
 * "Goa trip" becomes "Goa trip (2)", compared without case, since a Mac and Windows would merge the two.
 */
export function entryName(title: string, taken: Set<string>): string {
  let name = title
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[/\\:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.-]+|[\s.]+$/g, '')
    .slice(0, 80)
    .trim()
  if (!name) name = 'Untitled'
  if (WINDOWS_DEVICES.test(name)) name += '-'
  let out = name
  for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${name} (${n})`
  taken.add(out.toLowerCase())
  return out
}

/** A date as zip keeps it: MS-DOS time and date, in UTC, to two seconds. */
function dos(at: Date): { time: number; date: number } {
  const y = Math.max(1980, at.getUTCFullYear())
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: ((y - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  }
}

export class ZipWriter {
  private readonly central: Buffer[] = []
  private centralSize = 0
  private offset = 0
  /** How many entries are in it. */
  entries = 0

  private readonly file: FileHandle
  private readonly maxBytes: number
  private readonly maxEntries: number

  private constructor(file: FileHandle, maxBytes: number, maxEntries: number) {
    this.file = file
    this.maxBytes = maxBytes
    this.maxEntries = maxEntries
  }

  /** Starts a zip at `path`, replacing anything there. The caps are for tests; the export uses the defaults. */
  static async open(path: string, caps: { maxBytes?: number; maxEntries?: number } = {}): Promise<ZipWriter> {
    return new ZipWriter(await open(path, 'w'), Math.min(caps.maxBytes ?? MAX_BYTES, MAX_BYTES), Math.min(caps.maxEntries ?? MAX_ENTRIES, MAX_ENTRIES))
  }

  /** The bytes the zip would take if closed now. */
  get size(): number {
    return this.offset + this.centralSize + END
  }

  /** Whether an entry of `bytes` (as stored) named `name` would fit, leaving `keep` free. */
  fits(name: string, bytes: number, keep = 0): boolean {
    const n = Buffer.byteLength(name)
    return this.entries < this.maxEntries && this.size + LOCAL + CENTRAL + 2 * n + bytes + keep <= this.maxBytes
  }

  /** Adds one entry. False when it would pass a cap (and then nothing was written), unless `must`, which throws. */
  async add(name: string, content: Uint8Array | string, o: AddOptions = {}): Promise<boolean> {
    if (!safeEntry(name)) throw new Error(`bad entry name ${JSON.stringify(name)}`)
    const raw = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content.buffer, content.byteOffset, content.byteLength)
    // A cheap refusal before compressing: stored, it is at most its own size, and compressed text rarely grows.
    const packed = o.store || !raw.length ? raw : await deflate(raw)
    const store = o.store || !raw.length || packed.length >= raw.length
    const body = store ? raw : packed
    if (!this.fits(name, body.length, o.keep)) {
      if (o.must) throw new ZipFull(`${name} does not fit in the export`)
      return false
    }
    const nameBytes = Buffer.from(name, 'utf8')
    const crc = crc32(raw) >>> 0
    const { time, date } = dos(o.at ?? new Date())
    const method = store ? 0 : 8
    const local = Buffer.alloc(LOCAL)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(UTF8, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    const at = this.offset
    await this.file.write(local)
    await this.file.write(nameBytes)
    if (body.length) await this.file.write(body)
    this.offset += LOCAL + nameBytes.length + body.length

    const entry = Buffer.alloc(CENTRAL)
    entry.writeUInt32LE(0x02014b50, 0)
    // Made by: Unix (3), spec 2.0, so the attributes below read as file permissions.
    entry.writeUInt16LE((3 << 8) | 20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(UTF8, 8)
    entry.writeUInt16LE(method, 10)
    entry.writeUInt16LE(time, 12)
    entry.writeUInt16LE(date, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(body.length, 20)
    entry.writeUInt32LE(raw.length, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    // Extra field, comment, disk number and internal attributes are all zero.
    // A plain file anyone may read (0644).
    entry.writeUInt32LE((0o100644 << 16) >>> 0, 38)
    entry.writeUInt32LE(at, 42)
    this.central.push(entry, nameBytes)
    this.centralSize += CENTRAL + nameBytes.length
    this.entries++
    return true
  }

  /** Writes the central directory and closes the file. Its size in bytes, and how many entries it holds. */
  async close(): Promise<{ size: number; entries: number }> {
    try {
      const start = this.offset
      for (const b of this.central) await this.file.write(b)
      const end = Buffer.alloc(END)
      end.writeUInt32LE(0x06054b50, 0)
      end.writeUInt16LE(this.entries, 8)
      end.writeUInt16LE(this.entries, 10)
      end.writeUInt32LE(this.centralSize, 12)
      end.writeUInt32LE(start, 16)
      await this.file.write(end)
      return { size: start + this.centralSize + END, entries: this.entries }
    } finally {
      await this.file.close()
    }
  }

  /** Closes the file without finishing it, after a failure (the caller removes it). */
  async abandon(): Promise<void> {
    await this.file.close().catch(() => {})
  }
}
