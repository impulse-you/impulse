// Google, connected from the phone: its iPhone and Android clients sign in with no secret (PKCE), and the browser sign
// in returns to the app on the client's own reversed scheme. The same permissions the hosted Impulse asks for. The
// phone then reads Gmail with the person's own token: what is asked for, when it is asked. Google's push needs a
// server, so new mail is read when Impulse opens (sync.ts). Expo Go cannot receive Google's return, so Google is
// offered only in the app's own build.
import { Platform } from 'react-native'
import { isRunningInExpoGo } from 'expo'
import { AuthRequest, exchangeCodeAsync, refreshAsync, revokeAsync } from 'expo-auth-session'
import { CLIENTS, googleScheme } from './clients'
import { addProvider, connected, tokenFor, type Tokens } from './accounts'
import { sendMailWith } from '../work/mail'

const DISCOVERY = { authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth', tokenEndpoint: 'https://oauth2.googleapis.com/token', revocationEndpoint: 'https://oauth2.googleapis.com/revoke' }

/** The same permissions as the hosted Impulse (src/connect/oauth.ts GOOGLE_SCOPES). */
export const GOOGLE_SCOPES = [
  'openid', 'email', 'profile',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/presentations',
  'https://www.googleapis.com/auth/contacts.readonly',
]

const clientId = () => (Platform.OS === 'ios' ? CLIENTS.googleIos : CLIENTS.googleAndroid)
const redirectUri = () => `${googleScheme(clientId())}:/oauth2redirect/google`
const tokensOf = (r: { accessToken: string; refreshToken?: string | undefined; expiresIn?: number | undefined }, old?: Tokens): Tokens => ({ access: r.accessToken, refresh: r.refreshToken ?? old?.refresh, ...(r.expiresIn ? { expiresAt: Date.now() + r.expiresIn * 1000 } : {}) })

addProvider({
  id: 'google',
  name: 'Google',
  description: 'Gmail, Calendar and Drive',
  available: () => !!clientId() && !isRunningInExpoGo() && (Platform.OS === 'ios' || Platform.OS === 'android'),
  async connect() {
    const request = new AuthRequest({ clientId: clientId(), scopes: GOOGLE_SCOPES, redirectUri: redirectUri(), usePKCE: true, extraParams: { access_type: 'offline', prompt: 'consent select_account' } })
    const result = await request.promptAsync(DISCOVERY)
    if (result.type !== 'success') throw new Error(result.type === 'error' ? (result.error?.message ?? 'Google said no.') : 'Connecting was cancelled.')
    const t = await exchangeCodeAsync({ clientId: clientId(), code: result.params.code!, redirectUri: redirectUri(), extraParams: { code_verifier: request.codeVerifier ?? '' } }, DISCOVERY)
    const me = (await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${t.accessToken}` } })).json()) as { email?: string }
    return { label: me.email ?? 'Google account', tokens: tokensOf(t) }
  },
  async refresh(old) {
    return tokensOf(await refreshAsync({ clientId: clientId(), refreshToken: old.refresh! }, DISCOVERY), old)
  },
  async revoke(t) {
    await revokeAsync({ clientId: clientId(), token: t.refresh ?? t.access }, DISCOVERY)
  },
})

// ---- Gmail -----------------------------------------------------------------------------------------------------

export interface Mail { id: string; from: string; subject: string; date: string; snippet: string }

/** A Gmail call for the first working Google account, or undefined when none is connected. */
async function gmail<T>(path: string, init: RequestInit = {}): Promise<T | undefined> {
  const [a] = await connected('google')
  if (!a) return undefined
  const token = await tokenFor(a)
  if (!token) return undefined
  const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` } })
  if (!r.ok) throw new Error(`Gmail answered ${r.status}.`)
  return (await r.json()) as T
}

export const hasGmail = async () => (await connected('google')).length > 0

/** Mail matching a Gmail search ("from:sam newer_than:7d"), newest first, as headers and a snippet. */
export async function searchMail(q: string, max = 6): Promise<Mail[]> {
  const list = await gmail<{ messages?: Array<{ id: string }> }>(`messages?q=${encodeURIComponent(q)}&maxResults=${max}`)
  const out: Mail[] = []
  for (const m of list?.messages ?? []) {
    const full = await gmail<{ id: string; snippet: string; payload: { headers: Array<{ name: string; value: string }> } }>(`messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`)
    if (!full) continue
    const h = (n: string) => full.payload.headers.find((x) => x.name.toLowerCase() === n)?.value ?? ''
    out.push({ id: full.id, from: h('from'), subject: h('subject'), date: h('date'), snippet: full.snippet })
  }
  return out
}

/** RFC 822, base64url, as Gmail takes a message to send. Line breaks are taken out of the address and subject, so
 * neither can add a header of its own. */
export function rawMail(to: string, subject: string, body: string): string {
  const one = (x: string) => x.replace(/[\r\n]+/g, ' ').trim()
  const head = [`To: ${one(to)}`, `Subject: =?UTF-8?B?${base64(one(subject))}?=`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64']
  return base64(`${head.join('\r\n')}\r\n\r\n${base64(body)}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const base64 = (s: string) => btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join(''))

// A yes to a draft sends it from the person's Gmail (work/mail.ts asks for it, rules/gate.ts holds it).
sendMailWith({ can: hasGmail, send: async (d) => {
  const sent = await gmail<{ id: string }>('messages/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ raw: rawMail(d.to, d.subject, d.body) }) })
  return sent ? `Sent to ${d.to}.` : 'Your Google account is no longer connected, so nothing was sent.'
} })
