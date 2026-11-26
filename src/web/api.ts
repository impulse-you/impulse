// The workspace's account endpoints: settings, invites, deletion.
import { route, json, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { and, count, eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { invites, users } from '../db/schema.ts'
import { connectedProviders } from '../connect/oauth.ts'
import { deleteAccount, deleteImportedData, updateAccount } from './account.ts'
import { appLink } from '../agent/outbox.ts'
import { newMailbox } from './tokens.ts'
import { config } from '../config.ts'
import type { User } from '../db/repo.ts'
import { catalog } from '../connect/catalog.ts'
import { usage } from '../agent/usage.ts'
import { identities } from '../db/repo.ts'
import { numbers } from '../gateway/numbers.ts'
import { createLink } from '../agent/links.ts'

function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

route('POST', '/api/me', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { name?: string; trainingOptIn?: boolean; connectionsOn?: boolean; timeZone?: string; autopayLimit?: number }
  try {
    await updateAccount(u.id, b)
  } catch (e) {
    throw new AuthError(String((e as Error).message))
  }
  json(res, 200, { ok: true })
})

export const INVITES_PER_USER = 10

/** The person's invite link (made on first ask): friends who open it skip the waitlist (R1.7). */
export async function inviteFor(userId: string): Promise<{ link: string; used: number; total: number }> {
  let [row] = await orm().select({ code: invites.code, used: invites.used, capacity: invites.capacity }).from(invites).where(and(eq(invites.ownerId, userId), eq(invites.kind, 'user')))
  if (!row) {
    const code = newMailbox() + newMailbox()
    await orm().insert(invites).values({ code, kind: 'user', ownerId: userId, capacity: INVITES_PER_USER })
    row = { code, used: 0, capacity: INVITES_PER_USER }
  }
  return { link: appLink(`/invite/${row.code}`), used: row.used, total: row.capacity }
}

route('GET', '/api/invites', async (_req, res, ctx) => {
  json(res, 200, await inviteFor(me(ctx).id))
})

/** What an invite link says before sign-in: whose it is and whether it has room (R1.8). */
route('GET', '/api/invites/:code', async (_req, res, ctx) => {
  const [row] = await orm()
    .select({ used: invites.used, capacity: invites.capacity, kind: invites.kind, name: users.name })
    .from(invites)
    .leftJoin(users, eq(users.id, invites.ownerId))
    .where(eq(invites.code, ctx.params.code!))
  if (!row) return json(res, 404, { error: 'This invite link is not valid.' })
  const [capacity] = await orm().select({ n: count() }).from(users).where(eq(users.status, 'active'))
  const max = Number(process.env.IMPULSE_CAPACITY ?? 100_000)
  const state = row.used >= row.capacity ? (row.kind === 'user' ? 'used_up' : 'referral_limit') : Number(capacity?.n ?? 0) >= max ? 'at_capacity' : 'open'
  json(res, 200, { state, from: row.name?.split(' ')[0] ?? null })
})

route('GET', '/api/connectors', async (_req, res, ctx) => {
  const u = me(ctx)
  const have = await connectedProviders(u.id)
  json(res, 200, { connectors: catalog().map((c) => ({ ...c, connected: have.has(c.id) })) })
})

/** Links an iCloud email so iMessages sent from it reach the agent (R2.13). */
route('POST', '/api/me/icloud', async (_req, res, ctx) => {
  const u = me(ctx)
  const email = String(JSON.parse(ctx.raw || '{}').email ?? '').trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AuthError('Enter the email you use for iMessage.')
  await identities.upsert(u.id, 'imessage', email)
  json(res, 200, { ok: true })
})

/** "Connect WhatsApp" from another number: a chat link with a one-time code (R1.11). */
route('POST', '/api/me/connect-channel', async (_req, res, ctx) => {
  const u = me(ctx)
  const channel = String(JSON.parse(ctx.raw || '{}').channel ?? '')
  if (channel !== 'whatsapp') throw new AuthError('Only WhatsApp can be connected this way.')
  const n = await numbers()
  if (!n.whatsapp) throw new AuthError('WhatsApp is not available yet.', 503)
  const token = (await createLink(u.id, 'connect_channel', { channel }, { ttlMs: 30 * 60_000 })).token
  json(res, 200, { link: `https://wa.me/${n.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`Connect ${token}`)}` })
})

route('GET', '/api/usage', async (_req, res, ctx) => {
  json(res, 200, await usage(me(ctx)))
})

route('POST', '/api/me/delete-imported', async (_req, res, ctx) => {
  await deleteImportedData(me(ctx).id)
  json(res, 200, { ok: true })
})

route('POST', '/api/me/delete', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { confirm?: string }
  if (b.confirm !== 'DELETE') throw new AuthError('Type DELETE to confirm.')
  await deleteAccount(u.id)
  json(res, 200, { ok: true }, { 'set-cookie': 'imp_s=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' })
})

