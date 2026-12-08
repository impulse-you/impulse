// Builds small zips in memory for tests, with knobs to make them wrong on purpose (an encrypted flag, an unknown
// method, a declared size that lies), which a real zip tool will not write.
import { crc32, deflateRawSync } from 'node:zlib'

export interface Item {
  name: string
  data: Buffer | string
  /** 0 stored, 8 deflated (the default), anything else to test refusal. */
  method?: number
  encrypted?: boolean
  /** The uncompressed size written in the directory, to test a lie. */
  claimSize?: number
}

export function makeZip(items: Item[], o: { comment?: string } = {}): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const it of items) {
    const raw = Buffer.isBuffer(it.data) ? it.data : Buffer.from(it.data)
    const method = it.method ?? 8
    const body = method === 8 ? deflateRawSync(raw) : raw
    const name = Buffer.from(it.name)
    const flags = (it.encrypted ? 1 : 0) | 0x800
    const crc = crc32(raw)
    const size = it.claimSize ?? raw.length
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, body)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(size, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += 30 + name.length + body.length
  }
  const cd = Buffer.concat(centrals)
  const comment = Buffer.from(o.comment ?? '')
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(items.length, 8)
  end.writeUInt16LE(items.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(comment.length, 20)
  return Buffer.concat([...locals, cd, end, comment])
}

/** Reads a buffer the way storage does, by range. */
export const readerOf = (b: Buffer) => async (start: number, end: number) => b.subarray(start, Math.min(end, b.length))
