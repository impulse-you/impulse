// The Impulse app's own Chat screen as a channel. There is no provider: a message "sent" here is the row
// sendToUser stores, which the screen reads. What this adapter adds is the id, and the alert: a push
// notification when the person is not looking at the chat (see web/push.ts).
//
// One message goes out on one channel and alerts once (issue #172): the app is chosen only when the person
// can be alerted there (route() in agent/outbox.ts asks `appReachable`), and a message sent on any other
// channel shows in the app silently.
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { orm } from '../../db/pool.ts'
import { users } from '../../db/schema.ts'
import { getObject } from '../../storage/r2.ts'
import { CAPABILITIES, type Channel, type Outbound } from '../types.ts'

/** How long after its last look the chat still counts as open on screen. It looks every 2.5 s while visible. */
export const OPEN_MS = 10_000

/** The chat is on the person's screen right now: a message there simply appears. */
export async function appOpen(userId: string, now = new Date()): Promise<boolean> {
  const [r] = await orm().select({ at: users.appSeenAt }).from(users).where(sql`${users.id} = ${userId}`)
  return !!r?.at && now.getTime() - r.at.getTime() < OPEN_MS
}

/** Whether a message in the app would reach the person: the chat is open, or notifications are on for them. */
export async function appReachable(userId: string, now = new Date()): Promise<boolean> {
  if (await appOpen(userId, now)) return true
  const { hasPush } = await import('../../web/push.ts')
  return hasPush(userId)
}

/** The words a notification shows for a message: its text, cut as a messenger cuts it. */
export function notificationText(m: Outbound): string | undefined {
  const t = m.kind === 'text' ? (m.text || (m.attachments?.length ? (m.attachments.length > 1 ? `${m.attachments.length} files` : /^image\//.test(m.attachments[0]!.mime) ? 'Photo' : 'File') : '')) : m.kind === 'voice_note' ? `Voice note: ${m.transcript}` : undefined
  if (!t) return undefined
  const one = t.replace(/\s+/g, ' ').trim()
  return one.length > 140 ? `${one.slice(0, 139).trimEnd()}…` : one
}

export class AppChannel implements Channel {
  readonly kind = 'app' as const
  readonly capabilities = CAPABILITIES.app

  /**
   * "Sends" into a person's chat (thread = their user id) or an app group (thread = its "g_" code). The row is
   * stored by the caller. A text or a voice note alerts whoever is not looking; a reaction never alerts.
   */
  async send(threadId: string, message: Outbound): Promise<{ messageId: string }> {
    const messageId = randomUUID()
    const text = notificationText(message)
    if (text) {
      const { notify } = await import('../../web/push.ts')
      const { groupAudience } = await import('../../groups/app.ts')
      const group = threadId.startsWith('g_')
      const people = group ? await groupAudience(threadId) : [{ userId: threadId, title: 'Impulse', url: '/chat', thread: 'impulse' }]
      for (const p of people) {
        // While the chat is on screen it just appears: iOS shows every push it receives, so none is sent.
        if (await appOpen(p.userId)) continue
        // A muted chat stays quiet; its messages still count on its row in the list.
        const { isMuted, unreadTotal } = await import('../../web/chatstate.ts')
        if (await isMuted(p.userId, p.thread)) continue
        // The number on the icon: everything unread, this message included (it is stored just after this).
        const badge = (await unreadTotal(p.userId).catch(() => 0)) + 1
        await notify(p.userId, { title: p.title, body: group ? `Impulse: ${text}` : text, tag: threadId, url: p.url, badge }).catch((err) => console.warn('[push]', String(err).slice(0, 160)))
      }
    }
    return { messageId }
  }

  /** A file the person put in the chat: it is already in our storage, under their own folder. */
  async media(ref: string): Promise<{ data: Uint8Array; mime: string }> {
    const key = ref.replace(/^r2:/, '')
    const o = await getObject(key)
    if (!o) throw new Error('file not found')
    return { data: o.data, mime: o.contentType }
  }
}
