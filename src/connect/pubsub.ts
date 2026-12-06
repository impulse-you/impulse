// Checks the token Pub/Sub signs onto each push it delivers (#304, Gmail push). The push subscription is made with an
// OIDC token (scripts/google-push-setup.ts): Google signs a short JWT as our push service account, for our audience,
// and puts it in the Authorization header. Only a token that passes every check below is taken:
// - signed with RS256 by one of Google's current keys (the jwks_uri of https://accounts.google.com, fetched with a
//   timeout and kept for as long as Google's Cache-Control says, an hour at most);
// - issued by Google (`iss`), for our audience (`aud`), as our push service account (`email`, verified);
// - not expired (`exp`) and not issued in the future (`iat`). Google says a push's token may be up to an hour old.
import { createPublicKey, createVerify, type KeyObject } from 'node:crypto'
import { fetchWith } from '../http.ts'

export const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs'
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com'])
/** Clocks differ a little: this much either way is allowed. */
const SKEW_S = 60

let cache: { keys: Map<string, KeyObject>; until: number; fetched: number } | undefined

/** Forgets the keys (tests). */
export const forgetKeys = () => void (cache = undefined)

/** Google's keys could not be read: the push is not answered with a refusal, so Pub/Sub sends it again. */
export class KeysUnavailable extends Error {}

async function fetchKeys(now: number) {
  let r: Response
  try {
    r = await fetchWith('google', GOOGLE_CERTS, { timeoutMs: 5_000 })
  } catch (e) {
    throw new KeysUnavailable(`Google's keys not read: ${String(e).slice(0, 120)}`)
  }
  if (!r.ok) throw new KeysUnavailable(`Google's keys not read: ${r.status}`)
  const d = (await r.json()) as { keys?: Array<{ kid?: string; kty?: string; n?: string; e?: string }> }
  const keys = new Map<string, KeyObject>()
  for (const k of d.keys ?? []) if (k.kid && k.kty === 'RSA' && k.n && k.e) keys.set(k.kid, createPublicKey({ key: { kty: 'RSA', n: k.n, e: k.e }, format: 'jwk' }))
  const maxAge = Number(/max-age=(\d+)/.exec(r.headers.get('cache-control') ?? '')?.[1] ?? 3600)
  cache = { keys, until: now + Math.min(3600, Math.max(60, maxAge)) * 1000, fetched: now }
}

/** The key a token names, fetching Google's set when it has expired, or once a minute at most for a key not known. */
async function keyFor(kid: string, now: number): Promise<KeyObject | undefined> {
  if (!cache || now >= cache.until || (!cache.keys.has(kid) && now - cache.fetched > 60_000)) await fetchKeys(now)
  return cache!.keys.get(kid)
}

const part = (s: string | undefined): Record<string, unknown> | undefined => {
  try {
    const v = JSON.parse(Buffer.from(s ?? '', 'base64url').toString('utf8')) as unknown
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether `authorization` ("Bearer <jwt>") is a token Pub/Sub signed for this audience as this service account.
 * Throws KeysUnavailable when Google's keys cannot be read.
 */
export async function verifyPushToken(authorization: string | undefined, o: { audience: string; email: string; now?: number }): Promise<boolean> {
  const m = /^Bearer\s+([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization?.trim() ?? '')
  if (!m) return false
  const [, h, p, sig] = m
  const head = part(h)
  const claims = part(p)
  if (!head || !claims || head.alg !== 'RS256' || typeof head.kid !== 'string') return false
  const now = o.now ?? Date.now()
  const key = await keyFor(head.kid, now)
  if (!key) return false
  if (!createVerify('RSA-SHA256').update(`${h}.${p}`).verify(key, Buffer.from(sig!, 'base64url'))) return false
  const s = now / 1000
  return ISSUERS.has(String(claims.iss)) && claims.aud === o.audience && claims.email === o.email && claims.email_verified === true
    && typeof claims.exp === 'number' && claims.exp > s - SKEW_S && (typeof claims.iat !== 'number' || claims.iat < s + SKEW_S)
}
