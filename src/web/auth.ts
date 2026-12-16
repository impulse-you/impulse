// Sign-in with a phone number and a 6-digit code (R1.2). The code goes by
// SMS to US/Canada numbers and by WhatsApp elsewhere (from the separate
// "Impulse Sign-in" number), falling back to SMS; no channel picker. Asking
// again while a code is still good sends it by SMS, and a WhatsApp code Meta
// reports as never delivered is sent once by SMS (codeUndelivered). Only
// hashes of codes and session tokens are stored.
import { isIP } from 'node:net'
import { allow, ceilings, clientAddress, codeEntered, fromEdge, uncount, windows } from '../safety/limits.ts'
import { admit, countAdmission, letsInNow, newAccountsOpen } from './admit.ts'
import { SIGNUP_CLOSED } from '../../shared/signin.ts'
import { and, eq, gt, lt, sql, or } from 'drizzle-orm'
import { orm, q } from '../db/pool.ts'
import { changed } from '../db/changes.ts'
import { confirmCodes, invites, sessions, signInCodes, users as usersTable } from '../db/schema.ts'
import { events, identities, users, type User } from '../db/repo.ts'
import { channels } from '../gateway/channels.ts'
import { config } from '../config.ts'
import { hashToken, newCode, newMailbox, newToken } from './tokens.ts'
import { fetchWith } from '../http.ts'

export const CODE_TTL_MS = 10 * 60_000
export const RESEND_AFTER_MS = 30_000
/**
 * How long a sign-in lasts: 400 days, the longest a browser keeps a cookie (Chrome's ceiling), and renewed by
 * use (see sessionUser), so someone who opens Impulse at least once in that time is never signed out. The
 * owner asked for sign-ins that do not lapse (2026-12-01); before, it was a fixed 30 days from signing in.
 */
export const SESSION_TTL_MS = 400 * 24 * 3600_000
export const SESSION_TTL_S = SESSION_TTL_MS / 1000
/** A sign-in in use is renewed at most this often, so a busy person does not write to the database on every request. */
export const RENEW_EVERY_MS = 24 * 3600_000
const MAX_ATTEMPTS = 5

export class AuthError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export function normalisePhone(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '')
  if (!/^\+\d{8,15}$/.test(digits)) throw new AuthError('Enter your number with its country code.')
  return digits
}

export async function verifyTurnstile(token: string | undefined, ip?: string): Promise<boolean> {
  if (!config.turnstile.secret) return true
  if (!token) return false
  const r = await fetchWith('turnstile', 'https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    // The visitor's address is optional to the check, and must be a real address: limits are counted per
    // network (an IPv6 connection is written "…::/64"), which is not one, so that is left out.
    body: new URLSearchParams({ secret: config.turnstile.secret, response: token, ...(ip && isIP(ip) ? { remoteip: ip } : {}) }),
  })
  return ((await r.json()) as { success?: boolean }).success === true
}

/**
 * `prefer: 'sms'` tries a text first: someone asking again did not get the first code, which outside North America
 * went by WhatsApp. `only` tries nothing else.
 */
export type SendHow = { prefer?: 'sms'; only?: boolean }
export type Sender = (phone: string, code: string, how?: SendHow) => Promise<'sms' | 'whatsapp' | 'imessage' | 'dev'>

export const liveSender: Sender = async (phone, code, how = {}) => {
  const ch = channels()
  const text = `Your Impulse code is ${code}. It expires in 10 minutes. Don't share it with anyone.`
  const tryWhatsApp = async () => {
    if (!ch.whatsappSignin || !config.whatsapp.signinTemplate) return false
    await ch.whatsappSignin.sendCode(phone, code, config.whatsapp.signinTemplate)
    return true
  }
  const trySms = async () => {
    if (!ch.sms) return false
    await ch.sms.sms(phone, text)
    return true
  }
  // In development the code is also written to the server log, in case the SMS never arrives.
  if (config.devCodes) console.log(`[auth] DEV sign-in code for ${phone}: ${code}`)
  const smsFirst = how.prefer === 'sms' || phone.startsWith('+1')
  const order = (smsFirst ? [trySms, tryWhatsApp] : [tryWhatsApp, trySms]).slice(0, how.only ? 1 : 2)
  for (const f of order) {
    try {
      if (await f()) return f === trySms ? 'sms' : 'whatsapp'
    } catch (err) {
      console.warn('[auth] code delivery failed:', String(err).slice(0, 200))
    }
  }
  if (config.devCodes) return 'dev'
  throw new AuthError("We couldn't send a code to that number. Check it and try again.", 502)
}

