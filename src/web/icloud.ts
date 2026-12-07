// Linking an iCloud email for iMessage (R2.13), as Instinct does it. Texts from the address reach the person's
// Impulse once it is linked, so it is linked only after two proofs: a code to their own number ("to confirm it's you
// before we link an email"), then a code sent to the address itself over iMessage. Before that code goes, Linq is
// asked whether the address can get iMessage at all, so a mistyped or non-Apple address is caught at once.
import { and, eq, like, ne } from 'drizzle-orm'
import { route, json, body } from '../server.ts'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { identities } from '../db/repo.ts'
import { AuthError, sendConfirm, verifyConfirm, type Sender } from './auth.ts'
import { createLink, findLink, useLink } from '../agent/links.ts'
import { channels } from '../gateway/channels.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { me } from './chat.ts'

/** How long the proof of their own number lasts, for the rest of the page. */
const GRANT_MS = 15 * 60_000

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

function emailOf(raw: unknown): string {
  const email = String(raw ?? '').trim().toLowerCase()
  if (!EMAIL.test(email)) throw new AuthError('Enter the email you use for iMessage.')
  return email
}

/** The proof that they confirmed their own number on this page, still good and theirs. */
async function granted(userId: string, grant: unknown) {
  const l = typeof grant === 'string' && grant ? await findLink(grant) : undefined
  if (!l || l.purpose !== 'link_icloud' || l.userId !== userId || l.usedAt || l.expiresAt <= new Date()) throw new AuthError('Confirm your number again to link an email.', 403)
}

/** Whether another account holds the address already. */
async function heldByAnother(userId: string, email: string) {
  const [r] = await orm().select({ userId: t.identities.userId }).from(t.identities).where(and(eq(t.identities.channel, 'imessage'), eq(t.identities.externalId, email), ne(t.identities.userId, userId)))
  return !!r
}

route('POST', '/api/me/icloud/start', async (_req, res, ctx) => {
  json(res, 200, await sendConfirm(me(ctx), 'icloud'))
})

route('POST', '/api/me/icloud/confirm', async (_req, res, ctx) => {
  const u = me(ctx)
  await verifyConfirm(u, 'icloud', String(body<{ code?: unknown }>(ctx).code ?? ''))
  const { token } = await createLink(u.id, 'link_icloud', {}, { ttlMs: GRANT_MS })
  json(res, 200, { grant: token })
})

route('POST', '/api/me/icloud/send', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ grant?: unknown; email?: unknown }>(ctx)
  await granted(u.id, b.grant)
  const email = emailOf(b.email)
  if (await heldByAnother(u.id, email)) throw new AuthError('That address is already linked to another Impulse account.', 409)
  const imessage = channels().get('imessage')
  if (!imessage?.canReach || !imessage.open) throw new AuthError("iMessage isn't available right now. Try again in a little while.", 503)
  // Asking Linq is a call to a provider, so it is counted per person, as codes are.
  if (!(await allow(`icloud-check:${u.id}`, ceilings.confirmCodesPerPersonPerDay() * 2, windows.DAY))) throw new AuthError('You have checked many addresses today. Try again tomorrow.', 429)
  if (!(await imessage.canReach(email))) throw new AuthError("Couldn't reach that address over iMessage. Check it's the email you text from.", 422)
  const send: Sender = async (to, code) => {
    await imessage.open!(to, `${code} is your Impulse code to link this email. Don't share it with anyone.`)
    return 'imessage'
  }
  json(res, 200, await sendConfirm(u, `icloud_email:${email}`, send, email))
})

route('POST', '/api/me/icloud/verify', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ grant?: unknown; email?: unknown; code?: unknown }>(ctx)
  await granted(u.id, b.grant)
  const email = emailOf(b.email)
  await verifyConfirm(u, `icloud_email:${email}`, String(b.code ?? ''))
  // The new address replaces the email linked before; their own number on iMessage stays.
  await orm().delete(t.identities).where(and(eq(t.identities.userId, u.id), eq(t.identities.channel, 'imessage'), like(t.identities.externalId, '%@%'), ne(t.identities.externalId, email)))
  if (!(await identities.claim(u.id, 'imessage', email))) throw new AuthError('That address is already linked to another Impulse account.', 409)
  await useLink(String(b.grant))
  json(res, 200, { ok: true, email })
})
