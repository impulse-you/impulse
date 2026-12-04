// Passkeys (R1.12, R14.3): "Sign in with a passkey" on the sign-in page,
// and Secure sign-in in Settings, which can be set up once this device has
// been signed in for 3 days (as Instinct does).
import { randomBytes } from 'node:crypto'
import { and, eq, lt } from 'drizzle-orm'
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server'
import { route, json, type Ctx } from '../server.ts'
import { config } from '../config.ts'
import { orm } from '../db/pool.ts'
import { passkeyChallenges, passkeys, sessions } from '../db/schema.ts'
import { users } from '../db/repo.ts'
import { AuthError, SESSION_TTL_MS, SESSION_TTL_S } from './auth.ts'
import { hashToken, newToken } from './tokens.ts'

export const PASSKEY_AFTER_MS = Number(process.env.IMPULSE_PASSKEY_AFTER_MS ?? 3 * 86400_000)
const rpID = () => new URL(config.publicUrl).hostname
const origin = () => config.publicUrl.replace(/\/$/, '')

/**
 * A challenge waits in the database for a few minutes, until its answer comes back, which may reach a
 * different copy of the app than the one that issued it. Taking it removes it, so it can be answered once.
 */
export async function keepChallenge(key: string, challenge: string, userId?: string) {
  const row = { challenge, userId: userId ?? null, expiresAt: new Date(Date.now() + 5 * 60_000) }
  await orm().insert(passkeyChallenges).values({ key, ...row }).onConflictDoUpdate({ target: passkeyChallenges.key, set: row })
  // Unanswered ones are cleared as new ones are made.
  await orm().delete(passkeyChallenges).where(lt(passkeyChallenges.expiresAt, new Date(Date.now() - 60_000)))
}
export async function takeChallenge(key: string): Promise<{ challenge: string; userId?: string } | undefined> {
  const [c] = await orm().delete(passkeyChallenges).where(eq(passkeyChallenges.key, key)).returning()
  return c && c.expiresAt > new Date() ? { challenge: c.challenge, ...(c.userId ? { userId: c.userId } : {}) } : undefined
}

async function sessionAgeMs(token: string | undefined): Promise<number> {
  if (!token) return 0
  const [s] = await orm().select({ createdAt: sessions.createdAt }).from(sessions).where(eq(sessions.id, hashToken(token)))
  return s ? Date.now() - s.createdAt.getTime() : 0
}

function signedIn(ctx: Ctx) {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

/** A person's passkeys, and whether this device has been signed in long enough to add one. */
export async function passkeyState(userId: string, token: string | undefined) {
  const [list, age] = await Promise.all([
    orm().select({ id: passkeys.id, createdAt: passkeys.createdAt }).from(passkeys).where(eq(passkeys.userId, userId)),
    sessionAgeMs(token),
  ])
  return { passkeys: list, canAdd: age >= PASSKEY_AFTER_MS, availableAt: new Date(Date.now() + Math.max(0, PASSKEY_AFTER_MS - age)) }
}

route('GET', '/api/passkeys', async (_req, res, ctx) => {
  json(res, 200, await passkeyState(signedIn(ctx).id, ctx.token))
})

route('POST', '/api/passkeys/options', async (_req, res, ctx) => {
  const u = signedIn(ctx)
  if ((await sessionAgeMs(ctx.token)) < PASSKEY_AFTER_MS) throw new AuthError('Secure sign-in can be set up once this device has been signed in for 3 days.', 403)
  const existing = await orm().select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.userId, u.id))
  const options = await generateRegistrationOptions({
    rpName: 'Impulse',
    rpID: rpID(),
    userName: u.phone,
    userDisplayName: u.name ?? u.phone,
    userID: new TextEncoder().encode(u.id),
    attestationType: 'none',
    excludeCredentials: existing.map((p) => ({ id: p.id })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
  })
  await keepChallenge(`reg:${u.id}`, options.challenge, u.id)
  json(res, 200, options)
})

route('POST', '/api/passkeys/verify', async (_req, res, ctx) => {
  const u = signedIn(ctx)
  const c = await takeChallenge(`reg:${u.id}`)
  if (!c) throw new AuthError('That took too long. Try again.')
  const v = await verifyRegistrationResponse({ response: JSON.parse(ctx.raw), expectedChallenge: c.challenge, expectedOrigin: origin(), expectedRPID: rpID() }).catch((e) => {
    throw new AuthError(`Passkey not saved. ${(e as Error).message}`)
  })
  if (!v.verified || !v.registrationInfo) throw new AuthError('Passkey not saved.')
  const cred = v.registrationInfo.credential
  await orm().insert(passkeys).values({ id: cred.id, userId: u.id, publicKey: Buffer.from(cred.publicKey), counter: cred.counter })
  json(res, 200, { ok: true })
})

route('POST', '/api/passkeys/:id/delete', async (_req, res, ctx) => {
  const u = signedIn(ctx)
  await orm().delete(passkeys).where(and(eq(passkeys.id, ctx.params.id!), eq(passkeys.userId, u.id)))
  json(res, 200, { ok: true })
})

// ---- Signing in with a passkey ----------------------------------------------

route('POST', '/api/auth/passkey/options', async (_req, res) => {
  const options = await generateAuthenticationOptions({ rpID: rpID(), userVerification: 'preferred' })
  const key = randomBytes(12).toString('base64url')
  await keepChallenge(`auth:${key}`, options.challenge)
  json(res, 200, { key, options })
})

route('POST', '/api/auth/passkey/verify', async (_req, res, ctx) => {
  const b = JSON.parse(ctx.raw || '{}') as { key: string; response: { id: string } & Record<string, unknown> }
  const c = await takeChallenge(`auth:${b.key}`)
  if (!c) throw new AuthError('That took too long. Try again.')
  const [pk] = await orm().select().from(passkeys).where(eq(passkeys.id, String(b.response?.id ?? '')))
  if (!pk) throw new AuthError('This passkey is not set up for Impulse. Sign in with a code instead.', 401)
  const v = await verifyAuthenticationResponse({
    response: b.response as never,
    expectedChallenge: c.challenge,
    expectedOrigin: origin(),
    expectedRPID: rpID(),
    credential: { id: pk.id, publicKey: new Uint8Array(pk.publicKey), counter: pk.counter },
  }).catch(() => ({ verified: false, authenticationInfo: undefined }))
  if (!v.verified) throw new AuthError('That passkey did not work. Sign in with a code instead.', 401)
  await orm().update(passkeys).set({ counter: v.authenticationInfo!.newCounter }).where(eq(passkeys.id, pk.id))
  const user = await users.byId(pk.userId)
  if (!user || user.status === 'deleted') throw new AuthError('This account was deleted.', 403)
  const token = newToken(32)
  await orm().insert(sessions).values({ id: hashToken(token), userId: user.id, expiresAt: new Date(Date.now() + SESSION_TTL_MS) })
  json(res, 200, { ok: true, needsProfile: !user.name || !user.email }, { 'set-cookie': `imp_s=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_S}` })
})
