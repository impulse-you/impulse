// How each person keeps their chats in the Impulse app (issue #197): how far they have read, what is pinned,
// muted, archived or marked unread, and which messages they have starred or deleted from their own view.
//
// What counts as unread is only what alerts in the app: a message Impulse sent on the app channel, or one
// from another member of an app group, newer than the person has read. A message that went out on WhatsApp
// alerted there; it never counts here, so the number on the icon agrees with "one message, one alert".
import { and, eq, inArray, sql } from 'drizzle-orm'
import { orm, q } from '../db/pool.ts'
import { changed } from '../db/changes.ts'
import * as t from '../db/schema.ts'

export type ChatState = typeof t.chatState.$inferSelect
export const IMPULSE = 'impulse'

export async function statesOf(userId: string): Promise<Map<string, ChatState>> {
  const rows = await orm().select().from(t.chatState).where(eq(t.chatState.userId, userId))
  return new Map(rows.map((r) => [r.thread, r]))
}

export async function stateOf(userId: string, thread: string): Promise<ChatState | undefined> {
  const [r] = await orm().select().from(t.chatState).where(and(eq(t.chatState.userId, userId), eq(t.chatState.thread, thread)))
  return r
}

/** Changes one chat's state for one person, making its row the first time. */
export async function setState(userId: string, thread: string, patch: Partial<Pick<ChatState, 'readAt' | 'pinnedAt' | 'muted' | 'archived' | 'markedUnread'>>, change: 'list' | 'read' = 'list') {
  await orm().insert(t.chatState).values({ userId, thread, ...patch }).onConflictDoUpdate({ target: [t.chatState.userId, t.chatState.thread], set: patch })
  // The person's other tabs and devices show the same list and the same count.
  if (change === 'read') changed.read(userId, thread)
  else changed.list(userId)
}

/** The chat is on screen with its newest message in view: everything in it is read. */
export async function markRead(userId: string, thread: string, now = new Date()) {
  await setState(userId, thread, { readAt: now, markedUnread: false }, 'read')
}

/**
 * How many messages in a chat the person has not read. A chat they have never opened in the app starts at
 * none: what was said before the app existed for them is not news.
 */
export async function unreadIn(userId: string, thread: string, s?: ChatState): Promise<number> {
  const st = s ?? (await stateOf(userId, thread))
  if (!st?.readAt) return st?.markedUnread ? 1 : 0
  const [r] =
    thread === IMPULSE
      ? await q<{ n: number }>(`SELECT count(*)::int AS n FROM messages WHERE user_id = $1 AND group_id IS NULL AND direction = 'out' AND channel = 'app' AND kind NOT IN ('reaction', 'contact_card') AND created_at > $2`, [userId, st.readAt])
      : await q<{ n: number }>(`SELECT count(*)::int AS n FROM messages WHERE group_id = $1 AND kind NOT IN ('reaction', 'member_joined') AND created_at > $2 AND (direction = 'out' OR coalesce(meta->>'from', '') <> $3)`, [thread, st.readAt, userId])
  const n = r?.n ?? 0
  return st.markedUnread ? Math.max(1, n) : n
}

/**
 * Everything unread across a person's chats that are not muted or archived: the number on the app's icon and on the
 * Chats tab. Only the chats their list shows (Impulse's and the app groups they are still in), so a group left behind
 * never adds to it, and the two always agree.
 */
export async function unreadTotal(userId: string): Promise<number> {
  const states = await statesOf(userId)
  const groups = await orm().select({ id: t.groupMembers.groupId }).from(t.groupMembers).innerJoin(t.groups, eq(t.groups.id, t.groupMembers.groupId)).where(and(eq(t.groupMembers.userId, userId), eq(t.groups.channel, 'app')))
  const shown = new Set([IMPULSE, ...groups.map((g) => g.id)])
  let total = 0
  for (const [thread, s] of states) if (shown.has(thread) && !s.muted && !s.archived) total += await unreadIn(userId, thread, s)
  return total
}

export const isMuted = async (userId: string, thread: string) => !!(await stateOf(userId, thread))?.muted

// ---- Per-message: starred, deleted from one's own view ----------------------------------------------------

export async function messageStates(userId: string, ids: string[]): Promise<Map<string, { starred: boolean; hidden: boolean }>> {
  if (!ids.length) return new Map()
  const rows = await orm().select().from(t.messageState).where(and(eq(t.messageState.userId, userId), inArray(t.messageState.messageId, ids)))
  return new Map(rows.map((r) => [r.messageId, { starred: !!r.starredAt, hidden: r.hidden }]))
}

export async function setStar(userId: string, messageId: string, on: boolean, now = new Date()) {
  await orm().insert(t.messageState).values({ userId, messageId, starredAt: on ? now : null }).onConflictDoUpdate({ target: [t.messageState.userId, t.messageState.messageId], set: { starredAt: on ? now : null } })
}

/** Deleting takes a message out of this person's Chat. Nobody else's view changes, and Impulse has read what it has read. */
export async function hide(userId: string, messageIds: string[]) {
  if (!messageIds.length) return
  await orm().insert(t.messageState).values(messageIds.map((messageId) => ({ userId, messageId, hidden: true })))
    .onConflictDoUpdate({ target: [t.messageState.userId, t.messageState.messageId], set: { hidden: true, starredAt: sql`NULL` } })
}
