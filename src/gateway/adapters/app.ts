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
import { linkable } from '../../storage/keys.ts'
import { CAPABILITIES, type Channel, type Outbound } from '../types.ts'

/**
 * A look at the chat is written at most this often: by the live stream of a conversation on screen (web/live.ts, on
 * its 20 s comments, so about every 40 s), or by asking for the chat (web/chat.ts, every 10 s while the stream is down).
 */
export const SEEN_EVERY_MS = 30_000
/** How long after its last look the chat still counts as open on screen. A tab that vanished without saying so stops counting within this. */
export const OPEN_MS = 60_000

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

/** What labelOf reads of a message: fields of a ChatItem (web/chat.ts), which a message being sent can fill too. */
export interface Labelled { kind: string; text?: string; files?: ReadonlyArray<{ mime?: unknown; name?: unknown }>; location?: { label?: string }; email?: { subject: string } }

/**
 * A message where it has one line (a row on the chat list, a quoted reply, a notification): its own words, or else
 * what it is, as WhatsApp names them. A photo, a video, a document by its name, a voice message, a place by its
 * name, an email by its subject. One rule, so the list, the quote and the notification never call one thing two names.
 */
export function labelOf(i: Labelled): string {
  if (i.kind === 'voice') return 'Voice message'
  if (i.kind === 'location') return i.location?.label ?? 'Location'
  if (i.kind === 'email') return i.email?.subject ?? 'Email'
  const f = i.files?.[0]
  const mime = typeof f?.mime === 'string' ? f.mime : ''
  return i.text || (!f ? '' : /^image\//.test(mime) ? 'Photo' : /^video\//.test(mime) ? 'Video' : (typeof f.name === 'string' && f.name) || 'Document')
}

/** The same for a notification, which has always said how many files a message of several (and no words) carries. */
export const alertLabelOf = (i: Labelled): string => (!i.text && (i.files?.length ?? 0) > 1 ? `${i.files!.length} files` : labelOf(i))

/** The words a notification shows for a message: its text, cut as a messenger cuts it. */
export function notificationText(m: Outbound): string | undefined {
  const voice = labelOf({ kind: 'voice' })
  const t = m.kind === 'text' ? alertLabelOf({ kind: 'text', text: m.text, files: m.attachments }) : m.kind === 'voice_note' ? (m.transcript ? `${voice}: ${m.transcript}` : voice) : undefined
  if (!t) return undefined
  const one = t.replace(/\s+/g, ' ').trim()
  return one.length > 140 ? `${one.slice(0, 139).trimEnd()}…` : one
}

/**
 * The person's chat is closed and no device of theirs took the notification (every push service refused it, or
 * none answered): a message left in the app would wait unseen. The outbox sends it by their next app instead, and
 * keeps it in the app, as `messageId`, only when nothing else carries it.
 */
export class Unalerted extends Error {
  readonly messageId: string
  constructor(messageId: string) {
    super('app: the chat is closed and no device took the notification')
    this.messageId = messageId
  }
}

/**
 * How a message in the app reached one person: on screen, quiet by their choice, pushed, with no device to push to
 * (notifications are off everywhere), or not at all although a device was tried.
 */
export type Alerted = 'open' | 'muted' | 'pushed' | 'no_device' | 'unpushed'

/** Someone a new message in the app may alert: the chat's name on the notification, where a tap opens, and the chat a mute is kept under. */
export interface Hearer { userId: string; title: string; url: string; thread: string }

/**
 * Alerts each of them who is not looking at the chat and has not muted it. One loop for a member's message in an
 * app group (alertGroup in web/chat.ts) and for Impulse's (send below), so the two cannot drift apart again: they
 * used to tag a group's notifications differently, and a phone, which stacks them by tag, showed one group as two.
 * `tag` is the group's id for a group. A failure for one person is logged once and the others are still alerted.
 */
export async function alertEach(people: Hearer[], body: string, tag: string): Promise<Alerted[]> {
  const { hasPush, notify } = await import('../../web/push.ts')
  const { isMuted, unreadTotal } = await import('../../web/chatstate.ts')
  const out: Alerted[] = []
  for (const p of people) {
    try {
      // While the chat is on screen it just appears: iOS shows every push it receives, so none is sent.
      if (await appOpen(p.userId)) {
        out.push('open')
        continue
      }
      // A muted chat stays quiet; its messages still count on its row in the list.
      if (await isMuted(p.userId, p.thread)) {
        out.push('muted')
        continue
      }
      // Nobody to push to: the app was chosen as the last way left, and it keeps the message as before.
      if (!(await hasPush(p.userId))) {
        out.push('no_device')
        continue
      }
      // The number on the icon: everything unread, and one for this message.
      const badge = (await unreadTotal(p.userId).catch(() => 0)) + 1
      out.push((await notify(p.userId, { title: p.title, body, tag, url: p.url, badge })) > 0 ? 'pushed' : 'unpushed')
    } catch (err) {
      console.warn('[push]', String(err).slice(0, 160))
      out.push('unpushed')
    }
  }
  return out
}

export class AppChannel implements Channel {
  readonly kind = 'app' as const
  readonly capabilities = CAPABILITIES.app

  /**
   * "Sends" into a person's chat (thread = their user id) or an app group (thread = its "g_" code). The row is
   * stored by the caller. A text or a voice note alerts whoever is not looking; a reaction never alerts. In the
   * person's own chat, a message nobody would be alerted to throws Unalerted (see there). A group's message stays.
   */
  async send(threadId: string, message: Outbound): Promise<{ messageId: string }> {
    const messageId = randomUUID()
    const text = notificationText(message)
    if (text) {
      const { groupAudience } = await import('../../groups/app.ts')
      const group = threadId.startsWith('g_')
      const people = group ? await groupAudience(threadId) : [{ userId: threadId, title: 'Impulse', url: '/chat', thread: 'impulse' }]
      // A group's notifications are tagged with its id (each member's thread here), as a member's message in it is.
      // The row this message becomes is stored just after this, so the badge's one more is this message.
      const [how] = await alertEach(people, group ? `Impulse: ${text}` : text, group ? (people[0]?.thread ?? threadId) : threadId)
      if (!group && how === 'unpushed') throw new Unalerted(messageId)
    }
    return { messageId }
  }

  /** A file the person put in the chat: it is already in our storage, under their own folder. */
  async media(ref: string): Promise<{ data: Uint8Array; mime: string }> {
    const key = ref.replace(/^r2:/, '')
    // Never a saved browser or an export, whatever a stored message names (storage/keys.ts).
    if (!linkable(key)) throw new Error('file not found')
    const o = await getObject(key)
    if (!o) throw new Error('file not found')
    return { data: o.data, mime: o.contentType }
  }
}
