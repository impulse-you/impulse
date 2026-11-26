// Webhook signature checks for every provider, on the raw request body.
// Each returns false rather than throwing, so a route can answer 401.
import { createHmac, timingSafeEqual } from 'node:crypto'

function same(a: string | Buffer, b: string | Buffer): boolean {
  const x = Buffer.isBuffer(a) ? a : Buffer.from(a)
  const y = Buffer.isBuffer(b) ? b : Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Meta (WhatsApp): X-Hub-Signature-256 = "sha256=" + hex HMAC-SHA256(app secret, body). */
export function verifyMeta(rawBody: string, header: string | null | undefined, appSecret: string): boolean {
  if (!header?.startsWith('sha256=')) return false
  return same(header.slice(7), createHmac('sha256', appSecret).update(rawBody).digest('hex'))
}

/** Telegram: the secret_token set with setWebhook comes back in X-Telegram-Bot-Api-Secret-Token. */
export function verifyTelegram(header: string | null | undefined, secret: string): boolean {
  return !!header && same(header, secret)
}

/**
 * Twilio: X-Twilio-Signature = base64 HMAC-SHA1(auth token, the full public URL
 * + each POST parameter name and value, sorted by name).
 */
export function verifyTwilio(url: string, params: Record<string, string>, header: string | null | undefined, authToken: string): boolean {
  if (!header) return false
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('')
  return same(header, createHmac('sha1', authToken).update(data).digest('base64'))
}

/**
 * Standard Webhooks / Svix (Linq and Resend): headers webhook-id (svix-id),
 * webhook-timestamp, webhook-signature ("v1,<base64>" entries, space
 * separated); key = base64-decoded secret after "whsec_"; signed content
 * "{id}.{timestamp}.{body}"; timestamps older than 5 minutes are refused.
 */
export function verifyStandardWebhook(
  rawBody: string,
  h: { id?: string | null; timestamp?: string | null; signature?: string | null },
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  if (!h.id || !h.timestamp || !h.signature) return false
  const ts = Number(h.timestamp)
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) return false
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64')
  const expected = createHmac('sha256', key).update(`${h.id}.${h.timestamp}.${rawBody}`).digest('base64')
  return h.signature.split(' ').some((part) => {
    const [v, sig] = part.split(',')
    return v === 'v1' && !!sig && same(sig, expected)
  })
}
