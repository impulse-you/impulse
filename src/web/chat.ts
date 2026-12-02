// Chat in the Impulse app (issue #172): the whole conversation with Impulse, from every app, and a way to
// write into it. The screen asks for news every few seconds while it is on screen (a poll needs no signal
// between the server's copies, and corrects itself); an answer that has not changed costs a 304.
import { createHash } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNull, lt, notInArray, sql } from 'drizzle-orm'
import { route, json, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { orm, q } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { identities, type User } from '../db/repo.ts'
import { handleInbound } from '../gateway/inbound.ts'
import type { Inbound } from '../gateway/types.ts'
import { mediaUrl } from '../storage/media.ts'

function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

/** How many messages one page of the conversation holds. */
export const PAGE = 50

/** iMessage, RCS and SMS arrive on the same line and are stored as one: the app calls them all "Messages". */
export const channelLabel = (channel: string) => (channel === 'imessage' || channel === 'sms' ? 'messages' : channel)

export interface ChatFile { url: string; mime: string; name?: string }
/** One thing in the conversation, as the screen draws it. Fields are picked one by one: `meta` is never sent whole. */
export interface ChatItem {
  /** The message's own id, or `call:<id>` for a call. */
  id: string
  at: string
  from: 'me' | 'impulse'
  /** Where it was said: app, whatsapp, messages, telegram, email, or call. */
  channel: string
  kind: 'text' | 'voice' | 'location' | 'email' | 'call' | 'note'
  text: string
  files?: ChatFile[]
  audio?: ChatFile
  location?: { lat: number; lon: number }
  /** The message this one answers, as a quoted line. */
  reply?: { id: string; text: string; from: 'me' | 'impulse' }
  /** Reactions put on this message, by either side. */
  reactions?: Array<{ emoji: string; from: 'me' | 'impulse' }>
  email?: { subject: string; who: string }
  call?: { medium: 'phone' | 'whatsapp' | 'app'; theyCalled: boolean; seconds: number; answered: boolean; transcript: string }
  /** The picture card under a link (see web/preview.ts): undefined until it has been made, null when the page has none. */
  preview?: { url: string; title: string; site: string; image?: string } | null
  /** A link in it whose card can be asked for. */
  link?: string
}

type Row = typeof t.messages.$inferSelect
type CallRow = Pick<typeof t.calls.$inferSelect, 'id' | 'medium' | 'direction' | 'status' | 'summary' | 'startedAt' | 'endedAt' | 'purpose'>

/** A stored file as a link the page can load: our own storage is signed; a link we sent is kept; anything else (a provider's id) cannot be shown. */
export function fileLink(a: { url?: unknown; mime?: unknown; name?: unknown }): ChatFile | undefined {
  const url = typeof a.url === 'string' ? a.url : ''
  const mime = typeof a.mime === 'string' ? a.mime : 'application/octet-stream'
  const name = typeof a.name === 'string' ? a.name : undefined
  const link = url.startsWith('r2:') ? mediaUrl(url.slice(3)) : /^https:\/\//.test(url) ? url : undefined
  return link ? { url: link, mime, ...(name ? { name } : {}) } : undefined
}

/** The first web link in a text, for its card. */
export const firstLink = (text: string): string | undefined => text.match(/https?:\/\/[^\s<>"')\]]+/)?.[0]?.replace(/[.,;:!?]+$/, '')

/** A stored message as the screen draws it. Reactions and the quoted reply are added by the caller. */
export function itemOf(m: Row): ChatItem {
  const meta = (m.meta ?? {}) as Record<string, unknown>
  const base = { id: m.id, at: m.createdAt.toISOString(), from: m.direction === 'in' ? 'me' : 'impulse', channel: channelLabel(m.channel) } as const
  const body = m.body ?? ''
  if (m.kind === 'voice_note') {
    const audio = meta.audio ? fileLink(meta.audio as Record<string, unknown>) : undefined
    return { ...base, kind: 'voice', text: body.replace(/^\[voice note\]\s*/, ''), ...(audio ? { audio } : {}) }
  }
  if (m.kind === 'location') {
    const lat = Number(meta.lat), lon = Number(meta.lon)
    return { ...base, kind: 'location', text: '', ...(Number.isFinite(lat) && Number.isFinite(lon) ? { location: { lat, lon } } : {}) }
  }
  if (m.kind === 'email') {
    // "From Asha <a@x.com>: Subject\nbody" (received) or "To b@y.com: Subject\nbody" (sent).
    const [head = '', ...rest] = body.split('\n')
    const h = head.match(/^(From|To) (.*?): (.*)$/)
    const files = Array.isArray(meta.attachments) ? (meta.attachments as Array<Record<string, unknown>>).map(fileLink).filter((f): f is ChatFile => !!f) : []
    return { ...base, kind: 'email', channel: 'email', text: rest.join('\n').trim(), email: { subject: h?.[3] ?? head, who: h?.[2] ?? '' }, ...(files.length ? { files } : {}) }
  }
  if (m.kind === 'reaction') return { ...base, kind: 'note', text: `Reacted ${body}` }
  const files = Array.isArray(meta.attachments) ? (meta.attachments as Array<Record<string, unknown>>).map(fileLink).filter((f): f is ChatFile => !!f) : []
  const link = m.kind === 'text' ? firstLink(body) : undefined
  const preview = meta.preview === 'none' ? null : meta.preview && typeof meta.preview === 'object' ? previewOf(meta.preview as Record<string, unknown>) : undefined
  return { ...base, kind: 'text', text: body, ...(files.length ? { files } : {}), ...(link ? { link } : {}), ...(preview !== undefined ? { preview } : {}) }
}

function previewOf(p: Record<string, unknown>): ChatItem['preview'] {
  const url = String(p.url ?? ''), title = String(p.title ?? '')
  if (!url || !title) return null
  const image = typeof p.image === 'string' ? (p.image.startsWith('r2:') ? mediaUrl(p.image.slice(3)) : p.image) : undefined
  return { url, title, site: String(p.site ?? ''), ...(image ? { image } : {}) }
}

/** A call with Impulse as a row in the conversation. Calls Impulse made to a business are not here: it reports those in a message. */
export function callItem(c: CallRow, now = new Date()): ChatItem {
  const end = c.endedAt ?? (c.status === 'connected' ? now : c.startedAt)
  const answered = ['connected', 'ended', 'done'].includes(c.status)
  return {
    id: `call:${c.id}`,
    at: c.startedAt.toISOString(),
    from: c.direction === 'in' ? 'me' : 'impulse',
    channel: 'call',
    kind: 'call',
    text: '',
    call: { medium: c.medium === 'whatsapp' ? 'whatsapp' : c.medium === 'app' ? 'app' : 'phone', theyCalled: c.direction === 'in', seconds: answered ? Math.max(0, Math.round((end.getTime() - c.startedAt.getTime()) / 1000)) : 0, answered, transcript: (c.summary ?? '').trim() },
  }
}

/** Calls with the person themself: the ones they rang, and the ones Impulse rang them about something urgent. */
const personCall = sql`(${t.calls.direction} = 'in' or ${t.calls.purpose} like '{"person":true%')`

/**
 * One page of the conversation, oldest first: this person's own messages on every channel (not group chats,
 * not the contact card iMessage is sent once), with their calls with Impulse merged in by time. A reaction is
 * not a row of its own: it is shown on the message it was put on. `before` is the time of the oldest thing
 * already shown.
 */
export async function history(userId: string, o: { before?: Date; now?: Date } = {}): Promise<{ items: ChatItem[]; more: boolean }> {
  const now = o.now ?? new Date()
  const rows = (await orm().select().from(t.messages)
    .where(and(eq(t.messages.userId, userId), isNull(t.messages.groupId), notInArray(t.messages.kind, ['contact_card', 'reaction']), o.before ? lt(t.messages.createdAt, o.before) : undefined))
    .orderBy(desc(t.messages.createdAt)).limit(PAGE)) as Row[]
  const more = rows.length === PAGE
  const oldest = rows.at(-1)?.createdAt
  // The page covers from its oldest message up to `before` (or now). When it reaches the very first message,
  // anything older (a call before the first text) belongs to it too.
  const from = more ? oldest : undefined
  const inSpan = (col: typeof t.messages.createdAt | typeof t.calls.startedAt) => and(from ? gte(col, from) : undefined, o.before ? lt(col, o.before) : undefined)
  const ids = rows.map((r) => r.providerId).filter((p): p is string => !!p)
  const [reactions, calls] = await Promise.all([
    // Reactions on these messages, and reactions stored before their target was kept (shown as a line).
    orm().select().from(t.messages).where(and(eq(t.messages.userId, userId), isNull(t.messages.groupId), eq(t.messages.kind, 'reaction'),
      sql`(${t.messages.meta}->>'target' in (${ids.length ? sql.join(ids.map((i) => sql`${i}`), sql`, `) : sql`NULL`}) or (${t.messages.meta}->>'target' is null and ${inSpan(t.messages.createdAt) ?? sql`true`}))`)).orderBy(asc(t.messages.createdAt)) as Promise<Row[]>,
    orm().select({ id: t.calls.id, medium: t.calls.medium, direction: t.calls.direction, status: t.calls.status, summary: t.calls.summary, startedAt: t.calls.startedAt, endedAt: t.calls.endedAt, purpose: t.calls.purpose }).from(t.calls)
      .where(and(eq(t.calls.userId, userId), inArray(t.calls.medium, ['pstn', 'whatsapp', 'app']), personCall, inSpan(t.calls.startedAt))).orderBy(asc(t.calls.startedAt)),
  ])
  // The messages these answer, for the quoted line (looked up within this person's own).
  const replyIds = [...new Set(rows.map((r) => r.replyTo).filter((r): r is string => !!r))]
  const quoted = replyIds.length ? await orm().select({ id: t.messages.id, providerId: t.messages.providerId, body: t.messages.body, kind: t.messages.kind, direction: t.messages.direction }).from(t.messages).where(and(eq(t.messages.userId, userId), inArray(t.messages.providerId, replyIds))) : []
  const byPid = new Map(rows.filter((r) => r.providerId).map((r) => [r.providerId!, r]))
  const items: ChatItem[] = []
  for (const r of [...rows].reverse()) {
    const item = itemOf(r)
    const meta = (r.meta ?? {}) as Record<string, unknown>
    const on: NonNullable<ChatItem['reactions']> = []
    // Impulse's instant reaction on what the person sent.
    if (typeof meta.ack === 'string' && meta.ack) on.push({ emoji: meta.ack, from: 'impulse' })
    for (const x of reactions) if (r.providerId && (x.meta as Record<string, unknown> | null)?.target === r.providerId) on.push({ emoji: x.body ?? '', from: x.direction === 'in' ? 'me' : 'impulse' })
    // One reaction from each side: a later one replaces the earlier, as in a messenger.
    const last = new Map(on.filter((x) => x.emoji).map((x) => [x.from, x]))
    if (last.size) item.reactions = [...last.values()]
    if (r.replyTo) {
      const q = byPid.get(r.replyTo) ?? quoted.find((x) => x.providerId === r.replyTo)
      if (q) item.reply = { id: q.id, text: (q.kind === 'voice_note' ? 'Voice note' : q.kind === 'location' ? 'Location' : (q.body ?? '').replace(/^\[voice note\]\s*/, '')).slice(0, 160) || 'Photo', from: q.direction === 'in' ? 'me' : 'impulse' }
    }
    items.push(item)
  }
  for (const x of reactions) if (!(x.meta as Record<string, unknown> | null)?.target) items.push(itemOf(x))
  for (const c of calls) items.push(callItem(c, now))
  items.sort((a, b) => a.at.localeCompare(b.at))
  return { items, more }
}

/** Whether Impulse is working on something for them: a message not yet taken up, or a turn running now. */
export async function busy(userId: string, now = new Date()): Promise<boolean> {
  const [r] = await q<{ busy: boolean }>(`SELECT EXISTS (SELECT 1 FROM events WHERE user_id = $1 AND consumed_at IS NULL AND kind IN ('message', 'answer', 'reset'))
    OR EXISTS (SELECT 1 FROM jobs WHERE user_id = $1 AND kind = 'agent_turn' AND done_at IS NULL AND locked_at > $2) AS busy`, [userId, new Date(now.getTime() - 10 * 60_000)])
  return !!r?.busy
}

/** The person has Chat: their place in it exists from the first time they open it. */
export async function ensureAppIdentity(userId: string) {
  if (!(await identities.find('app', userId))) await identities.upsert(userId, 'app', userId)
}

/** The chat is on their screen now (written at most every 5 s), or was put away (null). */
export async function markSeen(userId: string, now: Date | null) {
  if (!now) return void (await orm().update(t.users).set({ appSeenAt: null }).where(eq(t.users.id, userId)))
  await orm().update(t.users).set({ appSeenAt: now }).where(and(eq(t.users.id, userId), sql`(${t.users.appSeenAt} is null or ${t.users.appSeenAt} < ${new Date(now.getTime() - 5000)})`))
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The provider id of one of this person's own messages, from the id the screen knows it by. */
async function ownProviderId(userId: string, id: unknown): Promise<string | undefined> {
  if (typeof id !== 'string' || !UUID.test(id)) return undefined
  const [m] = await orm().select({ providerId: t.messages.providerId }).from(t.messages).where(and(eq(t.messages.id, id), eq(t.messages.userId, userId), isNull(t.messages.groupId)))
  return m?.providerId ?? undefined
}

route('GET', '/api/chat', async (req, res, ctx) => {
  const u = me(ctx)
  const before = ctx.url.searchParams.get('before')
  const at = before ? new Date(before) : undefined
  if (at && Number.isNaN(at.getTime())) throw new AuthError('Bad request.')
  await ensureAppIdentity(u.id)
  // Asking is being here: the chat is open, so messages appear in it with no notification.
  await markSeen(u.id, new Date())
  const page = await history(u.id, at ? { before: at } : {})
  const body = { ...page, ...(at ? {} : { busy: await busy(u.id) }) }
  const tag = `"${createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 22)}"`
  if (req.headers['if-none-match'] === tag) return void res.writeHead(304, { etag: tag, 'cache-control': 'no-store' }).end()
  json(res, 200, body, { etag: tag })
})

/** The person writes in the app. `id` is made on their device, so a retry is the same message, stored once. */
route('POST', '/api/chat/send', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { id?: unknown; text?: unknown; replyTo?: unknown }
  if (typeof b.id !== 'string' || !UUID.test(b.id)) throw new AuthError('Bad request.')
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, 4000) : ''
  if (!text) throw new AuthError('Write something first.')
  await ensureAppIdentity(u.id)
  const replyTo = b.replyTo ? await ownProviderId(u.id, b.replyTo) : undefined
  const e: Inbound = { id: `${u.id}:${b.id.toLowerCase()}`, channel: 'app', from: u.id, threadId: u.id, at: new Date(), kind: 'text', text, ...(replyTo ? { replyTo } : {}) }
  await markSeen(u.id, new Date())
  const r = await handleInbound(e)
  json(res, 200, { ok: true, action: r.action })
})

/** The app was put away: from now on a message there needs a notification (or goes to their other app). */
route('POST', '/api/chat/away', async (_req, res, ctx) => {
  await markSeen(me(ctx).id, null)
  json(res, 200, { ok: true })
})
