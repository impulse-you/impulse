// Links to files in R2 (screenshots, generated images, voice notes) that a
// channel can fetch: /m/<key>?s=<signature>. The signature is an HMAC of the
// key, so links cannot be guessed or altered; no login is needed to open one,
// which is what WhatsApp and Linq need to download media.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { config } from '../config.ts'
import { appLink } from '../agent/outbox.ts'

function sign(key: string): string {
  const secret = config.sessionSecret
  if (!secret) throw new Error('SESSION_SECRET is not set')
  return createHmac('sha256', secret).update(`media:${key}`).digest('base64url').slice(0, 32)
}

export function mediaUrl(key: string): string {
  return appLink(`/m/${key.split('/').map(encodeURIComponent).join('/')}?s=${sign(key)}`)
}

/** The signature alone, for an address of ours that is not a stored file's (a guide's map, made when first asked for). */
export const mediaSignature = (key: string): string => sign(key)

export function verifyMedia(key: string, s: string): boolean {
  const want = Buffer.from(sign(key))
  const got = Buffer.from(s)
  return want.length === got.length && timingSafeEqual(want, got)
}
