// Request-scoped secure links: save a login, add a card, confirm a purchase
// with CVV and OTP, connect Telegram. Only a hash of the token is stored;
// links expire (30 minutes for purchases, 24 hours otherwise) and work once.
import { one, q } from '../db/pool.ts'
import { hashToken, newToken } from '../web/tokens.ts'
import { appLink } from './outbox.ts'

export type LinkPurpose = 'login' | 'card' | 'personal' | 'purchase_confirm' | 'connect_telegram' | 'connect'

export async function createLink(userId: string, purpose: LinkPurpose, meta: Record<string, unknown> = {}, o: { channel?: string | null; taskId?: string | null; ttlMs?: number } = {}): Promise<{ token: string; url: string }> {
  const token = newToken()
  const ttl = o.ttlMs ?? (purpose === 'purchase_confirm' ? 30 * 60_000 : 24 * 3600_000)
  await q(`INSERT INTO secure_links (id, user_id, purpose, meta, channel, task_id, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
    hashToken(token), userId, purpose, JSON.stringify(meta), o.channel ?? null, o.taskId ?? null, new Date(Date.now() + ttl),
  ])
  return { token, url: appLink(`/s/${token}`) }
}

export interface LinkRow {
  id: string
  userId: string
  purpose: LinkPurpose
  meta: Record<string, unknown>
  channel: string | null
  taskId: string | null
  usedAt: Date | null
  expiresAt: Date
}

export function findLink(token: string) {
  return one<LinkRow>(
    `SELECT id, user_id as "userId", purpose, meta, channel, task_id as "taskId", used_at as "usedAt", expires_at as "expiresAt" FROM secure_links WHERE id = $1`,
    [hashToken(token)],
  )
}

/** Marks a link used; false if it was already used or expired. */
export async function useLink(token: string): Promise<boolean> {
  const r = await q(`UPDATE secure_links SET used_at = now() WHERE id = $1 AND used_at IS NULL AND expires_at > now() RETURNING id`, [hashToken(token)])
  return r.length === 1
}
