// conversation-history.md and the files under conversations/attachments/: every message between the person and
// Impulse on every channel, oldest first, with their calls and what was said on them, then each group chat they
// are in, holding only what they wrote there and what Impulse said. Other members' messages are theirs, and are
// left out, as are their files.
//
// One pass over the person's messages, a page at a time, so a person with years of messages is never read into
// memory at once. The same pass notes what activity.md and account.md need (messages per channel and month, the
// last message on each channel) and lists the files to add, which build.ts adds newest first under the size cap.
// A file's line in the conversation is written once it is known whether the file went in: until then it is a
// placeholder holding a NUL character, which Postgres never stores in text, so no message can forge one.
import { namedTranscript } from '../voice/contact.ts'
import { createHash } from 'node:crypto'
import { and, asc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import type { User } from '../db/repo.ts'
import { carried } from '../web/chat.ts'
import { extOf, ownKey } from '../storage/keys.ts'
import { appLink } from '../agent/outbox.ts'
import { hideBankCodes } from '../connect/codes.ts'
import { block, fileLink, inline, type Clock } from './md.ts'

/** A message with no words of its own, by what it was. */
const KIND_WORDS: Record<string, string> = { image: 'A picture', video: 'A video', document: 'A document', file: 'A file', sticker: 'A sticker', contact_card: 'A contact card', email: 'An email', member_agent: 'A message from Impulse' }
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export const CHANNEL_WORDS: Record<string, string> = {
  whatsapp: 'WhatsApp',
  imessage: 'iMessage',
  sms: 'Text message',
  telegram: 'Telegram',
  email: 'Email',
  app: 'Impulse app',
  voice: 'Phone call',
}

/**
 * A file to add: where it is stored, where it goes in the zip, and the transcript to put beside a voice note. A file
 * sent between two Impulses is sealed for the two of them (`sealed` names what it was sealed with), and its own
 * name is inside it; a file saved from mail keeps its name beside it (`named`). Either is named once it is read.
 */
export interface Att {
  key: string
  path: string
  at: Date
  transcript?: string
  sealed?: string
  named?: boolean
}

/** What the person did on one channel: their last message, for account.md. */
export interface ChannelUse {
  lastIn?: Date
}

/** Counts by local month, each with the local days it happened on, for activity.md. */
export type Monthly = Map<string, Map<string, { n: number; days: Set<string> }>>

export function tally(m: Monthly, month: string, what: string, day: string, n = 1) {
  const byWhat = m.get(month) ?? new Map<string, { n: number; days: Set<string> }>()
  m.set(month, byWhat)
  const e = byWhat.get(what) ?? { n: 0, days: new Set<string>() }
  byWhat.set(what, e)
  e.n += n
  e.days.add(day)
}

const PAGE = 2000
const MIME_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/wav': 'wav', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'application/pdf': 'pdf' }

function kindOf(mime: string) {
  return mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('video/') ? 'video' : 'file'
}

/** A stored name may hold an id (an image's, a page's): it becomes a short code of the key, as other files have. */
export const shortIds = (name: string, key: string) => name.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, createHash('sha1').update(key).digest('hex').slice(0, 8))

/** A placeholder for a file's line, replaced by fill() once the file is in (or not). */
const hole = (i: number) => `\u0000${i}\u0000`
/** The same for a file named inside a message's words: only its link, with no line of its own. */
const inlineHole = (i: number) => `\u0000i${i}\u0000`
/** The app's signed address of a stored file ("…/m/files/<id>/…?s=…"), as a message carries it. */
const mediaLink = () => new RegExp(`${appLink('/m/').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}([^?\\s<>)"']+)\\?s=[A-Za-z0-9_-]+`, 'g')

interface Row {
  id: string
  channel: string
  direction: string
  kind: string
  body: string | null
  meta: unknown
  createdAt: Date
  /** The thread it was said in (chat/topics.ts); a group's messages are in none. */
  topicId?: string | null
}

