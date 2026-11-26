// Sends a message to a user on the right channel, through the policy, and
// records it. The agent's tools, the scheduler and the nudge all use this;
// nothing else talks to a channel directly.
import { identities, messages, users, type Identity, type User } from '../db/repo.ts'
import { q } from '../db/pool.ts'
import { channels } from '../gateway/channels.ts'
import { deliver } from '../gateway/deliver.ts'
import type { ChannelKind, Outbound } from '../gateway/types.ts'
import { localDay, mayDeliver, type Origin, type PolicyResult } from './policy.ts'
import { config } from '../config.ts'

/** The identity to reach a user on: the channel of their last message, else their chosen channel. */
export async function route(user: User, prefer?: string): Promise<Identity | undefined> {
  const ids = await identities.forUser(user.id)
  const usable = ids.filter((i) => i.channel !== 'email')
  if (prefer) {
    const p = usable.find((i) => i.channel === prefer)
    if (p) return p
  }
  const last = await q<{ channel: string }>(`SELECT channel FROM messages WHERE user_id = $1 AND direction = 'in' AND channel <> 'email' ORDER BY created_at DESC LIMIT 1`, [user.id])
  const lastCh = last[0]?.channel
  return usable.find((i) => i.channel === lastCh) ?? usable.find((i) => i.channel === user.homeChannel) ?? usable[0]
}

/** How to address a user on a channel: the thread id the adapter expects. */
export function threadOf(id: Identity): string {
  if (id.channel === 'imessage') return id.agentAddr ?? id.externalId // Linq chat id
  if (id.channel === 'whatsapp' && !id.externalId.startsWith('+') && id.bsuid) return `bsuid:${id.bsuid}`
  return id.externalId
}

async function unpromptedCounts(user: User, now: Date) {
  const rows = await q<{ created_at: Date }>(
    `SELECT created_at FROM messages WHERE user_id = $1 AND direction = 'out' AND meta->>'origin' IN ('checkin','finding') AND created_at > now() - interval '2 days'`,
    [user.id],
  )
  const today = localDay(now, user.timeZone)
  return {
    today: rows.filter((r) => localDay(r.created_at, user.timeZone) === today).length,
    unanswered: rows.filter((r) => !user.lastUserMsgAt || r.created_at > user.lastUserMsgAt).length,
  }
}

export interface SendResult {
  sent: boolean
  messageId?: string
  channel?: ChannelKind
  blocked?: PolicyResult
}

export async function sendToUser(user: User, message: Outbound, o: { origin: Origin; channel?: string; taskId?: string | null; userScheduled?: boolean; now?: Date } = { origin: 'reply' }): Promise<SendResult> {
  const now = o.now ?? new Date()
  const id = await route(user, o.channel)
  if (!id) return { sent: false, blocked: { ok: false, reason: 'whatsapp_window' } }
  const kind = id.channel as ChannelKind
  const ch = channels().get(kind)
  if (!ch) throw new Error(`channel ${kind} is not configured`)
  const counts = await unpromptedCounts(user, now)
  const text = message.kind === 'text' ? message.text : ''
  const verdict = mayDeliver({
    origin: o.origin,
    channel: kind,
    now,
    timeZone: user.timeZone,
    lastUserMsgAt: user.lastUserMsgAt,
    unpromptedToday: counts.today,
    unansweredUnprompted: counts.unanswered,
    hasLink: /https?:\/\//.test(text),
    ...(o.userScheduled ? { userScheduled: true } : {}),
  })
  if (!verdict.ok) return { sent: false, channel: kind, blocked: verdict }
  const { messageId } = await deliver(ch, threadOf(id), message)
  await messages.add({
    userId: user.id, groupId: null, channel: kind, direction: 'out', providerId: messageId || null,
    replyTo: message.kind === 'text' ? (message.replyTo ?? null) : null,
    kind: message.kind, body: message.kind === 'text' ? message.text : message.kind === 'reaction' ? message.emoji : message.kind === 'voice_note' ? message.transcript : null,
    meta: { origin: o.origin }, taskId: o.taskId ?? null,
  })
  await users.touch(user.id, 'agent')
  return { sent: true, messageId, channel: kind }
}

/** Links that land on the app, always the public address (never localhost). */
export function appLink(path: string): string {
  return `${config.publicUrl.replace(/\/$/, '')}${path.startsWith('/') ? path : `/${path}`}`
}
