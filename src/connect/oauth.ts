// Connecting accounts (R7): one OAuth flow for every provider. The agent
// sends a link in chat (or the person clicks Connect in Settings); the
// tokens are sealed with the vault's KMS envelope and refreshed when needed.
import { AsyncLocalStorage } from 'node:async_hooks'
import { route, json } from '../server.ts'
import { AuthError } from '../web/auth.ts'
import { config } from '../config.ts'
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { connectors } from '../db/schema.ts'
import { seal, unseal } from '../vault/kms.ts'
import { createLink, findLink, useLink } from '../agent/links.ts'
import { events, jobs } from '../db/repo.ts'
import { randomUUID } from 'node:crypto'
import { fetchWith } from '../http.ts'

export interface Provider {
  id: string
  name: string
  authUrl: string
  tokenUrl: string
  scopes: string[]
  clientId: string | undefined
  clientSecret: string | undefined
  params?: Record<string, string>
  /** Reads who connected, for Settings ("Connected as …"). */
  account?(accessToken: string): Promise<string | undefined>
  scopeSeparator?: string
  /** Token endpoint wants HTTP basic auth instead of form credentials. */
  basicAuth?: boolean
}

const GOOGLE_SCOPES = [
  'openid', 'email', 'profile',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  // The same permissions Instinct asks for. Calendar is events only: Impulse never manages calendars themselves.
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/presentations',
  'https://www.googleapis.com/auth/contacts.readonly',
]

/**
 * Each permission Google can grant, as a person reads it (the export, export/words.ts): what Impulse may read, and
 * what it may also change. The short names are what Google reports for openid, email and profile.
 */
export const SCOPE_WORDS: Record<string, string> = {
  openid: 'Confirm it is you',
  email: 'See your email address',
  profile: 'See your name and picture',
  'https://www.googleapis.com/auth/userinfo.email': 'See your email address',
  'https://www.googleapis.com/auth/userinfo.profile': 'See your name and picture',
  'https://www.googleapis.com/auth/gmail.modify': 'Read, send and organise your mail',
  'https://www.googleapis.com/auth/gmail.readonly': 'Read your mail',
  'https://www.googleapis.com/auth/gmail.send': 'Send mail for you',
  'https://www.googleapis.com/auth/gmail.settings.basic': 'Read and change your mail settings',
  'https://www.googleapis.com/auth/calendar.events': 'Read and change your calendar events',
  'https://www.googleapis.com/auth/calendar.readonly': 'Read your calendars',
  'https://www.googleapis.com/auth/calendar': 'Read and change your calendars',
  'https://www.googleapis.com/auth/tasks': 'Read and change your tasks',
  'https://www.googleapis.com/auth/drive': 'Read and change your files in Drive',
  'https://www.googleapis.com/auth/documents': 'Read and change your documents',
  'https://www.googleapis.com/auth/spreadsheets': 'Read and change your spreadsheets',
  'https://www.googleapis.com/auth/presentations': 'Read and change your presentations',
  'https://www.googleapis.com/auth/contacts.readonly': 'Read your contacts',
}

