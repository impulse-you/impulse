// Impulse's Google Cloud service account (GCP_SERVICE_ACCOUNT_KEY): an access
// token for its own APIs, used by the vault (KMS) and by calls (Gemini Live). Notifications to the Android app use
// the same grant, with the key Firebase was given when that is another one (web/fcm.ts).
import { createSign } from 'node:crypto'
import { config } from './config.ts'
import { fetchWith } from './http.ts'

interface ServiceAccount {
  client_email: string
  private_key: string
  token_uri: string
  project_id: string
}

/** A service account from its key: JSON, or base64 of it. Impulse's own unless another key is given. */
export function serviceAccount(raw: string | undefined = config.kms.serviceAccountKey): ServiceAccount {
  if (!raw) throw new Error('GCP_SERVICE_ACCOUNT_KEY is not set')
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')
  return JSON.parse(text) as ServiceAccount
}

/** One token kept per account, by its address: the memory is only a cache, and a new copy asks again. */
const tokens = new Map<string, { value: string; until: number }>()
/** Forgets the kept tokens, so the next call asks again (a test that changes the key). */
export const forgetTokens = () => tokens.clear()

/** Asks in flight, by account: two sends at the same moment share one ask and do not each make their own. */
const asking = new Map<string, Promise<string>>()

/** An OAuth access token for a service account (signed JWT grant), cached until near expiry. */
export async function accessToken(raw?: string): Promise<string> {
  const sa = serviceAccount(raw)
  const token = tokens.get(sa.client_email)
  if (token && token.until > Date.now() + 60_000) return token.value
  const going = asking.get(sa.client_email)
  if (going) return going
  const ask = grant(sa).finally(() => asking.delete(sa.client_email))
  asking.set(sa.client_email, ask)
  return ask
}

async function grant(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: sa.token_uri, iat: now, exp: now + 3600 })}`
  const sig = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url')
  const r = await fetchWith('google', sa.token_uri, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
  })
  const d = (await r.json()) as { access_token?: string; expires_in?: number; error_description?: string }
  if (!d.access_token) throw new Error(`Google token: ${d.error_description ?? r.status}`)
  const got = { value: d.access_token, until: Date.now() + (d.expires_in ?? 3600) * 1000 }
  tokens.set(sa.client_email, got)
  return got.value
}