export async function sendCode(phone: string, send: Sender = liveSender): Promise<{ via: string }> {
  // A number with no account is told before any code is sent, so a closed sign-up costs no texts.
  if (!newAccountsOpen() && !(await users.byPhone(phone))) throw new AuthError(SIGNUP_CLOSED, 403)
  const [prev] = await orm().select({ sentAt: signInCodes.sentAt, expiresAt: signInCodes.expiresAt }).from(signInCodes).where(eq(signInCodes.phone, phone))
  if (prev && Date.now() - prev.sentAt.getTime() < RESEND_AFTER_MS) throw new AuthError('Please wait a few seconds before asking for another code.', 429)
  const code = newCode()
  // A code still good means the person is asking again: the first did not reach them, so this one tries a text.
  const via = await send(phone, code, prev && prev.expiresAt > new Date() ? { prefer: 'sms' } : {})
  const row = { codeHash: hashToken(`${phone}:${code}`), attempts: 0, sentAt: new Date(), expiresAt: new Date(Date.now() + CODE_TTL_MS), via }
  await orm().insert(signInCodes).values({ phone, ...row }).onConflictDoUpdate({ target: signInCodes.phone, set: row })
  return { via }
}

/**
 * Meta reported that the WhatsApp message carrying a number's code never arrived. A new code goes by SMS, once:
 * only a code still waiting that went by WhatsApp is replaced, so a report that comes twice, or one for a code the
 * person has since asked for again, sends nothing. The report does not say which code it was, so a confirm code
 * waiting for the same number (sendConfirm) is sent again the same way. True when a text went.
 */
export async function codeUndelivered(phone: string, send: Sender = liveSender): Promise<boolean> {
  const code = newCode()
  const now = new Date()
  const [taken] = await orm().update(signInCodes)
    .set({ codeHash: hashToken(`${phone}:${code}`), attempts: 0, sentAt: now, expiresAt: new Date(now.getTime() + CODE_TTL_MS), via: 'sms' })
    .where(and(eq(signInCodes.phone, phone), eq(signInCodes.via, 'whatsapp'), gt(signInCodes.expiresAt, now))).returning({ phone: signInCodes.phone })
  if (taken) await send(phone, code, { prefer: 'sms', only: true })
  return (await confirmUndelivered(phone, send, now)) || !!taken
}

async function confirmUndelivered(phone: string, send: Sender, now: Date): Promise<boolean> {
  const user = await users.byPhone(phone)
  if (!user || user.status === 'deleted') return false
  const waiting = await orm().select({ purpose: confirmCodes.purpose }).from(confirmCodes).where(and(eq(confirmCodes.userId, user.id), eq(confirmCodes.via, 'whatsapp'), gt(confirmCodes.expiresAt, now)))
  let sent = false
  for (const { purpose } of waiting) {
    const code = newCode()
    const [taken] = await orm().update(confirmCodes)
      .set({ codeHash: confirmHash(user.id, purpose, code), attempts: 0, sentAt: now, expiresAt: new Date(now.getTime() + CODE_TTL_MS), via: 'sms' })
      .where(and(eq(confirmCodes.userId, user.id), eq(confirmCodes.purpose, purpose), eq(confirmCodes.via, 'whatsapp'), gt(confirmCodes.expiresAt, now))).returning({ purpose: confirmCodes.purpose })
    if (!taken) continue
    await send(phone, code, { prefer: 'sms', only: true })
    sent = true
  }
  return sent
}

// ---- Confirm codes ----------------------------------------------------------
// A code sent to someone already signed in, to confirm a step that hands over everything Impulse keeps
// (downloading their export). Sent as a sign-in code is (liveSender, the same rules), but kept in its own table
// and hashed with its purpose and person, so it can never sign anyone in, and a sign-in code can never confirm.

/**
 * What a confirm code is for: downloading the export, confirming it is them before an iCloud email is linked, and
 * the code sent to that email over iMessage (one purpose per address, so a code proves the address it went to).
 */
export type ConfirmPurpose = 'export' | 'icloud' | `icloud_email:${string}`

const confirmHash = (userId: string, purpose: string, code: string) => hashToken(`confirm:${purpose}:${userId}:${code}`)

function living(user: User) {
  if (user.status === 'deleted') throw new AuthError('This account was deleted.', 403)
}