export function providers(): Record<string, Provider> {
  return {
    google: {
      id: 'google', name: 'Google', authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
      scopes: GOOGLE_SCOPES, clientId: config.google.clientId, clientSecret: config.google.clientSecret,
      params: { access_type: 'offline', prompt: 'select_account consent', include_granted_scopes: 'true' },
      account: async (t) => ((await (await fetchWith('oauth', 'https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${t}` } })).json()) as { email?: string }).email,
    },
    outlook: {
      id: 'outlook', name: 'Outlook', authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      scopes: ['offline_access', 'openid', 'email', 'User.Read', 'Mail.ReadWrite', 'Mail.Send', 'Calendars.ReadWrite'], clientId: config.microsoft.clientId, clientSecret: config.microsoft.clientSecret,
      account: async (t) => ((await (await fetchWith('oauth', 'https://graph.microsoft.com/v1.0/me', { headers: { authorization: `Bearer ${t}` } })).json()) as { mail?: string; userPrincipalName?: string }).mail ?? undefined,
    },
    github: {
      id: 'github', name: 'GitHub', authUrl: 'https://github.com/login/oauth/authorize', tokenUrl: 'https://github.com/login/oauth/access_token',
      scopes: [], clientId: config.github.clientId, clientSecret: config.github.clientSecret,
      account: async (t) => ((await (await fetchWith('oauth', 'https://api.github.com/user', { headers: { authorization: `Bearer ${t}`, 'user-agent': 'impulse' } })).json()) as { login?: string }).login,
    },
    slack: {
      id: 'slack', name: 'Slack', authUrl: 'https://slack.com/oauth/v2/authorize', tokenUrl: 'https://slack.com/api/oauth.v2.access',
      scopes: [], clientId: config.slack.clientId, clientSecret: config.slack.clientSecret, scopeSeparator: ',',
      params: { user_scope: 'channels:history,channels:read,chat:write,groups:history,im:history,im:read,mpim:history,reactions:write,reminders:write,search:read,users:read' },
    },
    notion: {
      id: 'notion', name: 'Notion', authUrl: 'https://api.notion.com/v1/oauth/authorize', tokenUrl: 'https://api.notion.com/v1/oauth/token',
      scopes: [], clientId: config.notion.clientId, clientSecret: config.notion.clientSecret, params: { owner: 'user' }, basicAuth: true,
    },
    linear: {
      id: 'linear', name: 'Linear', authUrl: 'https://linear.app/oauth/authorize', tokenUrl: 'https://api.linear.app/oauth/token',
      scopes: ['read', 'write', 'issues:create', 'comments:create'], clientId: config.linear.clientId, clientSecret: config.linear.clientSecret, scopeSeparator: ',',
    },
  }
}

export const redirectUri = (id: string) => `${config.publicUrl.replace(/\/$/, '')}/api/connect/${id}/callback`

interface Tokens {
  access_token: string
  refresh_token?: string
  expires_at?: number
  scope?: string
}

const aad = (userId: string, provider: string) => `connector:${userId}:${provider}`
const theirs = (userId: string, provider: string) => and(eq(connectors.userId, userId), eq(connectors.provider, provider))

/** A token endpoint's refusal, with the provider's own error code ("invalid_grant") as well as its words. */
export class OAuthError extends Error {
  readonly code: string
  constructor(provider: string, code: string, description?: string) {
    super(`${provider} token: ${code}${description ? `: ${description}` : ''}`)
    this.code = code
  }
}

/**
 * The account no longer lets Impulse in: the person removed its access, changed their password, or the provider
 * expired the grant. Only connecting it again mends it, so nothing tries it until then. Its code stays the
 * provider's, and its words tell the agent what to do.
 */
export class ConnectorBroken extends OAuthError {
  readonly provider: string
  readonly account: string
  constructor(provider: string, account: string) {
    super(providers()[provider]?.name ?? provider, 'invalid_grant', `${account || provider} no longer lets Impulse in. Send the person a connect link (connect_account ${provider}) to connect again.`)
    this.provider = provider
    this.account = account
  }
}

/** Which providers a person has connected. */
export async function connectedProviders(userId: string): Promise<Set<string>> {
  return new Set((await connectedAccounts(userId)).keys())
}

/** Each connected provider and the accounts on it (email addresses, when the provider says), main one first. */
export async function connectedAccounts(userId: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  for (const r of await orm().select({ p: connectors.provider, a: connectors.account }).from(connectors).where(eq(connectors.userId, userId)).orderBy(connectors.createdAt)) out.set(r.p, [...(out.get(r.p) ?? []), r.a])
  return out
}

/** The parts of a Google account Impulse can use, in the order they are shown. */
export type Service = 'mail' | 'calendar' | 'tasks' | 'drive' | 'docs' | 'sheets' | 'slides' | 'contacts'
const GOOGLE_SERVICES: Array<[Service, RegExp]> = [
  ['mail', /(^|\/)(gmail\.|mail\.google\.com)/],
  ['calendar', /\/auth\/calendar/],
  ['tasks', /\/auth\/tasks/],
  ['drive', /\/auth\/drive/],
  ['docs', /\/auth\/documents/],
  ['sheets', /\/auth\/spreadsheets/],
  ['slides', /\/auth\/presentations/],
  ['contacts', /\/auth\/contacts/],
]
/**
 * Which parts of an account the person actually allowed, from the permissions Google reported when they
 * connected it (they can untick any of them on Google's screen). Other providers have one part only.
 */
export function servicesOf(provider: string, scopes: string[]): Service[] {
  return provider === 'google' ? GOOGLE_SERVICES.filter(([, re]) => scopes.some((s) => re.test(s))).map(([name]) => name) : []
}
/** For each provider, what each connected account lets Impulse use. */
export async function connectedAccess(userId: string): Promise<Map<string, Record<string, Service[]>>> {
  const out = new Map<string, Record<string, Service[]>>()
  for (const r of await orm().select({ p: connectors.provider, a: connectors.account, s: connectors.scopes }).from(connectors).where(eq(connectors.userId, userId))) out.set(r.p, { ...(out.get(r.p) ?? {}), [r.a]: servicesOf(r.p, r.s ?? []) })
  return out
}

/** The link the agent sends in chat to connect an account (works once, 24 hours). */
export async function connectLink(userId: string, provider: string, channel?: string | null): Promise<string> {
  const l = await createLink(userId, 'connect', { provider }, { channel: channel ?? null })
  return l.url.replace('/s/', `/api/connect/${provider}?t=`)
}

export function authorizeUrl(p: Provider, state: string): string {
  if (!p.clientId) throw new AuthError(`${p.name} is not available yet.`, 503)
  const u = new URL(p.authUrl)
  u.searchParams.set('client_id', p.clientId)
  u.searchParams.set('redirect_uri', redirectUri(p.id))
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('state', state)
  if (p.scopes.length) u.searchParams.set('scope', p.scopes.join(p.scopeSeparator ?? ' '))
  for (const [k, v] of Object.entries(p.params ?? {})) u.searchParams.set(k, v)
  return u.toString()
}

async function tokenRequest(p: Provider, body: Record<string, string>): Promise<Tokens> {
  const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }
  const form = new URLSearchParams(body)
  if (p.basicAuth) headers.authorization = 'Basic ' + Buffer.from(`${p.clientId}:${p.clientSecret}`).toString('base64')
  else {
    form.set('client_id', p.clientId!)
    form.set('client_secret', p.clientSecret!)
  }
  const r = await fetchWith('oauth', p.tokenUrl, { method: 'POST', headers, body: form })
  const d = (await r.json()) as Record<string, any>
  const access = d.access_token ?? d.authed_user?.access_token
  if (!access) throw new OAuthError(p.name, String(d.error ?? r.status), d.error_description ? String(d.error_description) : undefined)
  return {
    access_token: access,
    ...(d.refresh_token ?? d.authed_user?.refresh_token ? { refresh_token: d.refresh_token ?? d.authed_user?.refresh_token } : {}),
    ...(d.expires_in ? { expires_at: Date.now() + Number(d.expires_in) * 1000 } : {}),
    ...(d.scope ?? d.authed_user?.scope ? { scope: String(d.scope ?? d.authed_user?.scope) } : {}),
  }
}

const scopesOf = (t: Tokens) => (t.scope ?? '').split(/[ ,]+/).filter(Boolean)

export async function saveTokens(userId: string, provider: string, t: Tokens, account?: string) {
  const sealed = Buffer.from(await seal(t, aad(userId, provider)))
  const scopes = scopesOf(t)
  // Connecting the same account again refreshes it, and mends it when it was broken: it is read again at the next
  // pass rather than six hours after the last pass skipped it. A different account is added beside it.
  await orm()
    .insert(connectors)
    .values({ userId, provider, account: (account ?? '').toLowerCase(), scopes, sealed })
    .onConflictDoUpdate({
      target: [connectors.userId, connectors.provider, connectors.account],
      set: { scopes, sealed, brokenAt: null, indexedAt: sql`CASE WHEN ${connectors.brokenAt} IS NULL THEN ${connectors.indexedAt} END` },
    })
}

/**
 * The accounts connected on a provider, the first connected (the main one) first. `working` leaves out the ones
 * that no longer let Impulse in, for what reads them on its own (the six-hourly read).
 */
export async function accountsOf(userId: string, provider: string, o: { working?: boolean } = {}): Promise<string[]> {
  const where = o.working ? and(theirs(userId, provider), isNull(connectors.brokenAt)) : theirs(userId, provider)
  return (await orm().select({ a: connectors.account }).from(connectors).where(where).orderBy(connectors.createdAt)).map((r) => r.a)
}

/** For each provider, the accounts that no longer let Impulse in, which Settings offers to reconnect. */
export async function brokenAccounts(userId: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  for (const r of await orm().select({ p: connectors.provider, a: connectors.account }).from(connectors).where(and(eq(connectors.userId, userId), isNotNull(connectors.brokenAt))).orderBy(connectors.createdAt)) out.set(r.p, [...(out.get(r.p) ?? []), r.a])
  return out
}

/**
 * Marks an account broken, once: only the read that saw these tokens marks it, so a reconnect that landed while the
 * refresh was refused is not undone. The first to mark it tells the agent, which sends one reconnect link.
 */
async function markBroken(userId: string, provider: string, row: { id: string; account: string; sealed: Buffer }): Promise<void> {
  const [marked] = await orm().update(connectors).set({ brokenAt: new Date() })
    .where(and(eq(connectors.id, row.id), eq(connectors.sealed, row.sealed), isNull(connectors.brokenAt))).returning({ id: connectors.id })
  if (marked) await events.add(userId, 'connector_broken', { provider, account: row.account })
}

/** The Google account a tool call is acting on, set around each call (see connect/google.ts). */
export const currentAccount = new AsyncLocalStorage<string | undefined>()

/** A working access token for a connected account, refreshed when it is about to expire. */
export async function accessToken(userId: string, provider: string, account = currentAccount.getStore()): Promise<string> {
  const rows = await orm().select({ id: connectors.id, sealed: connectors.sealed, account: connectors.account, brokenAt: connectors.brokenAt }).from(connectors).where(theirs(userId, provider)).orderBy(connectors.createdAt)
  const want = account?.trim().toLowerCase()
  const row = want ? rows.find((r) => r.account === want) : rows[0]
  if (!rows.length) throw new Error(`${provider} is not connected. Send the person a connect link (connect_account).`)
  if (!row) throw new Error(`${account} is not one of their connected ${provider} accounts (${rows.map((r) => r.account).join(', ')}).`)
  if (row.brokenAt) throw new ConnectorBroken(provider, row.account)
  const t = await unseal<Tokens>(row.sealed, aad(userId, provider))
  if (!t.expires_at || t.expires_at > Date.now() + 60_000) return t.access_token
  if (!t.refresh_token) throw new Error(`${provider} access expired; ask the person to connect again.`)
  const p = providers()[provider]!
  let fresh: Tokens
  try {
    fresh = await tokenRequest(p, { grant_type: 'refresh_token', refresh_token: t.refresh_token })
  } catch (err) {
    // Only a refresh refused for good marks the account. Anything else (the provider down, a network fault) is
    // tried again on the next use.
    if (!(err instanceof OAuthError) || err.code !== 'invalid_grant') throw err
    await markBroken(userId, provider, row)
    throw new ConnectorBroken(provider, row.account)
  }
  // Written to this row only: an account disconnected while the provider answered stays gone, and one marked
  // broken in the meantime stays broken.
  const kept = { ...t, ...fresh, refresh_token: fresh.refresh_token ?? t.refresh_token }
  await orm().update(connectors).set({ sealed: Buffer.from(await seal(kept, aad(userId, provider))), scopes: scopesOf(kept) })
    .where(and(eq(connectors.id, row.id), isNull(connectors.brokenAt)))
  return fresh.access_token
}

export async function connected(userId: string, provider: string): Promise<boolean> {
  return (await orm().select({ id: connectors.id }).from(connectors).where(theirs(userId, provider))).length > 0
}

/**
 * A path on this site to send someone back to, or nothing. It must start with one "/" (never "//" or "/\\",
 * which a browser reads as another site), and it must still be this site once a browser has read it: a browser
 * drops tabs and line breaks from an address, so "/\t/evil.example" would become "//evil.example".
 */
export function samePath(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 1024 || !v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\')) return undefined
  const site = 'http://impulse.invalid'
  try {
    const u = new URL(v, site)
    return u.origin === site ? u.pathname + u.search : undefined
  } catch {
    return undefined
  }
}

// ---- Routes ---------------------------------------------------------------

/** Start: from Settings (signed in) or from a chat link (?t=token, which also needs the owner signed in). */
route('GET', '/api/connect/:provider', async (_req, res, ctx) => {
  const p = providers()[ctx.params.provider!]
  if (!p) throw new AuthError('Unknown connector.', 404)
  const t = ctx.url.searchParams.get('t')
  if (!ctx.user) {
    res.writeHead(302, { location: `/signin?next=${encodeURIComponent(ctx.url.pathname + ctx.url.search)}` })
    return void res.end()
  }
  let state: string
  if (t) {
    const l = await findLink(t)
    if (!l || l.userId !== ctx.user.id || l.usedAt || l.expiresAt < new Date()) throw new AuthError('This link has expired. Ask Impulse for a new one.', 410)
    state = t
  } else {
    // A page that started the connection (the first-run step) asks to come back to itself; Settings asks nothing.
    const back = samePath(ctx.url.searchParams.get('back'))
    state = (await createLink(ctx.user.id, 'connect', { provider: p.id, ...(back ? { back } : {}) }, { ttlMs: 30 * 60_000 })).url.split('/s/')[1]!
  }
  res.writeHead(302, { location: authorizeUrl(p, state) })
  res.end()
})

route('GET', '/api/connect/:provider/callback', async (_req, res, ctx) => {
  const p = providers()[ctx.params.provider!]
  if (!p) throw new AuthError('Unknown connector.', 404)
  const state = ctx.url.searchParams.get('state') ?? ''
  const l = await findLink(state)
  // Back where the connection was started (checked again here, as it was when saved), else Settings.
  const to = (l?.purpose === 'connect' ? samePath((l.meta as { back?: unknown }).back) : undefined) ?? '/settings'
  const back = (q: string) => {
    res.writeHead(302, { location: `${to}${to.includes('?') ? '&' : '?'}${q}` })
    res.end()
  }
  if (!l || l.purpose !== 'connect' || (l.meta as { provider?: string }).provider !== p.id || l.usedAt || l.expiresAt < new Date()) return back('error=expired')
  // Only the person the link was made for finishes it. Someone else holding it (a forwarded chat link) would
  // otherwise attach their own account to that person's Impulse. The link stays usable by its owner.
  if (ctx.user?.id !== l.userId) return back('error=account')
  if (ctx.url.searchParams.get('error')) return back(`error=${encodeURIComponent(ctx.url.searchParams.get('error')!)}`)
  // A state is used once: of two callbacks racing on it, only the first goes on.
  if (!(await useLink(state))) return back('error=expired')
  // A provider that will not give tokens (a stale code, an outage) sends them back to try again, to Settings or to
  // the page that asked. The tokens are saved in one write, so nothing is half saved, and no read is started for an
  // account that was not connected.
  let tokens: Tokens
  let account: string | undefined
  try {
    tokens = await tokenRequest(p, { grant_type: 'authorization_code', code: ctx.url.searchParams.get('code') ?? '', redirect_uri: redirectUri(p.id) })
    account = await p.account?.(tokens.access_token).catch(() => undefined)
    await saveTokens(l.userId, p.id, tokens, account)
  } catch (err) {
    console.error(`[connect] ${p.id} not connected:`, String(err).slice(0, 200))
    return back('error=connect')
  }
  // Look at what the account shows, then tell the agent (R7.7): it offers something useful.
  await jobs.add('observe', l.userId, { provider: p.id, announce: true, ...(account ? { account: account.toLowerCase() } : {}) })
  back(`connected=${p.id}`)
})

route('POST', '/api/connectors/:provider/disconnect', async (_req, res, ctx) => {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  // One account when named (a person may have several Google accounts connected), else all of the provider.
  const account = String(JSON.parse(ctx.raw || '{}').account ?? '').trim().toLowerCase()
  // Google is told to stop pushing for it while the account still lets Impulse in (push.ts); never at the cost of
  // the disconnect itself.
  if (ctx.params.provider === 'google') await (await import('./push.ts')).stopWatchesFirst(ctx.user.id, account || undefined)
  await orm().delete(connectors).where(account ? and(theirs(ctx.user.id, ctx.params.provider!), eq(connectors.account, account)) : theirs(ctx.user.id, ctx.params.provider!))
  json(res, 200, { ok: true })
})

