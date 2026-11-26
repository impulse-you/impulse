// Random tokens for sessions, secure links and sign-in codes. Only a hash is
// stored, so a database leak does not hand out working links.
import { createHash, randomBytes, randomInt } from 'node:crypto'

export function newToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url')
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url')
}

export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

/** A random 6-character agent mailbox name: lowercase letters and digits. */
export function newMailbox(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789'
  let s = ''
  for (let i = 0; i < 6; i++) s += alphabet[randomInt(0, alphabet.length)]
  return s
}
