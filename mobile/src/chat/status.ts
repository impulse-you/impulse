// A message on its way, and the line under the person's newest message. Rules only, with nothing of the phone in
// them, so they can be tested without one.
import type { ChatItem } from '@shared/chat'

export interface Pending {
  cid: string
  at: string
  text: string
  kind: ChatItem['kind']
  replyTo?: { id: string; text: string; from: string }
  audio?: ChatItem['audio']
  failed?: boolean
  /** Refused for good (too long, not allowed): sending it again would only be refused again, so it is not kept. */
  refused?: boolean
  /** What to send again on a retry. */
  body: Record<string, unknown>
}

/** A message being sent, as the list draws it until the stored copy arrives. */
export const pendingItem = (p: Pending): ChatItem => ({ id: `p:${p.cid}`, cid: p.cid, at: p.at, from: 'me', channel: 'app', kind: p.kind, text: p.text, ...(p.replyTo ? { reply: p.replyTo } : {}), ...(p.audio ? { audio: p.audio } : {}) })

/**
 * The line under the person's newest message: "Sending", "Not sent", "Delivered", or "Read" with the time Impulse
 * took it up (the server keeps that moment on the message). While Impulse is working on it and the time has not
 * arrived yet, it is read all the same.
 */
export type Status = { kind: 'sending' | 'failed' | 'delivered' } | { kind: 'read'; at?: string }
export function statusOf(newest: ChatItem, pending: Pending[], items: ChatItem[], busy: boolean): Status {
  const p = newest.id.startsWith('p:') ? pending.find((x) => x.cid === newest.cid) : undefined
  if (p) return { kind: p.failed ? 'failed' : 'sending' }
  if (newest.readAt) return { kind: 'read', at: newest.readAt }
  const answered = items.some((i) => i.from !== 'me' && i.kind !== 'note' && i.at > newest.at)
  return answered || busy ? { kind: 'read' } : { kind: 'delivered' }
}
