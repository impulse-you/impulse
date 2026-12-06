// Links to files in R2 (screenshots, generated images, voice notes) that a
// channel can fetch: /m/<key>?s=<signature>. The signature is an HMAC of the
// key, so links cannot be guessed or altered; no login is needed to open one,
// which is what WhatsApp and Linq need to download media.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { config } from '../config.ts'
import { appLink } from '../agent/outbox.ts'
import { getObject } from './r2.ts'
import { linkable } from './keys.ts'
import { timed, type TimedFetch } from '../http.ts'

function sign(key: string): string {
  const secret = config.sessionSecret
  if (!secret) throw new Error('SESSION_SECRET is not set')
  return createHmac('sha256', secret).update(`media:${key}`).digest('base64url').slice(0, 32)
}

export function mediaUrl(key: string): string {
  // A link opens without a login, so the folders that must never leave this way are refused here, whoever asks.
  if (!linkable(key)) throw new Error('This file cannot be linked.')
  return appLink(`/m/${key.split('/').map(encodeURIComponent).join('/')}?s=${sign(key)}`)
}

/** The signature alone, for an address of ours that is not a stored file's (a guide's map, made when first asked for). */
export const mediaSignature = (key: string): string => sign(key)

export function verifyMedia(key: string, s: string): boolean {
  if (!linkable(key)) return false
  const want = Buffer.from(sign(key))
  const got = Buffer.from(s)
  return want.length === got.length && timingSafeEqual(want, got)
}

/** The storage key behind one of our own signed links, or undefined for any other address. */
export function keyOfLink(url: string): string | undefined {
  try {
    const p = new URL(url)
    if (p.host !== new URL(config.publicUrl).host || !p.pathname.startsWith('/m/')) return undefined
    const key = decodeURIComponent(p.pathname.slice(3))
    return verifyMedia(key, p.searchParams.get('s') ?? '') ? key : undefined
  } catch {
    return undefined
  }
}

/** The bytes a link points to: one of our own is read straight from storage, any other is fetched with `f`. */
export async function readMedia(url: string, f: typeof fetch | TimedFetch = timed('media')): Promise<{ data: Uint8Array; mime: string }> {
  const key = keyOfLink(url)
  if (key) {
    const o = await getObject(key)
    if (!o) throw new Error('the stored file is gone')
    return { data: o.data, mime: o.contentType }
  }
  const r = await f(url)
  if (!r.ok) throw new Error(`file download ${r.status}`)
  return { data: new Uint8Array(await r.arrayBuffer()), mime: r.headers.get('content-type') ?? 'application/octet-stream' }
}
