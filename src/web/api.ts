// The workspace's account endpoints: settings, invites, deletion.
import { route, json, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { one, q } from '../db/pool.ts'
import { deleteAccount, deleteImportedData, updateAccount } from './account.ts'
import { appLink } from '../agent/outbox.ts'
import { newMailbox } from './tokens.ts'
import { config } from '../config.ts'
import type { User } from '../db/repo.ts'
import { catalog } from '../connect/catalog.ts'

function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

route('POST', '/api/me', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { name?: string; trainingOptIn?: boolean; connectionsOn?: boolean; timeZone?: string }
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
  let row = await one<{ code: string; used: number; capacity: number }>(`SELECT code, used, capacity FROM invites WHERE owner_id = $1 AND kind = 'user'`, [userId])
  if (!row) {
    const code = newMailbox() + newMailbox()
    await q(`INSERT INTO invites (code, kind, owner_id, capacity) VALUES ($1, 'user', $2, $3)`, [code, userId, INVITES_PER_USER])
    row = { code, used: 0, capacity: INVITES_PER_USER }
  }
  return { link: appLink(`/invite/${row.code}`), used: row.used, total: row.capacity }
}

route('GET', '/api/invites', async (_req, res, ctx) => {
  json(res, 200, await inviteFor(me(ctx).id))
})

/** What an invite link says before sign-in: whose it is and whether it has room (R1.8). */
route('GET', '/api/invites/:code', async (_req, res, ctx) => {
  const row = await one<{ used: number; capacity: number; name: string | null; kind: string }>(
    `SELECT i.used, i.capacity, i.kind, u.name FROM invites i LEFT JOIN users u ON u.id = i.owner_id WHERE i.code = $1`, [ctx.params.code])
  if (!row) return json(res, 404, { error: 'This invite link is not valid.' })
  const capacity = await one<{ n: string }>(`SELECT count(*) as n FROM users WHERE status = 'active'`)
  const max = Number(process.env.IMPULSE_CAPACITY ?? 100_000)
  const state = row.used >= row.capacity ? (row.kind === 'user' ? 'used_up' : 'referral_limit') : Number(capacity?.n ?? 0) >= max ? 'at_capacity' : 'open'
  json(res, 200, { state, from: row.name?.split(' ')[0] ?? null })
})

route('GET', '/api/connectors', async (_req, res, ctx) => {
  const u = me(ctx)
  const have = new Set((await q<{ provider: string }>(`SELECT provider FROM connectors WHERE user_id = $1`, [u.id])).map((r) => r.provider))
  json(res, 200, { connectors: catalog().map((c) => ({ ...c, connected: have.has(c.id) })) })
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