export class Conversation {
  readonly atts: Att[] = []
  private readonly byKey = new Map<string, number>()
  readonly use = new Map<string, ChannelUse>()
  readonly monthly: Monthly = new Map()
  readonly callMinutes = new Map<string, number>()
  /** Emails to their Impulse address whose whole text (up to 6,000 characters) is longer than the message kept. */
  private emails = new Map<string, string>()
  /** What the person did to a message in the app: starred it, or removed it from their own view. */
  private marks = new Map<string, { starred: boolean; hidden: boolean }>()
  /** The names of their threads, by id. */
  private topics = new Map<string, string>()
  private readonly c: Clock
  private readonly u: User

  constructor(u: User, c: Clock) {
    this.u = u
    this.c = c
  }

  /** A file of theirs no message carries (made or saved for them), added under files/saved-for-you/ by month. */
  extra(key: string, at: Date, named = false): void {
    if (!this.byKey.has(key)) this.add(key, `files/saved-for-you/${this.c.month(at)}`, at, named)
  }

  /** A stored file of theirs by its key, in a folder, named from the key (or once read, when the key has no name). */
  private add(key: string, folder: string, at: Date, named = false): number {
    const name = shortIds(key.split('/').at(-1)!, key)
    const i = this.atts.push({ key, path: `${folder}/${name}`, at, named: named || !/\.[a-z0-9]{1,5}$/i.test(name) }) - 1
    this.byKey.set(key, i)
    return i
  }

  /**
   * A message's words with each link to one of their own stored files (what Impulse sent as "Link: …", a signed
   * address that stops working) made a link to that file in the export, which is added beside the conversation.
   */
  private linked(text: string, at: Date): string {
    return text.replace(mediaLink(), (all, path: string) => {
      const key = path.split('/').map((p) => decodeURIComponent(p)).join('/')
      if (!ownKey(this.u.id, key)) return all
      const i = this.byKey.get(key) ?? this.add(key, `files/from-your-conversation/${this.c.month(at)}`, at, key.startsWith('files/'))
      return inlineHole(i)
    })
  }

  /** A stored file's name in the export, when the conversation carries it. */
  nameOf(key: string): string | undefined {
    const i = this.byKey.get(key)
    // A file named only once it is read (from mail, or sealed) has no name yet: its folder's words stand instead.
    const a = i === undefined ? undefined : this.atts[i]!
    return a && !a.named && !a.sealed ? a.path.split('/').at(-1) : undefined
  }

  /** Whether a stored file is already in the export, carried by a message. */
  has(key: string): boolean {
    return this.byKey.has(key)
  }

  /** A sealed file sent between two Impulses, named once it is opened. Its placeholder. */
  private sealedFile(key: string, at: Date, aad: string): string {
    let i = this.byKey.get(key)
    if (i === undefined) {
      i = this.atts.push({ key, path: `files/from-your-conversation/${this.c.month(at)}/file-${createHash('sha1').update(key).digest('hex').slice(0, 8)}`, at, sealed: aad }) - 1
      this.byKey.set(key, i)
    }
    return hole(i)
  }

  /** The file a message carries, added to the list once however many messages carry it. Its placeholder. */
  private file(a: Record<string, unknown>, at: Date, transcript?: string): string | undefined {
    const f = carried(a)
    if (!f) return undefined
    const key = f.url.slice(3)
    let i = this.byKey.get(key)
    if (i === undefined) {
      const mime = String(f.mime ?? '')
      const ext = typeof f.name === 'string' ? extOf(f.name, MIME_EXT[mime] ?? 'bin') : (MIME_EXT[mime] ?? extOf(key))
      const name = `${kindOf(mime)}-${createHash('sha1').update(key).digest('hex').slice(0, 8)}.${ext}`
      i = this.atts.push({ key, path: `files/from-your-conversation/${this.c.month(at)}/${name}`, at, ...(transcript ? { transcript } : {}) }) - 1
      this.byKey.set(key, i)
    }
    return hole(i)
  }

