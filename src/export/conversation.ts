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
import { createHash } from 'node:crypto'
import { and, asc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import type { User } from '../db/repo.ts'
import { carried } from '../web/chat.ts'
import { extOf } from '../storage/keys.ts'
import { hideBankCodes } from '../connect/codes.ts'
import { block, fileLink, inline, type Clock } from './md.ts'

export const CHANNEL_WORDS: Record<string, string> = {
  whatsapp: 'WhatsApp',
  imessage: 'iMessage',
  sms: 'Text message',
  telegram: 'Telegram',
  email: 'Email',
  app: 'Impulse app',
  voice: 'Phone call',
}

/** A file to add: where it is stored, where it goes in the zip, and the transcript to put beside a voice note. */
export interface Att {
  key: string
  path: string
  at: Date
  transcript?: string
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

/** A placeholder for a file's line, replaced by fill() once the file is in (or not). */
const hole = (i: number) => `\u0000${i}\u0000`

interface Row {
  id: string
  channel: string
  direction: string
  kind: string
  body: string | null
  meta: unknown
  createdAt: Date
}

export class Conversation {
  readonly atts: Att[] = []
  private readonly byKey = new Map<string, number>()
  readonly use = new Map<string, ChannelUse>()
  readonly monthly: Monthly = new Map()
  readonly callMinutes = new Map<string, number>()
  /** What the person did to a message in the app: starred it, or removed it from their own view. */
  private marks = new Map<string, { starred: boolean; hidden: boolean }>()
  private readonly c: Clock
  private readonly u: User

  constructor(u: User, c: Clock) {
    this.u = u
    this.c = c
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
    const text = hideBankCodes(m.body ?? '')
    const lines: string[] = ['---', `**${this.c.stamp(m.createdAt)}** · **${who}**`, '']
    // What the person did to it, and whether it came forwarded: theirs to see, as the chat showed it.
    const mark = this.marks.get(m.id)
    const notes = [meta.forwarded ? 'Forwarded' : '', mark?.starred ? 'You starred this' : '', mark?.hidden ? 'You removed this from your chat' : ''].filter(Boolean)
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
    else if (m.kind !== 'text') lines.push(`*${inline(m.kind.replace(/_/g, ' '))}*`)
    const files = (Array.isArray(meta.attachments) ? (meta.attachments as Array<Record<string, unknown>>).map((a) => (a && typeof a === 'object' ? this.file(a, m.createdAt) : undefined)) : []).filter((x): x is string => !!x)
    if (files.length) lines.push(...(lines.at(-1) === '' ? [] : ['']), ...files)
    lines.push('')
    return lines.join('\n')
  }

  private call(k: typeof t.calls.$inferSelect): string {
    const p = (() => {
      try {
        return JSON.parse(k.purpose ?? '{}') as { purpose?: string; person?: boolean; reason?: string }
      } catch {
        return {}
      }
    })()
    const who = k.direction === 'in' ? 'You called Impulse' : p.person ? 'Impulse called you' : `Impulse called ${inline(k.peer)} for you`
    const mins = k.endedAt ? Math.max(0, Math.round((k.endedAt.getTime() - k.startedAt.getTime()) / 60_000)) : undefined
    // A call is an entry of the transcript like a message, from whoever rang: its line in italics, as Instinct
    // writes what is not a message's own words, then why, then what was said as its transcript.
    const how = k.medium === 'pstn' ? 'by phone' : `on ${CHANNEL_WORDS[k.medium] ?? inline(k.medium)}`
    const lines = ['---', `**${this.c.stamp(k.startedAt)}** · **${k.direction === 'in' ? 'You' : 'Impulse'}**`, '', `*${who} ${how}${mins !== undefined ? `, for ${mins} ${mins === 1 ? 'minute' : 'minutes'}` : ''}.*`]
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
    const calls = await orm().select().from(t.calls).where(eq(t.calls.userId, u.id)).orderBy(asc(t.calls.startedAt))
    for (const k of calls) {
      const month = this.c.month(k.startedAt)
      tally(this.monthly, month, 'calls', this.c.ymd(k.startedAt))
      if (k.endedAt) this.callMinutes.set(month, (this.callMinutes.get(month) ?? 0) + Math.max(0, k.endedAt.getTime() - k.startedAt.getTime()) / 60_000)
    }
    const marks = await orm().select({ id: t.messageState.messageId, starred: t.messageState.starredAt, hidden: t.messageState.hidden }).from(t.messageState)
      .where(and(eq(t.messageState.userId, u.id), or(isNotNull(t.messageState.starredAt), eq(t.messageState.hidden, true))))
    this.marks = new Map(marks.map((r) => [r.id, { starred: !!r.starred, hidden: r.hidden }]))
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
      out.push(`## ${g.name ? inline(g.name) : `A group chat on ${CHANNEL_WORDS[g.channel] ?? inline(g.channel)}`}`, '')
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
    return out.join('\n')
  }

  /** Messages matching `where`, oldest first, a page at a time (keyset on time and id). */
  private async *pages(where: ReturnType<typeof and>): AsyncGenerator<Row[]> {
    let after: { at: Date; id: string } | undefined
    for (;;) {
      const next = after ? or(gt(t.messages.createdAt, after.at), and(eq(t.messages.createdAt, after.at), gt(t.messages.id, after.id))) : undefined
      const rows = await orm().select({ id: t.messages.id, channel: t.messages.channel, direction: t.messages.direction, kind: t.messages.kind, body: t.messages.body, meta: t.messages.meta, createdAt: t.messages.createdAt })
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
  return text.replace(/\u0000(\d+)\u0000/g, (_all, n: string) => {
    const i = Number(n)
    const a = atts[i]!
    const name = a.path.split('/').at(-1)!
    const f = fate(i)
    // The conversation is in to-read/, so its links to the files go up a folder first.
    if (f === 'in') return `- ${fileLink(name, `../${a.path}`)}`
    return `- ${inline(name)} *(${f === 'left' ? 'left out of this export for its size' : 'no longer kept'})*`
  })
}
