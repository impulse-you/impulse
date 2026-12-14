// The zip reader lives in shared/zip.ts, so the server and the app hold one copy of it. The server inflates with
// node:zlib, which stops at the cap itself.
import { inflateRawSync } from 'node:zlib'
import { readEntry as read, type ReadAt, type ZipEntry } from '../../shared/zip.ts'

export { BadZip, listZip, ZIP_CAPS, type Inflate, type ReadAt, type ZipEntry } from '../../shared/zip.ts'

export const nodeInflate = (data: Uint8Array, maxBytes: number): Uint8Array => inflateRawSync(data, { maxOutputLength: maxBytes })

/** The bytes of one entry, inflated against `maxBytes` whatever size it declares. */
export async function readEntry(e: ZipEntry, size: number, readAt: ReadAt, maxBytes: number): Promise<Buffer> {
  const b = await read(e, size, readAt, maxBytes, nodeInflate)
  return Buffer.from(b.buffer, b.byteOffset, b.length)
}