/** Sends a confirm code, to the person's own number unless `to` names another address. Says which way it went. */
export async function sendConfirm(user: User, purpose: ConfirmPurpose, send: Sender = liveSender, to: string = user.phone): Promise<{ via: string }> {
  living(user)
  const [prev] = await orm().select({ sentAt: confirmCodes.sentAt, expiresAt: confirmCodes.expiresAt }).from(confirmCodes).where(and(eq(confirmCodes.userId, user.id), eq(confirmCodes.purpose, purpose)))
  if (prev && Date.now() - prev.sentAt.getTime() < RESEND_AFTER_MS) throw new AuthError('Please wait a few seconds before asking for another code.', 429)
  const max = ceilings.confirmCodesPerPersonPerDay()
  const key = `confirm:${user.id}`
  if (!(await allow(key, max, windows.DAY))) throw new AuthError(`You can get ${max} codes a day. Try again tomorrow.`, 429)
  const code = newCode()
  // A code still good means the first did not reach them, so this one tries a text, as for sign-in.
  const via = await send(to, code, prev && prev.expiresAt > new Date() ? { prefer: 'sms' } : {}).catch(async (err) => {
    // Nothing went: what was counted for it is given back.
    await uncount(key).catch(() => {})
    throw err
  })
  const row = { codeHash: confirmHash(user.id, purpose, code), attempts: 0, sentAt: new Date(), expiresAt: new Date(Date.now() + CODE_TTL_MS), via }
  await orm().insert(confirmCodes).values({ userId: user.id, purpose, ...row }).onConflictDoUpdate({ target: [confirmCodes.userId, confirmCodes.purpose], set: row })
  return { via }
}

/**
 * Checks a confirm code and uses it up: true once, for the right code while it is good. A try is counted before
 * its code is compared, in one statement, so guesses sent all at once are each counted and the sixth is never
 * compared (counting after comparing let every guess of a burst through). Taking the right one is one statement
 * too, so the same right code sent twice at once is taken once.
 */
export async function verifyConfirm(user: User, purpose: ConfirmPurpose, code: string): Promise<true> {
  living(user)
  const mine = and(eq(confirmCodes.userId, user.id), eq(confirmCodes.purpose, purpose))
  const [tried] = await orm().update(confirmCodes).set({ attempts: sql`${confirmCodes.attempts} + 1` })
    .where(and(mine, gt(confirmCodes.expiresAt, new Date()), lt(confirmCodes.attempts, MAX_ATTEMPTS)))
    .returning({ codeHash: confirmCodes.codeHash })
  if (!tried) {
    const [row] = await orm().select({ expiresAt: confirmCodes.expiresAt }).from(confirmCodes).where(mine)
    if (!row || row.expiresAt < new Date()) throw new AuthError('That code has expired. Ask for a new one.')
    throw new AuthError('Too many tries. Ask for a new code.', 429)
  }
  const hash = confirmHash(user.id, purpose, code.trim())
  if (tried.codeHash !== hash) throw new AuthError("That code isn't right.")
  const [taken] = await orm().delete(confirmCodes).where(and(mine, eq(confirmCodes.codeHash, hash))).returning({ purpose: confirmCodes.purpose })
  if (!taken) throw new AuthError('That code has expired. Ask for a new one.')
  return true
}

async function uniqueMailbox(): Promise<string> {
  for (;;) {
    const addr = `${newMailbox()}@${config.resend.mailDomain}`
    if (!(await users.byAgentEmail(addr))) return addr
  }
}

/**
 * Where a sign-in came from, for the sign-ins and devices of the person's data export: the network (as limits
 * count it), the browser's user agent, and the place Cloudflare puts the visitor in. The place is read only when
 * the request came through our edge (fromEdge): straight to the host, those headers could say anything.
 */
export interface SignInFrom {
  network?: string
  agent?: string
  country?: string
  city?: string
  region?: string
}

/** The longest user agent kept. Real ones are a few hundred characters; anything longer is not worth keeping. */
const AGENT_MAX = 300

export function signInFrom(headers: Record<string, string | string[] | undefined>, socketAddress?: string): SignInFrom {
  const one = (k: string) => {
    const v = headers[k]
    const s = (Array.isArray(v) ? v[0] : v)?.trim()
    return s ? s.slice(0, 100) : undefined
  }
  const network = clientAddress(headers, socketAddress)
  const agent = (Array.isArray(headers['user-agent']) ? headers['user-agent'][0] : headers['user-agent'])?.slice(0, AGENT_MAX)
  const edge = fromEdge(headers)
  const place = { country: edge ? one('cf-ipcountry') : undefined, city: edge ? one('cf-ipcity') : undefined, region: edge ? one('cf-region') : undefined }
  return Object.fromEntries(Object.entries({ network: network || undefined, agent: agent || undefined, ...place }).filter(([, v]) => v !== undefined)) as SignInFrom
}