  /**
   * One message, as Instinct writes it: a rule, "**<time>** · **You**" (or **Impulse**), a blank line, then what
   * was said. A file is a link on its own line; a voice note is its file with "> Transcript: …" under it; a
   * reaction is "*Reacted: 👍*".
   */
  private message(m: Row, who: string): string {
    const meta = (m.meta ?? {}) as Record<string, unknown>
    // An email to their Impulse address keeps more of its text with what woke Impulse than in the message itself.
    const fuller = m.kind === 'email' && typeof meta.messageId === 'string' ? this.emails.get(meta.messageId) : undefined
    // The message's own first line (who it is from and its subject, as kept), then the whole text.
    const whole = fuller !== undefined ? `${(m.body ?? '').split('\n')[0]}\n${fuller}` : undefined
    const text = this.linked(hideBankCodes(whole ?? m.body ?? ''), m.createdAt)
    const app = CHANNEL_WORDS[m.channel] ?? 'Another app'
    const lines: string[] = ['---', `**${this.c.stamp(m.createdAt)}** · **${who}** · ${app}`, '']
    // What the person did to it, and whether it came forwarded: theirs to see, as the chat showed it.
    const mark = this.marks.get(m.id)
    // The thread it was said in, by the name Impulse gave it, as the app lists it among their conversations.
    const topic = m.topicId ? this.topics.get(m.topicId) : undefined
    const notes = [meta.forwarded ? 'Forwarded' : '', mark?.starred ? 'You starred this' : '', mark?.hidden ? 'You removed this from your chat' : '', m.topicId ? (topic ? `In the conversation ${inline(topic)}` : 'In a thread') : ''].filter(Boolean)
    if (notes.length) lines.push(`*${notes.join(' · ')}*`, '')
    const audio = m.kind === 'voice_note' && meta.audio && typeof meta.audio === 'object' ? this.file(meta.audio as Record<string, unknown>, m.createdAt, text || undefined) : undefined
    if (m.kind === 'reaction') lines.push(`*Reacted ${inline(text)}*`)
    else if (m.kind === 'location') {
      const place = [meta.label, meta.address].filter((x) => typeof x === 'string' && x).map(inline).join(', ')
      lines.push(`*Shared a location · ${[place, typeof meta.lat === 'number' && typeof meta.lon === 'number' ? `${meta.lat}, ${meta.lon}` : ''].filter(Boolean).join(' · ')}*`)
    } else if (m.kind === 'voice_note') {
      if (audio) lines.push(audio, ...(text ? [`  > Transcript · ${inline(text)}`] : []))
      else if (text) lines.push(`*Voice note* ${inline(text)}`)
    } else if (text) lines.push(block(text))
    else if (m.kind !== 'text') lines.push(`*${KIND_WORDS[m.kind] ?? 'Something with no words'}*`)
    const files = (Array.isArray(meta.attachments) ? (meta.attachments as Array<Record<string, unknown>>).map((a) => (a && typeof a === 'object' ? this.file(a, m.createdAt) : undefined)) : []).filter((x): x is string => !!x)
    if (files.length) lines.push(...(lines.at(-1) === '' ? [] : ['']), ...files)
    lines.push('')
    return lines.join('\n')
  }

