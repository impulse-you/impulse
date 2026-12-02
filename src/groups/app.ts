// Group chats in the Impulse app (issue #172, part 6). An app group is a `groups` row with channel 'app'; its
// external id ("g_" and a random code) is both its address on the channel and its invite code.
import { and, eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'

/** Who in an app group is alerted about a message from the group's Impulse, and the title their notification carries. */
export async function groupAudience(externalId: string): Promise<Array<{ userId: string; title: string; url: string; thread: string }>> {
  const [g] = await orm().select().from(t.groups).where(and(eq(t.groups.channel, 'app'), eq(t.groups.externalId, externalId)))
  if (!g) return []
  const members = await orm().select({ userId: t.groupMembers.userId }).from(t.groupMembers).where(eq(t.groupMembers.groupId, g.id))
  return members.filter((m): m is { userId: string } => !!m.userId).map((m) => ({ userId: m.userId, title: g.name ?? 'Group', url: `/chat/${g.id}`, thread: g.id }))
}