/** "City, region, country", from what the edge said; null when it said nothing. */
export const placeOf = (f: SignInFrom): string | null => [f.city, f.region, f.country].filter(Boolean).join(', ') || null

/**
 * Starts a session for someone who has just proved who they are, by a code or a passkey, keeping how and from
 * where. A session is deleted at sign-out, so the sign-in is also kept as an event (consumed at once: it wakes
 * nothing). Returns the session's token for the cookie.
 */
export async function startSession(user: User, method: 'code' | 'passkey', from: SignInFrom = {}): Promise<string> {
  const token = newToken(32)
  const seen = { method, network: from.network ?? null, agent: from.agent?.slice(0, AGENT_MAX) ?? null, country: from.country ?? null, city: from.city ?? null }
  await orm().insert(sessions).values({ id: hashToken(token), userId: user.id, expiresAt: new Date(Date.now() + SESSION_TTL_MS), ...seen })
  await events.note(user.id, 'sign_in', seen)
  return token
}

/** How long a page opened from the Android app stays signed in. */
export const APP_PAGE_TTL_S = 3600

/**
 * A session for a page the Android app opened (web/applink.ts): an hour, never renewed, and deleted with the app's
 * own session (`parent`, by its stored id), so signing out of the app signs its pages out too. Not noted as a
 * sign-in: the person signed in once, in the app, and that is the sign-in their history shows. Nothing when the
 * app's session is gone (it was signed out between asking and opening).
 */
export async function startPageSession(user: User, parent: string, from: SignInFrom = {}): Promise<string | undefined> {
  const token = newToken(32)
  const seen = { method: 'app', network: from.network ?? null, agent: from.agent?.slice(0, AGENT_MAX) ?? null, country: from.country ?? null, city: from.city ?? null }
  // One statement: the row is made only while its parent exists, so a signed-out app leaves nothing behind.
  const made = await q<{ id: string }>(
    `INSERT INTO sessions (id, user_id, expires_at, method, network, agent, country, city, parent_id)
     SELECT $1, $2, $3, $4, $5, $6, $7, $8, p.id FROM sessions p
     WHERE p.id = $9 AND p.user_id = $2 AND p.parent_id IS NULL AND p.expires_at > now() RETURNING id`,
    [hashToken(token), user.id, new Date(Date.now() + APP_PAGE_TTL_S * 1000), seen.method, seen.network, seen.agent, seen.country, seen.city, parent],
  )
  return made.length ? token : undefined
}

/** Checks the code; signs in (creating the account on first sign-in). */
export async function verifyCode(phone: string, code: string, o: { country?: string; timeZone?: string; invite?: string; from?: SignInFrom } = {}): Promise<{ token: string; user: User; isNew: boolean }> {
  // A try is counted before its code is compared, in one statement: guesses sent all at once are each counted,
  // and the sixth is never compared. Read first and counted after, every guess of a burst saw no tries yet, and
  // a six-digit code could be guessed by sending enough of them together.
  const [tried] = await orm().update(signInCodes).set({ attempts: sql`${signInCodes.attempts} + 1` })
    .where(and(eq(signInCodes.phone, phone), gt(signInCodes.expiresAt, new Date()), lt(signInCodes.attempts, MAX_ATTEMPTS)))
    .returning({ codeHash: signInCodes.codeHash })
  if (!tried) {
    const [row] = await orm().select({ expiresAt: signInCodes.expiresAt }).from(signInCodes).where(eq(signInCodes.phone, phone))
    if (!row || row.expiresAt < new Date()) throw new AuthError('That code has expired. Ask for a new one.')
    throw new AuthError('Too many tries. Ask for a new code.', 429)
  }
  const hash = hashToken(`${phone}:${code.trim()}`)
  if (tried.codeHash !== hash) throw new AuthError("That code isn't right.")
  // Taking it is one statement too: the same right code sent twice at once signs in once.
  const [taken] = await orm().delete(signInCodes).where(and(eq(signInCodes.phone, phone), eq(signInCodes.codeHash, hash))).returning({ phone: signInCodes.phone })
  if (!taken) throw new AuthError('That code has expired. Ask for a new one.')
  let user = await users.byPhone(phone)
  let isNew = false
  if (!user) {
    // A code sent before sign-up closed makes no account either.
    if (!newAccountsOpen()) throw new AuthError(SIGNUP_CLOSED, 403)
    const invited = o.invite ? await useInvite(o.invite) : undefined
    // Anyone may sign up and use Impulse. An invite is optional; it only matters when Impulse is at capacity or the waitlist is switched on.
    const open = await letsInNow()
    user = await users.create(phone, {
      ...(o.country ? { country: o.country } : {}),
      ...(o.timeZone ? { timeZone: o.timeZone } : {}),
      status: invited || open ? 'active' : 'waitlist',
      ...(invited?.ownerId ? { invitedBy: invited.ownerId } : {}),
      agentEmail: await uniqueMailbox(),
    })
    isNew = true
    // Where the account was made, for the export. Only ever set here, so a later sign-in never moves it.
    const place = placeOf(o.from ?? {})
    if (place) await users.update(user.id, { signupPlace: place })
    if (user.status === 'active') await countAdmission()
    // Connection requests sent to this number before they joined reach them now (R10.3).
    const { claimPendingRequests } = await import('../people/people.ts')
    await claimPendingRequests(user)
  } else if (user.status === 'waitlist' && ((await letsInNow()) || (o.invite && (await useInvite(o.invite))))) {
    // Someone who was waiting gets in when they sign in again: sign-up has opened, or they came back with an invite.
    await admit(user.id)
    user = (await users.byId(user.id))!
  }
  if (user.status === 'deleted') throw new AuthError('This account was deleted.', 403)
  await codeEntered(phone)
  const token = await startSession(user, 'code', o.from)
  return { token, user, isNew }
}

