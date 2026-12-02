// Chat in the Impulse app (issue #172): the whole conversation with Impulse, from every app, and a way to
// write into it. The screen asks for news every few seconds while it is on screen (a poll needs no signal
// between the server's copies, and corrects itself); an answer that has not changed costs a 304.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNull, lt, notInArray, sql, type SQL } from 'drizzle-orm'
import { route, json, readBytes, RAW_BODY, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { orm, q } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { identities, users, type User } from '../db/repo.ts'
import { handleInbound } from '../gateway/inbound.ts'
import type { Attachment, Inbound } from '../gateway/types.ts'
import { mediaUrl } from '../storage/media.ts'
import { getObject, putObject } from '../storage/r2.ts'
import { isAdmin } from '../admins.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { config } from '../config.ts'

function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

/** How many messages one page of the conversation holds. */
export const PAGE = 50

/** iMessage, RCS and SMS arrive on the same line and are stored as one: the app calls them all "Messages". */
export const channelLabel = (channel: string) => (channel === 'imessage' || channel === 'sms' ? 'messages' : channel)

export interface ChatFile { url: string; mime: string; name?: string; size?: number; /** A voice note's shape (up to 64 bars, 0 to 100) and length in seconds, when it was recorded in the app. */ waveform?: number[]; seconds?: number }
/** One thing in the conversation, as the screen draws it. Fields are picked one by one: `meta` is never sent whole. */
export interface ChatItem {
  /** The message's own id, or `call:<id>` for a call. */
  id: string
  /** The id the person's device gave a message it sent, so its copy on screen is replaced by this one. */
  cid?: string
  at: string
  /** 'me', 'impulse', or in a group the id of the member who wrote it. */
  from: string
  /** Where it was said: app, whatsapp, messages, telegram, email, or call. */
  channel: string
  kind: 'text' | 'voice' | 'location' | 'email' | 'call' | 'note'
  text: string
  files?: ChatFile[]
  audio?: ChatFile
  location?: { lat: number; lon: number }
  /** The message this one answers, as a quoted line. */
  reply?: { id: string; text: string; from: string }
  /** Reactions put on this message, by either side. */
  reactions?: Array<{ emoji: string; from: string }>
  email?: { subject: string; who: string }
  call?: { medium: 'phone' | 'whatsapp' | 'app'; theyCalled: boolean; seconds: number; answered: boolean; transcript: string }
  /** The picture card under a link (see web/preview.ts): undefined until it has been made, null when the page has none. */
  preview?: { url: string; title: string; site: string; image?: string; description?: string } | null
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
  const size = typeof (a as { size?: unknown }).size === 'number' ? (a as { size: number }).size : undefined
  const link = url.startsWith('r2:') ? mediaUrl(url.slice(3)) : /^https:\/\//.test(url) ? url : undefined
  return link ? { url: link, mime, ...(name ? { name } : {}), ...(size ? { size } : {}) } : undefined
}

/** The first web link in a text, for its card. */
export const firstLink = (text: string): string | undefined => text.match(/https?:\/\/[^\s<>"')\]]+/)?.[0]?.replace(/[.,;:!?]+$/, '')

/** A stored message as the screen draws it. Reactions and the quoted reply are added by the caller. */
export function itemOf(m: Row, viewer?: string): ChatItem {
  const meta = (m.meta ?? {}) as Record<string, unknown>
  // In a group, who wrote it: the viewer is "me", anyone else is named by their id.
  const from = m.direction === 'out' ? 'impulse' : !viewer ? 'me' : String(meta.from ?? meta.userId ?? '') === viewer ? 'me' : String(meta.from ?? meta.userId ?? 'someone')
  const cid = m.channel === 'app' && m.direction === 'in' && m.providerId?.includes(':') ? m.providerId.split(':')[1] : undefined
  const base = { id: m.id, at: m.createdAt.toISOString(), from, channel: channelLabel(m.channel), ...(cid ? { cid } : {}) }
  const body = m.body ?? ''
  if (m.kind === 'voice_note') {
    const kept = (meta.audio ?? {}) as { waveform?: unknown; seconds?: unknown }
    const link = meta.audio ? fileLink(meta.audio as Record<string, unknown>) : undefined
    const waveform = Array.isArray(kept.waveform) && kept.waveform.every((n) => typeof n === 'number') ? (kept.waveform as number[]).slice(0, 64) : undefined
    const audio = link ? { ...link, ...(waveform?.length ? { waveform } : {}), ...(typeof kept.seconds === 'number' ? { seconds: kept.seconds } : {}) } : undefined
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
  if (m.kind === 'reaction') return { ...base, kind: 'note', text: body ? `${from === 'me' ? 'You' : 'Impulse'} reacted ${body}` : 'Reaction removed' }
  if (m.kind === 'member_joined') return { ...base, kind: 'note', text: body }
  if (m.kind === 'member_agent') return { ...base, kind: 'text', text: body, from: 'impulse' }
  const files = Array.isArray(meta.attachments) ? (meta.attachments as Array<Record<string, unknown>>).map(fileLink).filter((f): f is ChatFile => !!f) : []
  const link = m.kind === 'text' ? firstLink(body) : undefined
  const preview = meta.preview === 'none' ? null : meta.preview && typeof meta.preview === 'object' ? previewOf(meta.preview as Record<string, unknown>) : undefined
  return { ...base, kind: 'text', text: body, ...(files.length ? { files } : {}), ...(link ? { link } : {}), ...(preview !== undefined ? { preview } : {}) }
}

function previewOf(p: Record<string, unknown>): ChatItem['preview'] {
  const url = String(p.url ?? ''), title = String(p.title ?? '')
  if (!url || !title) return null
  const image = typeof p.image === 'string' ? (p.image.startsWith('r2:') ? mediaUrl(p.image.slice(3)) : p.image) : undefined
  return { url, title, site: String(p.site ?? ''), ...(image ? { image } : {}), ...(typeof p.description === 'string' && p.description ? { description: p.description } : {}) }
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
 * already shown. With `group`, the page is that app group's chat instead, seen by `userId`.
 */
export async function history(userId: string, o: { before?: Date; now?: Date; group?: string } = {}): Promise<{ items: ChatItem[]; more: boolean }> {
  const now = o.now ?? new Date()
  const scope: SQL = o.group ? eq(t.messages.groupId, o.group) : and(eq(t.messages.userId, userId), isNull(t.messages.groupId))!
  const viewer = o.group ? userId : undefined
  const rows = (await orm().select().from(t.messages)
    .where(and(scope, notInArray(t.messages.kind, ['contact_card', 'reaction']), o.before ? lt(t.messages.createdAt, o.before) : undefined))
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
    orm().select().from(t.messages).where(and(scope, eq(t.messages.kind, 'reaction'),
      sql`(${t.messages.meta}->>'target' in (${ids.length ? sql.join(ids.map((i) => sql`${i}`), sql`, `) : sql`NULL`}) or (${t.messages.meta}->>'target' is null and ${inSpan(t.messages.createdAt) ?? sql`true`}))`)).orderBy(asc(t.messages.createdAt)) as Promise<Row[]>,
    o.group ? Promise.resolve([] as CallRow[]) : orm().select({ id: t.calls.id, medium: t.calls.medium, direction: t.calls.direction, status: t.calls.status, summary: t.calls.summary, startedAt: t.calls.startedAt, endedAt: t.calls.endedAt, purpose: t.calls.purpose }).from(t.calls)
      .where(and(eq(t.calls.userId, userId), inArray(t.calls.medium, ['pstn', 'whatsapp', 'app']), personCall, inSpan(t.calls.startedAt))).orderBy(asc(t.calls.startedAt)),
  ])
  // The messages these answer, for the quoted line (looked up within this conversation only).
  const replyIds = [...new Set(rows.map((r) => r.replyTo).filter((r): r is string => !!r))]
  const quoted = replyIds.length ? ((await orm().select().from(t.messages).where(and(scope, inArray(t.messages.providerId, replyIds)))) as Row[]) : []
  const byPid = new Map(rows.filter((r) => r.providerId).map((r) => [r.providerId!, r]))
  const items: ChatItem[] = []
  for (const r of [...rows].reverse()) {
    const item = itemOf(r, viewer)
    const meta = (r.meta ?? {}) as Record<string, unknown>
    const on: Array<{ emoji: string; from: string }> = []
    // Impulse's instant reaction on what the person sent.
    if (typeof meta.ack === 'string' && meta.ack) on.push({ emoji: meta.ack, from: 'impulse' })
    for (const x of reactions) if (r.providerId && (x.meta as Record<string, unknown> | null)?.target === r.providerId) on.push({ emoji: x.body ?? '', from: itemOf(x, viewer).from })
    // One reaction from each person: a later one replaces the earlier, and an empty one takes it away.
    const last = new Map(on.map((x) => [x.from, x]))
    const shown = [...last.values()].filter((x) => x.emoji)
    if (shown.length) item.reactions = shown
    if (r.replyTo) {
      const q = byPid.get(r.replyTo) ?? quoted.find((x) => x.providerId === r.replyTo)
      if (q) item.reply = { id: q.id, text: (q.kind === 'voice_note' ? 'Voice note' : q.kind === 'location' ? 'Location' : (q.body ?? '').replace(/^\[voice note\]\s*/, '')).slice(0, 160) || 'Photo', from: itemOf(q, viewer).from }
    }
    items.push(item)
  }
  for (const x of reactions) if (!(x.meta as Record<string, unknown> | null)?.target) items.push(itemOf(x, viewer))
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

/** Whether the group's Impulse is working on a reply. */
async function groupBusy(groupId: string): Promise<boolean> {
  const [r] = await q<{ busy: boolean }>(`SELECT EXISTS (SELECT 1 FROM jobs WHERE kind = 'group_turn' AND done_at IS NULL AND payload->>'groupId' = $1) AS busy`, [groupId])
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

// ---- Group chats in the app (part 6) -----------------------------------------------------------------------

export type AppGroup = typeof t.groups.$inferSelect

/** An app group this person is in, by its id. Anyone else gets nothing, as if it did not exist. */
export async function memberGroup(userId: string, id: unknown): Promise<AppGroup | undefined> {
  if (typeof id !== 'string' || !UUID.test(id)) return undefined
  const [g] = await orm().select({ g: t.groups }).from(t.groups).innerJoin(t.groupMembers, eq(t.groupMembers.groupId, t.groups.id))
    .where(and(eq(t.groups.id, id), eq(t.groups.channel, 'app'), eq(t.groupMembers.userId, userId)))
  return g?.g
}

/** The members of an app group, with the names the chat shows. */
export async function groupMembersOf(groupId: string): Promise<Array<{ id: string; name: string }>> {
  const rows = await orm().select({ id: t.users.id, name: t.users.name, phone: t.users.phone }).from(t.groupMembers).innerJoin(t.users, eq(t.users.id, t.groupMembers.userId)).where(eq(t.groupMembers.groupId, groupId))
  return rows.map((r) => ({ id: r.id, name: r.name?.split(' ')[0] ?? r.phone.slice(-4) }))
}

/** A new group's invite code: also its address on the app channel. */
const inviteCode = () => `g_${randomBytes(12).toString('base64url')}`
export const inviteLink = (code: string) => `${config.publicUrl.replace(/\/$/, '')}/chat/join/${code}`

export async function createGroup(u: User, name: string): Promise<AppGroup> {
  const [g] = await orm().insert(t.groups).values({ channel: 'app', externalId: inviteCode(), name, notes: '(new group: introduce yourself briefly once someone writes)' }).returning()
  await orm().insert(t.groupMembers).values({ groupId: g!.id, externalId: u.id, userId: u.id })
  await orm().insert(t.messages).values({ groupId: g!.id, channel: 'app', direction: 'in', kind: 'member_joined', body: `${u.name?.split(' ')[0] ?? 'Someone'} created the group "${name}"`, meta: { from: u.id } })
  return g!
}

export async function joinGroup(u: User, code: string): Promise<AppGroup | undefined> {
  if (!/^g_[A-Za-z0-9_-]{10,30}$/.test(code)) return undefined
  const [g] = await orm().select().from(t.groups).where(and(eq(t.groups.channel, 'app'), eq(t.groups.externalId, code)))
  if (!g) return undefined
  const added = await orm().insert(t.groupMembers).values({ groupId: g.id, externalId: u.id, userId: u.id }).onConflictDoNothing().returning()
  if (added.length) {
    // Replies a member's own Impulse was asked for before now wait for their owner's yes again (R11.6).
    await orm().update(t.groups).set({ lastJoinAt: new Date() }).where(eq(t.groups.id, g.id))
    await orm().insert(t.messages).values({ groupId: g.id, channel: 'app', direction: 'in', kind: 'member_joined', body: `${u.name?.split(' ')[0] ?? 'Someone'} joined`, meta: { from: u.id } })
  }
  return g
}

/** Everyone in an app group who should hear about a new message, but the one who wrote it. */
export async function alertGroup(g: AppGroup, writer: string | undefined, text: string) {
  const { notify } = await import('./push.ts')
  const { appOpen } = await import('../gateway/adapters/app.ts')
  const members = await groupMembersOf(g.id)
  const name = members.find((m) => m.id === writer)?.name
  for (const m of members) {
    if (m.id === writer || (await appOpen(m.id))) continue
    await notify(m.id, { title: g.name ?? 'Group', body: name ? `${name}: ${text}` : text, tag: g.id, url: `/chat/${g.id}` }).catch(() => 0)
  }
}

// ---- The routes ---------------------------------------------------------------------------------------------

/** The provider id of one of this person's own messages (or one in their group), from the id the screen knows it by. */
async function ownProviderId(userId: string, id: unknown, group?: string): Promise<string | undefined> {
  if (typeof id !== 'string' || !UUID.test(id)) return undefined
  const scope = group ? eq(t.messages.groupId, group) : and(eq(t.messages.userId, userId), isNull(t.messages.groupId))
  const [m] = await orm().select({ providerId: t.messages.providerId }).from(t.messages).where(and(eq(t.messages.id, id), scope))
  return m?.providerId ?? undefined
}

/** The thread a request names: the person's own chat with Impulse, or an app group they are in. */
async function threadOf(u: User, thread: unknown): Promise<AppGroup | undefined> {
  if (thread === undefined || thread === null || thread === '' || thread === 'impulse') return undefined
  const g = await memberGroup(u.id, thread)
  if (!g) throw new AuthError('Not found.', 404)
  return g
}

route('GET', '/api/chat', async (req, res, ctx) => {
  const u = me(ctx)
  const before = ctx.url.searchParams.get('before')
  const at = before ? new Date(before) : undefined
  if (at && Number.isNaN(at.getTime())) throw new AuthError('Bad request.')
  const g = await threadOf(u, ctx.url.searchParams.get('thread'))
  await ensureAppIdentity(u.id)
  // Asking is being here: the chat is open, so messages appear in it with no notification.
  await markSeen(u.id, new Date())
  const page = await history(u.id, { ...(at ? { before: at } : {}), ...(g ? { group: g.id } : {}) })
  const info = g ? { title: g.name ?? 'Group', isGroup: true, members: await groupMembersOf(g.id), invite: inviteLink(g.externalId) } : undefined
  const body = { ...page, ...(at ? {} : { busy: g ? await groupBusy(g.id) : await busy(u.id) }), ...(info ? { info } : {}) }
  const tag = `"${createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 22)}"`
  if (req.headers['if-none-match'] === tag) return void res.writeHead(304, { etag: tag, 'cache-control': 'no-store' }).end()
  json(res, 200, body, { etag: tag })
})

/** A file the person stored with /api/chat/upload: only keys in their own folder are taken. */
function ownFile(userId: string, f: unknown): Attachment | undefined {
  const x = f as { key?: unknown; mime?: unknown; name?: unknown; size?: unknown } | null
  if (!x || typeof x.key !== 'string' || !new RegExp(`^inbound/${userId}/[0-9a-f-]{36}\\.[a-z0-9]{1,5}$`).test(x.key)) return undefined
  const mime = typeof x.mime === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(x.mime) ? x.mime : 'application/octet-stream'
  const name = typeof x.name === 'string' ? x.name.replace(/[\r\n"\\/]/g, ' ').slice(0, 120) : undefined
  const size = typeof x.size === 'number' && Number.isFinite(x.size) ? Math.max(0, Math.round(x.size)) : undefined
  return { url: `r2:${x.key}`, mime, ...(name ? { name } : {}), ...(size ? { size } : {}) } as Attachment
}

/** The person writes in the app. `id` is made on their device, so a retry is the same message, stored once. */
route('POST', '/api/chat/send', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { id?: unknown; text?: unknown; replyTo?: unknown; files?: unknown; voice?: unknown; location?: unknown; thread?: unknown }
  if (typeof b.id !== 'string' || !UUID.test(b.id)) throw new AuthError('Bad request.')
  const g = await threadOf(u, b.thread)
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, 4000) : ''
  const files = Array.isArray(b.files) ? b.files.slice(0, 10).map((f) => ownFile(u.id, f)) : []
  if (files.some((f) => !f)) throw new AuthError('That file could not be found. Try attaching it again.')
  const voice = b.voice ? ownFile(u.id, b.voice) : undefined
  if (b.voice && !voice) throw new AuthError('That voice note could not be found. Record it again.')
  // The note's shape and length, measured on the device while it was recorded, so its bubble draws the real waveform.
  if (voice) {
    const v = b.voice as { waveform?: unknown; seconds?: unknown }
    const bars = Array.isArray(v.waveform) ? v.waveform.slice(0, 64).map((n) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)))) : []
    Object.assign(voice, bars.length ? { waveform: bars } : {}, typeof v.seconds === 'number' && Number.isFinite(v.seconds) ? { seconds: Math.max(0, Math.min(3600, Math.round(v.seconds))) } : {})
  }
  const loc = b.location as { lat?: unknown; lon?: unknown } | undefined
  const location = loc && typeof loc.lat === 'number' && typeof loc.lon === 'number' && Math.abs(loc.lat) <= 90 && Math.abs(loc.lon) <= 180 ? { lat: loc.lat, lon: loc.lon } : undefined
  if (!text && !files.length && !voice && !location) throw new AuthError('Write something first.')
  await ensureAppIdentity(u.id)
  const replyTo = b.replyTo ? await ownProviderId(u.id, b.replyTo, g?.id) : undefined
  const base = { id: `${u.id}:${b.id.toLowerCase()}`, channel: 'app' as const, from: u.id, threadId: g ? g.externalId : u.id, at: new Date(), ...(g ? { groupId: g.externalId } : {}) }
  const e: Inbound = voice
    ? { ...base, kind: 'voice_note', audio: voice, ...(replyTo ? { replyTo } : {}) }
    : location
      ? { ...base, kind: 'location', lat: location.lat, lon: location.lon }
      : { ...base, kind: 'text', text, ...(files.length ? { attachments: files as Attachment[] } : {}), ...(replyTo ? { replyTo } : {}) }
  await markSeen(u.id, new Date())
  const r = await handleInbound(e)
  if (g && r.action === 'group') await alertGroup(g, u.id, voice ? 'Voice note' : location ? 'Location' : text || (files.length > 1 ? `${files.length} files` : /^image\//.test(files[0]?.mime ?? '') ? 'Photo' : 'File'))
  json(res, 200, { ok: true, action: r.action })
})

/** A reaction from the person on a message in the chat (an empty one takes theirs away). */
route('POST', '/api/chat/react', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { id?: unknown; emoji?: unknown; thread?: unknown }
  const g = await threadOf(u, b.thread)
  const emoji = typeof b.emoji === 'string' ? b.emoji.trim() : ''
  if (emoji.length > 16 || /[\w<>]/.test(emoji)) throw new AuthError('Bad request.')
  const target = await ownProviderId(u.id, b.id, g?.id)
  if (!target) throw new AuthError('That message cannot take a reaction.')
  await ensureAppIdentity(u.id)
  // Taking a reaction away is only remembered: there is nothing for Impulse to act on.
  if (!emoji) {
    await orm().insert(t.messages).values({ userId: g ? null : u.id, groupId: g?.id ?? null, channel: 'app', direction: 'in', kind: 'reaction', body: '', providerId: `${u.id}:${randomUUID()}`, meta: { target, from: u.id } })
    return json(res, 200, { ok: true })
  }
  const e: Inbound = { id: `${u.id}:${randomUUID()}`, channel: 'app', from: u.id, threadId: g ? g.externalId : u.id, at: new Date(), kind: 'reaction', emoji, target, ...(g ? { groupId: g.externalId } : {}) }
  const r = await handleInbound(e)
  json(res, 200, { ok: true, action: r.action })
})

/** The app was put away: from now on a message there needs a notification (or goes to their other app). */
route('POST', '/api/chat/away', async (_req, res, ctx) => {
  await markSeen(me(ctx).id, null)
  json(res, 200, { ok: true })
})

/** File extensions by type, for the stored name. Anything else keeps the extension it came with, if plain. */
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'application/pdf': 'pdf', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/webm': 'webm', 'audio/wav': 'wav', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'text/csv': 'csv', 'text/plain': 'txt' }

/**
 * A file put in the chat, its bytes as the body. The person is known before a byte is read (the server reads
 * no body for this route), the size is held to the ceiling every channel has, and it is stored in their own
 * folder; the message that names it is sent next.
 */
RAW_BODY.add('/api/chat/upload')
route('POST', '/api/chat/upload', async (req, res, ctx) => {
  const u = me(ctx)
  if (!(await allow(`upload:${u.id}`, 300, windows.DAY))) throw new AuthError('Too many files today. Try again tomorrow.', 429)
  const data = await readBytes(req, ceilings.attachmentMb() * 1024 * 1024).catch((e) => {
    throw e instanceof AuthError && e.status === 413 ? new AuthError(`Files can be up to ${ceilings.attachmentMb()} MB.`, 413) : e
  })
  if (!data.length) throw new AuthError('That file is empty.')
  const mime = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : 'application/octet-stream'
  const name = decodeURIComponent(String(req.headers['x-file-name'] ?? '')).slice(0, 200)
  const own = name.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toLowerCase()
  const key = `inbound/${u.id}/${randomUUID()}.${EXT[type] ?? own ?? 'bin'}`
  await putObject(key, data, type)
  json(res, 200, { key, url: mediaUrl(key) })
})

/** The chats on the list: Impulse first, then the person's app groups, each with its last message. */
route('GET', '/api/chats', async (_req, res, ctx) => {
  const u = me(ctx)
  const lastOf = async (scope: SQL, viewer?: string) => {
    const [m] = (await orm().select().from(t.messages).where(and(scope, notInArray(t.messages.kind, ['contact_card', 'reaction']))).orderBy(desc(t.messages.createdAt)).limit(1)) as Row[]
    if (!m) return undefined
    const i = itemOf(m, viewer)
    const text = i.kind === 'voice' ? '🎤 Voice note' : i.kind === 'location' ? '📍 Location' : i.kind === 'email' ? `✉️ ${i.email?.subject ?? 'Email'}` : i.text || (i.files?.length ? (/^image\//.test(i.files[0]!.mime) ? '📷 Photo' : '📄 Document') : '')
    return { text: text.slice(0, 120), at: i.at, from: i.from }
  }
  const groups = await orm().select({ g: t.groups }).from(t.groupMembers).innerJoin(t.groups, eq(t.groups.id, t.groupMembers.groupId)).where(and(eq(t.groupMembers.userId, u.id), eq(t.groups.channel, 'app')))
  const chats = [
    { id: 'impulse', name: 'Impulse', isGroup: false, last: await lastOf(and(eq(t.messages.userId, u.id), isNull(t.messages.groupId))!) },
    ...(await Promise.all(groups.map(async ({ g }) => ({ id: g.id, name: g.name ?? 'Group', isGroup: true, last: await lastOf(eq(t.messages.groupId, g.id), u.id) })))),
  ]
  chats.sort((a, b) => (a.id === 'impulse' ? -1 : b.id === 'impulse' ? 1 : (b.last?.at ?? '').localeCompare(a.last?.at ?? '')))
  json(res, 200, { chats })
})

route('POST', '/api/chat/groups', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { name?: unknown }
  const name = typeof b.name === 'string' ? b.name.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
  if (!name) throw new AuthError('Give the group a name.')
  if (!(await allow(`groups:${u.id}`, 20, windows.DAY))) throw new AuthError('Too many new groups today.', 429)
  const g = await createGroup(u, name)
  json(res, 200, { id: g.id, invite: inviteLink(g.externalId) })
})

route('POST', '/api/chat/join', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { code?: unknown }
  if (!(await allow(`join:${u.id}`, 50, windows.DAY))) throw new AuthError('Too many tries today.', 429)
  const g = typeof b.code === 'string' ? await joinGroup(u, b.code) : undefined
  if (!g) throw new AuthError('This invite link is not valid.', 404)
  await ensureAppIdentity(u.id)
  json(res, 200, { id: g.id, name: g.name ?? 'Group' })
})

/**
 * A map tile for a location bubble. The server fetches it from OpenStreetMap once and keeps it, so a phone
 * showing a shared location never contacts the map provider itself (which would tell it where the person
 * is looking). Only the two zoom levels the chat draws are served.
 */
route('GET', '/api/chat/tile/:z/:x/:y', async (_req, res, ctx) => {
  const u = me(ctx)
  const [z, x, y] = [ctx.params.z, ctx.params.x, ctx.params.y].map((n) => (/^\d{1,7}$/.test(n ?? '') ? Number(n) : -1)) as [number, number, number]
  if ((z !== 15 && z !== 16) || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw new AuthError('Bad request.')
  const key = `tiles/${z}/${x}/${y}.png`
  const headers = { 'cache-control': 'private, max-age=2592000, immutable' }
  const kept = await getObject(key).catch(() => undefined)
  if (kept) return void res.writeHead(200, { 'content-type': 'image/png', ...headers }).end(Buffer.from(kept.data))
  if (!(await allow(`tiles:${u.id}`, 400, windows.DAY))) throw new AuthError('Too many maps today.', 429)
  const r = await fetch(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`, { headers: { 'user-agent': 'Impulse/1.0 (+https://impulse.you)' }, signal: AbortSignal.timeout(8000) })
  if (!r.ok || !/^image\/png/.test(r.headers.get('content-type') ?? '')) throw new AuthError('The map is not available right now.', 502)
  const data = Buffer.from(await r.arrayBuffer())
  if (data.length > 512 * 1024) throw new AuthError('The map is not available right now.', 502)
  await putObject(key, data, 'image/png').catch(() => {})
  res.writeHead(200, { 'content-type': 'image/png', ...headers }).end(data)
})

/**
 * What the owner's own phone reports while the keyboard opens and closes in Chat (the visible area's height
 * and pan, over time), written to the log. No two phones animate the keyboard alike and none can be watched
 * from here; this is how its handling is tuned. Owners only; nothing about the conversation is in it.
 */
route('POST', '/api/chat/diag', async (req, res, ctx) => {
  const u = me(ctx)
  if (!isAdmin(u.phone)) throw new AuthError('Not found.', 404)
  const b = JSON.parse(ctx.raw.slice(0, 20_000) || '{}') as Record<string, unknown>
  console.log(`[chat-diag] ${JSON.stringify({ ua: String(req.headers['user-agent'] ?? '').slice(0, 160), ...b }).slice(0, 8000)}`)
  json(res, 200, { ok: true })
})
