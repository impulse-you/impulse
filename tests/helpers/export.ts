// A person's data export, built as the job builds it and read back by a small zip reader of its own (the central
// directory, then each entry, checked against its CRC), so a test reads what the person would unpack.
import { crc32, inflateRawSync } from 'node:zlib'
import { q } from '../../src/db/pool.ts'
import { getObject } from '../../src/storage/r2.ts'
import { buildExport, type BuildOptions, type Built } from '../../src/export/build.ts'

/** Every entry of a zip, by name. Throws on anything malformed or a CRC that does not match. */
export function unzip(zip: Uint8Array): Map<string, Uint8Array> {
  const b = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength)
  let end = b.length - 22
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) throw new Error('no end of central directory')
  const total = b.readUInt16LE(end + 10)
  let p = b.readUInt32LE(end + 16)
  const out = new Map<string, Uint8Array>()
  for (let i = 0; i < total; i++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory entry')
    const flags = b.readUInt16LE(p + 8)
    const method = b.readUInt16LE(p + 10)
    const crc = b.readUInt32LE(p + 16)
    const packed = b.readUInt32LE(p + 20)
    const nameLen = b.readUInt16LE(p + 28)
    const extra = b.readUInt16LE(p + 30)
    const comment = b.readUInt16LE(p + 32)
    const at = b.readUInt32LE(p + 42)
    const name = b.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? 'utf8' : 'latin1')
    if (b.readUInt32LE(at) !== 0x04034b50) throw new Error(`bad local header for ${name}`)
    const start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28)
    const raw = b.subarray(start, start + packed)
    const data = method === 8 ? inflateRawSync(raw) : method === 0 ? raw : undefined
    if (!data) throw new Error(`method ${method} for ${name}`)
    if ((crc32(data) >>> 0) !== crc) throw new Error(`CRC of ${name} does not match`)
    if (out.has(name)) throw new Error(`${name} twice`)
    out.set(name, new Uint8Array(data))
    p += 46 + nameLen + extra + comment
  }
  return out
}

export interface Unpacked {
  built: Built
  exportId: string
  zip: Uint8Array
  files: Map<string, Uint8Array>
  /** A file's text. Throws when it is not there. */
  text: (path: string) => string
  /** A CSV file read back: its header, and each row as an object by header. Throws when it is not there. */
  table: (path: string) => { header: string[]; rows: Array<Record<string, string>> }
  /** Every text entry joined (Markdown, CSV, HTML, JSON, transcripts), for searching for what must never be in it. */
  all: string
}

/** Asks for an export for `userId` (a row, as the route makes), builds it, and reads it back from storage. */
export async function exportOf(userId: string, o: BuildOptions & { now?: Date; exportId?: string } = {}): Promise<Unpacked> {
  const exportId = o.exportId ?? (await q<{ id: string }>(`INSERT INTO exports (id, user_id) VALUES (gen_random_uuid()::text, $1) RETURNING id`, [userId]))[0]!.id
  const built = await buildExport(userId, exportId, o.now ?? new Date(), o)
  const stored = await getObject(built.key)
  if (!stored) throw new Error('the export was not stored')
  const files = unzip(stored.data)
  const dec = new TextDecoder()
  const text = (path: string) => {
    const f = files.get(path)
    if (!f) throw new Error(`${path} is not in the export: ${[...files.keys()].join(', ')}`)
    return dec.decode(f)
  }
  const all = [...files].filter(([k]) => /\.(md|csv|html|json|txt)$/.test(k)).map(([k, v]) => `${k}\n${dec.decode(v)}`).join('\n')
  const table = (path: string) => {
    const [header = [], ...rest] = parseCsv(text(path))
    return { header, rows: rest.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? '']))) }
  }
  return { built, exportId, zip: stored.data, files, text, table, all }
}

/**
 * A file's shape: its text with what changes from run to run masked (times and days, a file's short id, the seeded
 * person's number and addresses), so a golden copy can hold every heading, label, separator and line pattern.
 */
export function shape(text: string, mask: Record<string, string> = {}): string {
  let s = text
  for (const [value, name] of Object.entries(mask)) s = s.split(value).join(name)
  return s
    .replace(/[A-Z][a-z]+ \d{1,2}, \d{4} at \d{1,2}:\d{2} [AP]M [A-Z]+(?:[+-]\d{1,2}(?::\d{2})?)?/g, '<long>')
    .replace(/[A-Z][a-z]{2} \d{1,2}, \d{4} at \d{1,2}(?::\d{2})? [AP]M/g, '<at>')
    .replace(/[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M/g, '<stamp>')
    .replace(/[A-Z][a-z]{2} \d{1,2}, \d{4}/g, '<day>')
    .replace(/\b(image|audio|video|file)-[0-9a-f]{8}\b/g, '$1-<id>')
    // A saved file's folder is the month it was saved, which is the day the test runs.
    .replace(/files\/saved-for-you\/\d{4}-\d{2}\//g, 'files/saved-for-you/<month>/')
    .replace(/files\/saved-for-you\/<month>\/[0-9a-f]{8}\.png/g, 'files/saved-for-you/<month>/<id>.png')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/g, '<utc>')
    .replace(/\b\d{4}-\d{2}-\d{2} \d{2}:\d{2}\b/g, '<time>')
}

/**
 * A CSV file's rows, read as RFC 4180 has them (quoted cells may hold commas, quotes and line breaks), after the
 * byte order mark. Written apart from the export's own writer, so a mistake in one is not hidden by the other.
 */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\ufeff/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') (cell += '"'), i++
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') row.push(cell), (cell = '')
    else if (ch === '\r' && s[i + 1] === '\n') {
      row.push(cell), rows.push(row), (row = []), (cell = ''), i++
    } else if (ch === '\n') throw new Error(`a bare line feed outside quotes at ${i}: lines end in CRLF`)
    else cell += ch
  }
  if (cell || row.length) throw new Error('the last row does not end in CRLF')
  return rows
}