  /** A call between this person and someone else's Impulse, either way. The other person's first name is looked up once. */
  private others = new Map<string, string>()
  private contactCall(k: typeof t.calls.$inferSelect): string {
    const theirs = k.userId === this.u.id
    const name = inline(this.others.get((theirs ? k.calleeId : k.userId) ?? '') ?? 'someone you trust')
    const mins = k.endedAt ? Math.max(0, Math.round((k.endedAt.getTime() - k.startedAt.getTime()) / 60_000)) : undefined
    const length = mins !== undefined ? `, for ${mins} ${mins === 1 ? 'minute' : 'minutes'}` : ''
    const line = theirs
      ? (['failed', 'ringing'].includes(k.status) ? `You tried to call ${name}'s Impulse, and the call did not connect.` : `You called ${name}'s Impulse${length}.`)
      : `${name[0]!.toUpperCase()}${name.slice(1)} called your Impulse${length}. You were not on the call.`
    const lines = ['---', `**${this.c.stamp(k.startedAt)}** · **${theirs ? 'You' : 'Impulse'}** · ${CHANNEL_WORDS.voice}`, '', `*${line}*`]
    if (k.summary) lines.push('', `> Transcript · ${inline(hideBankCodes(namedTranscript(k.summary, theirs ? 'You' : name, theirs ? `${name}'s Impulse` : 'Your Impulse')))}`)
    lines.push('')
    return lines.join('\n')
  }

  private call(k: typeof t.calls.$inferSelect): string {
    if (k.calleeId) return this.contactCall(k)
    const p = (() => {
      try {
        return JSON.parse(k.purpose ?? '{}') as { purpose?: string; person?: boolean; reason?: string }
      } catch {
        return {}
      }
    })()
    const mins = k.endedAt ? Math.max(0, Math.round((k.endedAt.getTime() - k.startedAt.getTime()) / 60_000)) : undefined
    // A call is an entry of the transcript like a message, from whoever rang: its line in italics, as Instinct
    // writes what is not a message's own words, then why, then what was said as its transcript. A call that never
    // connected says so, with whom.
    const how = k.medium === 'pstn' ? 'by phone' : `on ${CHANNEL_WORDS[k.medium] ?? 'another app'}`
    const peer = k.direction === 'in' ? `from ${inline(k.peer)}` : p.person ? `on ${inline(k.peer)}` : inline(k.peer)
    const line = k.status === 'failed'
      ? (k.direction === 'in' ? `You tried to call Impulse ${how} ${peer}, and the call did not connect.` : p.person ? `Impulse tried to call you ${how} ${peer}, and the call did not connect.` : `Impulse tried to call ${peer} for you ${how}, and the call did not connect.`)
      : `${k.direction === 'in' ? `You called Impulse ${how} ${peer}` : p.person ? `Impulse called you ${how} ${peer}` : `Impulse called ${peer} for you ${how}`}${mins !== undefined ? `, for ${mins} ${mins === 1 ? 'minute' : 'minutes'}` : ', and it was still going when this export was made'}.`
    const lines = ['---', `**${this.c.stamp(k.startedAt)}** · **${k.direction === 'in' ? 'You' : 'Impulse'}** · ${CHANNEL_WORDS.voice}`, '', `*${line}*`]
    const why = p.purpose ?? p.reason
    if (why) lines.push('', block(hideBankCodes(why)))
    if (k.summary) lines.push('', `> Transcript · ${inline(hideBankCodes(k.summary))}`)
    lines.push('')
    return lines.join('\n')
  }

  /** The whole conversation, with placeholders for the files. */
  async history(beat: () => Promise<void>): Promise<string> {
    const u = this.u
    const out: string[] = ['# Your conversation with Impulse', '', '## Direct conversation', '']
    // Their own calls, and the calls other people made to their Impulse that connected: what was said on those is
    // about them, so it is theirs to have as well.
    const calls = await orm().select().from(t.calls).where(or(eq(t.calls.userId, u.id), and(eq(t.calls.calleeId, u.id), inArray(t.calls.status, ['connected', 'ended', 'done'])))).orderBy(asc(t.calls.startedAt))
    const otherIds = [...new Set(calls.filter((k) => k.calleeId).map((k) => (k.userId === u.id ? k.calleeId! : k.userId!)).filter(Boolean))]
    if (otherIds.length) for (const w of await orm().select({ id: t.users.id, name: t.users.name }).from(t.users).where(inArray(t.users.id, otherIds))) if (w.name) this.others.set(w.id, w.name.split(' ')[0]!)
    for (const k of calls) {
      // A call someone else made to their Impulse took none of their own time, and is not one of their calls.
      if (k.calleeId === u.id) continue
      const month = this.c.month(k.startedAt)
      tally(this.monthly, month, 'calls', this.c.ymd(k.startedAt))
      // Time on calls counts the calls that connected: one that never did took no one's time.
      if (k.endedAt && k.status !== 'failed') this.callMinutes.set(month, (this.callMinutes.get(month) ?? 0) + Math.max(0, k.endedAt.getTime() - k.startedAt.getTime()) / 60_000)
    }
    // Only the emails whose whole text is longer than the message kept: the rest add nothing.
    const longer = await orm().select({ id: sql<string>`${t.events.payload}->>'messageId'`, text: sql<string>`${t.events.payload}->>'text'` }).from(t.events)
      .where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'email'), sql`length(${t.events.payload}->>'text') > 4000`))
    this.emails = new Map(longer.filter((e) => e.id && e.text).map((e) => [e.id, e.text]))
    const marks = await orm().select({ id: t.messageState.messageId, starred: t.messageState.starredAt, hidden: t.messageState.hidden }).from(t.messageState)
      .where(and(eq(t.messageState.userId, u.id), or(isNotNull(t.messageState.starredAt), eq(t.messageState.hidden, true))))
    this.marks = new Map(marks.map((r) => [r.id, { starred: !!r.starred, hidden: r.hidden }]))
    // Their threads' names: one row for each thread they replied in, read once (topics_user_id_created_at).
    const named = await orm().select({ id: t.topics.id, name: t.topics.name }).from(t.topics).where(eq(t.topics.userId, u.id))
    this.topics = new Map(named.filter((r) => r.name).map((r) => [r.id, r.name!]))
    let ci = 0
    let any = false
    for await (const page of this.pages(and(eq(t.messages.userId, u.id), isNull(t.messages.groupId))!)) {
      for (const m of page) {
        while (ci < calls.length && calls[ci]!.startedAt <= m.createdAt) out.push(this.call(calls[ci++]!))
        const day = this.c.ymd(m.createdAt)
        tally(this.monthly, this.c.month(m.createdAt), `messages:${m.channel}`, day)
        if (m.direction === 'in') {
          const use = this.use.get(m.channel) ?? {}
          if (!use.lastIn || use.lastIn < m.createdAt) use.lastIn = m.createdAt
          this.use.set(m.channel, use)
        }
        out.push(this.message(m, m.direction === 'in' ? 'You' : 'Impulse'))
        any = true
      }
      await beat()
    }
    while (ci < calls.length) out.push(this.call(calls[ci++]!))
    if (!any && !calls.length) out.push('No messages yet.', '')

    // Group chats they are in: what they wrote there and what Impulse said, nobody else's.
    const groups = await orm().select({ id: t.groups.id, name: t.groups.name, channel: t.groups.channel, as: t.groupMembers.externalId })
      .from(t.groupMembers).innerJoin(t.groups, eq(t.groups.id, t.groupMembers.groupId)).where(eq(t.groupMembers.userId, u.id)).orderBy(asc(t.groups.createdAt))
    const byGroup = new Map<string, { name: string | null; channel: string; as: string[] }>()
    for (const g of groups) byGroup.set(g.id, { name: g.name, channel: g.channel, as: [...(byGroup.get(g.id)?.as ?? []), g.as] })
    for (const [id, g] of byGroup) {
      // A section of its own, as Instinct gives a conversation outside the direct one. Only what they wrote there
      // and what Impulse said: other members' messages are theirs (the README says so).
      out.push(`## ${g.name ? inline(g.name) : `A group chat on ${CHANNEL_WORDS[g.channel] ?? 'another app'}`}`, '')
      let none = true
      const mine = or(eq(t.messages.direction, 'out'), inArray(sql`${t.messages.meta}->>'from'`, g.as))!
      for await (const page of this.pages(and(eq(t.messages.groupId, id), mine)!)) {
        for (const m of page) {
          tally(this.monthly, this.c.month(m.createdAt), `group:${m.channel}`, this.c.ymd(m.createdAt))
          out.push(this.message(m, m.direction === 'in' ? 'You' : 'Impulse'))
          none = false
        }
        await beat()
      }
      if (none) out.push('Nothing yet.', '')
    }

    // What their Impulse and each trusted person's Impulse wrote to each other, a section for each person, in the
    // same form as a message. A file sent with one is in the export, opened for them.
    const said = await orm().select().from(t.agentMessages).where(or(eq(t.agentMessages.fromUserId, u.id), eq(t.agentMessages.toUserId, u.id))).orderBy(asc(t.agentMessages.createdAt), asc(t.agentMessages.id))
    const peers = [...new Set(said.map((m) => (m.fromUserId === u.id ? m.toUserId : m.fromUserId)))]
    const found = peers.length ? await orm().select({ id: t.users.id, name: t.users.name, status: t.users.status }).from(t.users).where(inArray(t.users.id, peers)) : []
    const names = new Map(found.map((r) => [r.id, r.status === 'deleted' ? 'a deleted account' : (r.name ?? 'someone without a name yet')]))
    for (const id of peers) {
      const name = names.get(id) ?? 'someone'
      out.push(`## Between your Impulse and ${inline(name)}’s`, '')
      for (const m of said.filter((m) => m.fromUserId === id || m.toUserId === id)) {
        const mine = m.fromUserId === u.id
        const lines = ['---', `**${this.c.stamp(m.createdAt)}** · **${mine ? 'Your Impulse' : `${inline(cap(name))}’s Impulse`}**`, '', block(hideBankCodes(m.body))]
        if (m.fileKey) lines.push('', this.sealedFile(m.fileKey, m.createdAt, `share:${m.fromUserId}:${m.toUserId}`))
        out.push(...lines, '')
      }
    }
    return out.join('\n')
  }

  /** Messages matching `where`, oldest first, a page at a time (keyset on time and id). */
  private async *pages(where: ReturnType<typeof and>): AsyncGenerator<Row[]> {
    let after: { at: Date; id: string } | undefined
    for (;;) {
      const next = after ? or(gt(t.messages.createdAt, after.at), and(eq(t.messages.createdAt, after.at), gt(t.messages.id, after.id))) : undefined
      const rows = await orm().select({ id: t.messages.id, channel: t.messages.channel, direction: t.messages.direction, kind: t.messages.kind, body: t.messages.body, meta: t.messages.meta, createdAt: t.messages.createdAt, topicId: t.messages.topicId })
        .from(t.messages).where(next ? and(where, next) : where).orderBy(asc(t.messages.createdAt), asc(t.messages.id)).limit(PAGE)
      if (rows.length) yield rows
      if (rows.length < PAGE) return
      const last = rows.at(-1)!
      after = { at: last.createdAt, id: last.id }
    }
  }
}

/** How each file ended up: in the zip, left out for size, or no longer kept in storage. */
export type FileFate = 'in' | 'left' | 'gone'

/** The conversation with each file's placeholder replaced by its line. */
export function fill(text: string, atts: Att[], fate: (i: number) => FileFate): string {
  return text.replace(/\u0000i(\d+)\u0000/g, (_all, n: string) => {
    const a = atts[Number(n)]!
    const name = a.path.split('/').at(-1)!
    const f = fate(Number(n))
    return f === 'in' ? fileLink(name, `../${a.path}`) : `${inline(name)} *(${f === 'left' ? 'left out of this export for its size' : 'no longer kept'})*`
  }).replace(/\u0000(\d+)\u0000/g, (_all, n: string) => {
    const i = Number(n)
    const a = atts[i]!
    const name = a.path.split('/').at(-1)!
    const f = fate(i)
    // The conversation is in to-read/, so its links to the files go up a folder first.
    if (f === 'in') return `- ${fileLink(name, `../${a.path}`)}`
    return `- ${inline(name)} *(${f === 'left' ? 'left out of this export for its size' : 'no longer kept'})*`
  })
}