/** Takes one place on an invite link; undefined when unknown, or a campaign link that is used up. A person's own link has no cap. */
export async function useInvite(code: string): Promise<{ ownerId: string | null } | undefined> {
  const [r] = await orm()
    .update(invites)
    .set({ used: sql`${invites.used} + 1` })
    .where(and(eq(invites.code, code), or(eq(invites.kind, 'user'), lt(invites.used, invites.capacity))))
    .returning({ ownerId: invites.ownerId })
  return r
}

export async function sessionUser(token: string | undefined): Promise<User | undefined> {
  return (await session(token))?.user
}

/**
 * Who is signed in with this token, and whether the sign-in was just renewed (then the browser's cookie is
 * renewed too, by the caller). Renewal pushes the end back to SESSION_TTL_MS from now, at most once a day.
 */
export async function session(token: string | undefined, now = new Date()): Promise<{ user: User; renewed: boolean; page: boolean } | undefined> {
  if (!token) return undefined
  const id = hashToken(token)
  // One query, not two: this runs before every signed-in request.
  const [s] = await orm().select({ user: usersTable, expiresAt: sessions.expiresAt, parentId: sessions.parentId }).from(sessions).innerJoin(usersTable, eq(usersTable.id, sessions.userId)).where(and(eq(sessions.id, id), gt(sessions.expiresAt, now)))
  if (!s) return undefined
  // A page the app opened keeps its hour: it is never pushed back.
  const renewed = !s.parentId && s.expiresAt.getTime() < now.getTime() + SESSION_TTL_MS - RENEW_EVERY_MS
  if (renewed) await orm().update(sessions).set({ expiresAt: new Date(now.getTime() + SESSION_TTL_MS) }).where(eq(sessions.id, id))
  return { user: s.user as User, renewed, page: !!s.parentId }
}

export async function signOut(token: string) {
  await orm().delete(sessions).where(eq(sessions.id, hashToken(token)))
  // Its live streams end on whichever copy holds them (web/live.ts).
  changed.ended({ session: hashToken(token) })
}

/** The profile form after the first code (R1.4): 18+ only. */
export async function saveProfile(user: User, f: { name: string; email: string; birthDate: string; gender: string }) {
  const name = f.name.trim()
  if (!name) throw new AuthError('Please enter your name.')
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) throw new AuthError('Please enter a valid email.')
  const born = new Date(f.birthDate)
  if (Number.isNaN(born.getTime())) throw new AuthError('Please enter your birth date.')
  const adult = new Date(born)
  adult.setFullYear(adult.getFullYear() + 18)
  if (adult > new Date()) throw new AuthError('Impulse is for people 18 and over.', 403)
  // The email is how mail they forward is known to be theirs. Typing it proves nothing, so one that is already
  // another account's stays with that account; the rest of the form is still saved.
  const email = f.email.trim().toLowerCase()
  const ours = await identities.claim(user.id, 'email', email)
  await users.update(user.id, { name, ...(ours ? { email } : {}), birthDate: born.toISOString().slice(0, 10), gender: f.gender || null })
  if (!ours) throw new AuthError('That email is already linked to another Impulse account.', 409)
}
