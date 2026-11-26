// Authenticator codes (RFC 6238, SHA-1, 6 digits, 30 s) from a setup key
// saved in the vault, so the agent can sign in where 2FA is on (R5.3).
import { createHmac } from 'node:crypto'

export function base32Decode(s: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const clean = s.toUpperCase().replace(/[\s=-]/g, '')
  let bits = ''
  for (const ch of clean) {
    const v = alphabet.indexOf(ch)
    if (v < 0) throw new Error('not a valid setup key')
    bits += v.toString(2).padStart(5, '0')
  }
  const bytes = bits.match(/.{8}/g) ?? []
  return Buffer.from(bytes.map((b) => parseInt(b, 2)))
}

/** Accepts a bare setup key or an otpauth:// URI. */
export function secretFrom(input: string): string {
  const t = input.trim()
  if (t.startsWith('otpauth://')) return new URL(t).searchParams.get('secret') ?? ''
  return t
}

export function totp(secret: string, now = Date.now(), step = 30, digits = 6): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / step)))
  const h = createHmac('sha1', base32Decode(secretFrom(secret))).update(counter).digest()
  const o = h[h.length - 1]! & 0xf
  const n = (h.readUInt32BE(o) & 0x7fffffff) % 10 ** digits
  return String(n).padStart(digits, '0')
}
