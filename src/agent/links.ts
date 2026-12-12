// Request-scoped secure links: save a login, add a card, confirm a purchase
// with CVV and OTP, connect Telegram. Only a hash of the token is stored;
// links expire (30 minutes for purchases, 24 hours otherwise) and work once.
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { secureLinks } from '../db/schema.ts'
import { hashToken, newToken } from '../web/tokens.ts'
import { appLink } from './outbox.ts'

/**
 * `export` is the one-use download of a data export (export/routes.ts), made only after the code check. It opens
 * only at /api/exports/download, never as a secure-link page. `open` is a link the Android app made to open a page
 * in the phone's browser signed in (web/applink.ts): it opens only at /api/session/open.
 */
export type LinkPurpose = 'login' | 'card' | 'personal' | 'insurance' | 'purchase_confirm' | 'connect_telegram' | 'connect_channel' | 'connect' | 'export' | 'link_icloud' | 'open'

export async function createLink(userId: string, purpose: LinkPurpose, meta: Record<string, unknown> = {}, o: { channel?: string | null; taskId?: string | null; ttlMs?: number } = {}): Promise<{ token: string; url: string }> {
  const token = newToken()
  const ttl = o.ttlMs ?? (purpose === 'purchase_confirm' ? 30 * 60_000 : 24 * 3600_000)
  await orm().insert(secureLinks).values({ id: hashToken(token), userId, purpose, meta, channel: o.channel ?? null, taskId: o.taskId ?? null, expiresAt: new Date(Date.now() + ttl) })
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

export async function findLink(token: string): Promise<LinkRow | undefined> {
  const [r] = await orm().select().from(secureLinks).where(eq(secureLinks.id, hashToken(token)))
  return r ? ({ ...r, purpose: r.purpose as LinkPurpose, meta: (r.meta ?? {}) as Record<string, unknown> }) : undefined
}

/** Marks a link used; false if it was already used or expired. */
export async function useLink(token: string): Promise<boolean> {
  const r = await orm()
    .update(secureLinks)
    .set({ usedAt: new Date() })
    .where(and(eq(secureLinks.id, hashToken(token)), isNull(secureLinks.usedAt), gt(secureLinks.expiresAt, sql`now()`)))
    .returning({ id: secureLinks.id })
  return r.length === 1
}
