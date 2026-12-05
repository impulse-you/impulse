// Chat in the Impulse app (issue #172): the whole conversation with Impulse, from every app, and a way to
// write into it. The screen asks for news every few seconds while it is on screen (a poll needs no signal
// between the server's copies, and corrects itself); an answer that has not changed costs a 304.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNull, lt, notInArray, sql, type SQL } from 'drizzle-orm'
import { route, json, RAW_BODY, type Ctx } from '../server.ts'
import { Readable } from 'node:stream'
import { AuthError } from './auth.ts'
import { orm, q } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { identities, type User } from '../db/repo.ts'
import { handleInbound } from '../gateway/inbound.ts'
import type { Attachment, Inbound } from '../gateway/types.ts'
import { mediaUrl, verifyMedia } from '../storage/media.ts'
import { getObject, putObject, putStream } from '../storage/r2.ts'
import { isAdmin } from '../admins.ts'
import { allow, ceilings, takeSlot, used, windows } from '../safety/limits.ts'
import { hide, IMPULSE, isMuted, markRead, messageStates, setStar, setState, statesOf, unreadIn, unreadTotal } from './chatstate.ts'
import { config } from '../config.ts'

function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

/**
 * The same, for what costs Impulse something to do (keeping a file, fetching a map or a page, starting a group):
 * only for someone whose account is open. A person still on the waitlist can sign in, and so could ask for these.
 */
function open(ctx: Ctx): User {
  const u = me(ctx)
  if (u.status !== 'active') throw new AuthError('This opens when your spot on the waitlist does.', 403)
  return u
}

/**
 * One more message, reaction or forward from this person, counted by the minute. A person sends a handful; past the
 * ceiling it is a script, and in a group each one reaches every member's phone.
 */
async function sendAllowed(userId: string): Promise<void> {
  if (!(await allow(`chat:send:${userId}`, ceilings.chatSendsPerMinute(), 60_000))) throw new AuthError('You are sending very fast. Wait a moment and try again.', 429)
}

/** How many app groups this person is in. */
async function groupsOf(userId: string): Promise<number> {
  const [r] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM group_members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = $1 AND g.channel = 'app'`, [userId])
  return r?.n ?? 0
}

/** How many messages one page of the conversation holds. */
export const PAGE = 50

/** iMessage, RCS and SMS arrive on the same line and are stored as one: the app calls them all "Messages". */
export const channelLabel = (channel: string) => (channel === 'imessage' || channel === 'sms' ? 'messages' : channel)

export interface ChatFile { url: string; mime: string; name?: string; size?: number; /** A picture's or video's size in pixels and a tiny blurred preview. */ w?: number; h?: number; thumb?: string; /** Sent through Document: shown as a file even when it is a picture. */ doc?: boolean; /** A voice note's shape (up to 64 bars, 0 to 100) and length in seconds, when it was recorded in the app. */ waveform?: number[]; seconds?: number; /** A video's first frame, as a picture. */ poster?: string }
/** The card under a link (see web/preview.ts), as kept on its message and, its pictures signed, as the screen draws it. */
export interface Preview { url: string; title: string; site: string; image?: string; description?: string; /** The site's icon, kept in our storage (r2:). */ icon?: string }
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
  location?: { lat: number; lon: number; label?: string; address?: string }
  /** This person starred it; it was passed on from another chat. */
  starred?: boolean
  forwarded?: boolean
  /** The message this one answers, as a quoted line. */
  reply?: { id: string; text: string; from: string }
  /** Reactions put on this message, by either side. */
  reactions?: Array<{ emoji: string; from: string }>
  email?: { subject: string; who: string }
  call?: { medium: 'phone' | 'whatsapp' | 'app'; theyCalled: boolean; seconds: number; answered: boolean; transcript: string }
  /** The picture card under a link (see web/preview.ts): undefined until it has been made, null when the page has none. */
  preview?: Preview | null
  /** A link in it whose card can be asked for. */
  link?: string
}

type Row = typeof t.messages.$inferSelect
type CallRow = Pick<typeof t.calls.$inferSelect, 'id' | 'medium' | 'direction' | 'status' | 'summary' | 'startedAt' | 'endedAt' | 'purpose'>

/** A tiny blurred preview kept with a picture: a JPEG of about a kilobyte, as a data address. */
const THUMB = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]{20,2800}$/

/** A stored file as a link the page can load: our own storage is signed; a link we sent is kept; anything else (a provider's id) cannot be shown. */
export function fileLink(a: { url?: unknown; mime?: unknown; name?: unknown }): ChatFile | undefined {
  const url = typeof a.url === 'string' ? a.url : ''
  const mime = typeof a.mime === 'string' ? a.mime : 'application/octet-stream'
  const name = typeof a.name === 'string' ? a.name : undefined
  const size = typeof (a as { size?: unknown }).size === 'number' ? (a as { size: number }).size : undefined
  const link = url.startsWith('r2:') ? mediaUrl(url.slice(3)) : /^https:\/\//.test(url) ? url : undefined
  const x = a as { w?: unknown; h?: unknown; thumb?: unknown }
  const shape = typeof x.w === 'number' && typeof x.h === 'number' && x.w > 0 && x.h > 0 ? { w: x.w, h: x.h } : {}
  const thumb = typeof x.thumb === 'string' && THUMB.test(x.thumb) ? { thumb: x.thumb } : {}
  const doc = (a as { doc?: unknown }).doc === true ? { doc: true } : {}
  const seconds = typeof (a as { seconds?: unknown }).seconds === 'number' ? { seconds: (a as { seconds: number }).seconds } : {}
  const p = (a as { poster?: unknown }).poster
  const poster = typeof p === 'string' && p.startsWith('r2:') ? { poster: mediaUrl(p.slice(3)) } : {}
  return link ? { url: link, mime, ...(name ? { name } : {}), ...(size ? { size } : {}), ...shape, ...thumb, ...doc, ...seconds, ...poster } : undefined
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
    const label = typeof meta.label === 'string' && meta.label ? { label: meta.label } : {}
    const address = typeof meta.address === 'string' && meta.address ? { address: meta.address } : {}
    return { ...base, kind: 'location', text: '', ...(Number.isFinite(lat) && Number.isFinite(lon) ? { location: { lat, lon, ...label, ...address } } : {}), ...(meta.forwarded ? { forwarded: true } : {}) }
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
  return { ...base, kind: 'text', text: body, ...(files.length ? { files } : {}), ...(link ? { link } : {}), ...(preview !== undefined ? { preview } : {}), ...(meta.forwarded ? { forwarded: true } : {}) }
}

function previewOf(p: Record<string, unknown>): ChatItem['preview'] {
  const url = String(p.url ?? ''), title = String(p.title ?? '')
  if (!url || !title) return null
  const image = typeof p.image === 'string' ? (p.image.startsWith('r2:') ? mediaUrl(p.image.slice(3)) : p.image) : undefined
  // Only an icon in our storage is shown: a reader's phone never asks the linked site for anything.
  const icon = typeof p.icon === 'string' && p.icon.startsWith('r2:') ? mediaUrl(p.icon.slice(3)) : undefined
  return { url, title, site: String(p.site ?? ''), ...(image ? { image } : {}), ...(icon ? { icon } : {}), ...(typeof p.description === 'string' && p.description ? { description: p.description } : {}) }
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
    // Reactions on these messages, and reactions stored without their target (put on the message they answered).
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
  // A reaction stored without the message it was on (some come that way from WhatsApp) is never a line of its
  // own, which WhatsApp never shows: it goes on the message it answered, the latest one from the other side
  // sent before it.
  for (const x of reactions) {
    if ((x.meta as Record<string, unknown> | null)?.target) continue
    const who = itemOf(x, viewer).from
    const at = x.createdAt.toISOString()
    const on = [...items].reverse().find((i) => i.at <= at && i.from !== who && i.kind !== 'note' && i.kind !== 'call')
    // A placement worked out this way never replaces a reaction known to be on that message.
    if (!on || on.reactions?.some((r) => r.from === who)) continue
    const others = on.reactions ?? []
    on.reactions = x.body ? [...others, { emoji: x.body, from: who }] : others
    if (!on.reactions.length) delete on.reactions
  }
  // What this person deleted from their own view is left out; what they starred is marked.
  const mine = await messageStates(userId, items.map((i) => i.id))
  const kept = items.filter((i) => !mine.get(i.id)?.hidden)
  for (const i of kept) if (mine.get(i.id)?.starred) i.starred = true
  for (const c of calls) kept.push(callItem(c, now))
  kept.sort((a, b) => a.at.localeCompare(b.at))
  return { items: kept, more }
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
  const rows = await orm().select({ id: t.users.id, name: t.users.name, phone: t.users.phone }).from(t.groupMembers).innerJoin(t.users, eq(t.users.id, t.groupMembers.userId)).where(eq(t.groupMembers.groupId, groupId)).orderBy(t.groupMembers.joinedAt)
  // The name each chose for themselves, in full, as WhatsApp shows a member's own name.
  return rows.map((r) => ({ id: r.id, name: r.name?.trim() || `…${r.phone.slice(-4)}` }))
}

/** A new group's invite code: also its address on the app channel. */
const inviteCode = () => `g_${randomBytes(12).toString('base64url')}`
export const inviteLink = (code: string) => `${config.publicUrl.replace(/\/$/, '')}/chat/join/${code}`

export async function createGroup(u: User, name: string): Promise<AppGroup> {
  const [g] = await orm().insert(t.groups).values({ channel: 'app', externalId: inviteCode(), name, notes: '(new group: introduce yourself briefly once someone writes)' }).returning()
  // Their Impulse asks them once, the first time the group needs it, before it connects (as Instinct's does, R11.4).
  await orm().insert(t.groupMembers).values({ groupId: g!.id, externalId: u.id, userId: u.id })
  await orm().insert(t.messages).values({ groupId: g!.id, channel: 'app', direction: 'in', kind: 'member_joined', body: `${u.name?.split(' ')[0] ?? 'Someone'} created the group "${name}"`, meta: { from: u.id } })
  return g!
}

export async function joinGroup(u: User, code: string): Promise<AppGroup | undefined> {
  if (!/^g_[A-Za-z0-9_-]{10,30}$/.test(code)) return undefined
  const [g] = await orm().select().from(t.groups).where(and(eq(t.groups.channel, 'app'), eq(t.groups.externalId, code)))
  if (!g) return undefined
  // Someone already in it is simply shown it again. A newcomer needs room: every message in a group is sent to each
  // member, so its size is held (WhatsApp holds its own), and so is how many one person is in.
  const [[there], [size]] = await Promise.all([
    orm().select({ id: t.groupMembers.userId }).from(t.groupMembers).where(and(eq(t.groupMembers.groupId, g.id), eq(t.groupMembers.userId, u.id))),
    q<{ n: number }>(`SELECT count(*)::int AS n FROM group_members WHERE group_id = $1`, [g.id]),
  ])
  if (!there) {
    if ((size?.n ?? 0) >= ceilings.groupMembers()) throw new AuthError('This group is full.', 409)
    if ((await groupsOf(u.id)) >= ceilings.groupsPerPerson()) throw new AuthError('You are in a great many groups. Leave one to join another.', 409)
  }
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
    if (await isMuted(m.id, g.id)) continue
    const badge = (await unreadTotal(m.id).catch(() => 0)) + 1
    await notify(m.id, { title: g.name ?? 'Group', body: name ? `${name}: ${text}` : text, tag: g.id, url: `/chat/${g.id}`, badge }).catch(() => 0)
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
  const info = g ? { title: g.name ?? 'Group', ...(g.picture ? { picture: g.picture } : {}), isGroup: true, members: await groupMembersOf(g.id), invite: inviteLink(g.externalId) } : undefined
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
  const y = f as { w?: unknown; h?: unknown; thumb?: unknown }
  const px = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 && n < 20000 ? Math.round(n) : undefined)
  const shape = px(y.w) && px(y.h) ? { w: px(y.w), h: px(y.h) } : {}
  const thumb = typeof y.thumb === 'string' && THUMB.test(y.thumb) ? { thumb: y.thumb } : {}
  const doc = (f as { doc?: unknown }).doc === true ? { doc: true } : {}
  const own = (k: unknown) => typeof k === 'string' && new RegExp(`^inbound/${userId}/[0-9a-f-]{36}\\.[a-z0-9]{1,5}$`).test(k)
  const z = f as { seconds?: unknown; poster?: unknown }
  // A video's length, and its first frame as a picture stored beside it (only from the person's own folder).
  const seconds = /^video\//.test(mime) && typeof z.seconds === 'number' && Number.isFinite(z.seconds) && z.seconds >= 0 && z.seconds < 86_400 ? { seconds: Math.round(z.seconds) } : {}
  const poster = /^video\//.test(mime) && own(z.poster) ? { poster: `r2:${z.poster}` } : {}
  return { url: `r2:${x.key}`, mime, ...(name ? { name } : {}), ...(size ? { size } : {}), ...shape, ...thumb, ...doc, ...seconds, ...poster } as Attachment
}

/** The person writes in the app. `id` is made on their device, so a retry is the same message, stored once. */
route('POST', '/api/chat/send', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { id?: unknown; text?: unknown; replyTo?: unknown; files?: unknown; voice?: unknown; location?: unknown; thread?: unknown; noCard?: unknown }
  if (typeof b.id !== 'string' || !UUID.test(b.id)) throw new AuthError('Bad request.')
  const g = await threadOf(u, b.thread)
  await sendAllowed(u.id)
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
  const words = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
  const place = loc as { label?: unknown; address?: unknown } | undefined
  const location = loc && typeof loc.lat === 'number' && typeof loc.lon === 'number' && Math.abs(loc.lat) <= 90 && Math.abs(loc.lon) <= 180 ? { lat: loc.lat, lon: loc.lon, ...(words(place?.label, 80) ? { label: words(place?.label, 80) } : {}), ...(words(place?.address, 200) ? { address: words(place?.address, 200) } : {}) } : undefined
  if (!text && !files.length && !voice && !location) throw new AuthError('Write something first.')
  await ensureAppIdentity(u.id)
  const replyTo = b.replyTo ? await ownProviderId(u.id, b.replyTo, g?.id) : undefined
  const base = { id: `${u.id}:${b.id.toLowerCase()}`, channel: 'app' as const, from: u.id, threadId: g ? g.externalId : u.id, at: new Date(), ...(g ? { groupId: g.externalId } : {}) }
  const e: Inbound = voice
    ? { ...base, kind: 'voice_note', audio: voice, ...(replyTo ? { replyTo } : {}) }
    : location
      ? { ...base, kind: 'location', ...location }
      : { ...base, kind: 'text', text, ...(files.length ? { attachments: files as Attachment[] } : {}), ...(replyTo ? { replyTo } : {}) }
  await markSeen(u.id, new Date())
  const r = await handleInbound(e)
  // The card was taken off before sending (✕ over it, as in WhatsApp): the message keeps none.
  if (b.noCard === true && text) await orm().update(t.messages).set({ meta: sql`coalesce(${t.messages.meta}, '{}'::jsonb) || '{"preview":"none"}'::jsonb` }).where(eq(t.messages.providerId, base.id))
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
  await sendAllowed(u.id)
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
/**
 * The largest file the app takes: more than the 25 MB other channels carry, because a video from a phone's
 * own library cannot be made smaller in a browser the way WhatsApp's app shrinks one. The page refuses a
 * bigger file before sending any of it.
 */
export const appUploadMb = () => Math.max(ceilings.attachmentMb(), 64)
route('POST', '/api/chat/upload', async (req, res, ctx) => {
  const u = open(ctx)
  const limit = appUploadMb() * 1024 * 1024
  // Its size is said up front (a browser always says it) and held to: storage is told the same number, and a body
  // that turns out longer or shorter is not kept.
  const size = Number(req.headers['content-length'])
  if (!Number.isInteger(size) || size < 0) throw new AuthError('Bad request.', 411)
  if (size === 0) throw new AuthError('That file is empty.')
  if (size > limit) throw new AuthError(`Files can be up to ${appUploadMb()} MB.`, 413)
  // A day's files are counted, and weighed: three hundred at the full size each would be 19 GB kept for one person.
  const weight = `upload:kb:${u.id}`
  const kb = Math.ceil(size / 1024)
  const dayKb = ceilings.uploadMbPerPersonPerDay() * 1024
  if (process.env.IMPULSE_LIMITS !== '0' && (await used(weight)) + kb > dayKb) throw new AuthError('That is more than a day of files. Try again tomorrow.', 429)
  if (!(await allow(`upload:${u.id}`, ceilings.uploadsPerPersonPerDay(), windows.DAY))) throw new AuthError('Too many files today. Try again tomorrow.', 429)
  // Only so many going up at the same moment for one person: a message carries ten at most.
  const done = takeSlot(`upload:${u.id}`, ceilings.uploadsAtOnce())
  if (!done) throw new AuthError('Too many files at once. Let those finish first.', 429)
  try {
    const mime = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
    const type = /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : 'application/octet-stream'
    const name = decodeURIComponent(String(req.headers['x-file-name'] ?? '')).slice(0, 200)
    const own = name.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toLowerCase()
    const key = `inbound/${u.id}/${randomUUID()}.${EXT[type] ?? own ?? 'bin'}`
    // Passed on to storage as it arrives: a 64 MB video is never held whole here, however many are going up.
    await putStream(key, Readable.toWeb(req) as ReadableStream<Uint8Array>, size, type).catch((e) => {
      console.warn('[upload]', String(e).slice(0, 160))
      throw new AuthError('That file did not arrive whole. Try sending it again.', 400)
    })
    await allow(weight, dayKb, windows.DAY, kb)
    json(res, 200, { key, url: mediaUrl(key) })
  } finally {
    done()
  }
})

/** A message as one line on the chat list: its words, or what kind of thing it is. */
export function lineOf(i: ChatItem): { text: string; kind: 'text' | 'photo' | 'video' | 'document' | 'voice' | 'location' | 'email' | 'call' | 'note' } {
  if (i.kind === 'voice') return { text: i.audio?.seconds ? `${Math.floor(i.audio.seconds / 60)}:${String(i.audio.seconds % 60).padStart(2, '0')}` : 'Voice message', kind: 'voice' }
  if (i.kind === 'location') return { text: i.location?.label ?? 'Location', kind: 'location' }
  if (i.kind === 'email') return { text: i.email?.subject ?? 'Email', kind: 'email' }
  if (i.kind === 'note') return { text: i.text, kind: 'note' }
  const f = i.files?.[0]
  if (f && /^image\//.test(f.mime)) return { text: i.text || 'Photo', kind: 'photo' }
  if (f && /^video\//.test(f.mime)) return { text: i.text || 'Video', kind: 'video' }
  if (f) return { text: i.text || f.name || 'Document', kind: 'document' }
  return { text: i.text, kind: 'text' }
}

/**
 * The chats on the list: Impulse first, then the person's app groups, pinned ones on top and the rest by
 * their newest message. Each comes with its last message as a preview, how many are unread, and how the
 * person keeps it (pinned, muted, archived).
 */
route('GET', '/api/chats', async (_req, res, ctx) => {
  const u = me(ctx)
  const states = await statesOf(u.id)
  const lastOf = async (scope: SQL, viewer?: string) => {
    const [m] = (await orm().select().from(t.messages).where(and(scope, notInArray(t.messages.kind, ['contact_card', 'reaction', 'member_joined']))).orderBy(desc(t.messages.createdAt)).limit(1)) as Row[]
    if (!m) return undefined
    const i = itemOf(m, viewer)
    const p = lineOf(i)
    return { text: p.text.slice(0, 120), kind: p.kind, at: i.at, from: i.from }
  }
  const row = async (id: string, name: string, isGroup: boolean, scope: SQL, typing: boolean, picture?: string | null) => {
    const s = states.get(id)
    return { id, name, isGroup, ...(picture ? { picture } : {}), last: await lastOf(scope, isGroup ? u.id : undefined), unread: await unreadIn(u.id, id, s), pinned: !!s?.pinnedAt, pinnedAt: s?.pinnedAt?.toISOString(), muted: !!s?.muted, archived: !!s?.archived, typing }
  }
  const groups = await orm().select({ g: t.groups }).from(t.groupMembers).innerJoin(t.groups, eq(t.groups.id, t.groupMembers.groupId)).where(and(eq(t.groupMembers.userId, u.id), eq(t.groups.channel, 'app')))
  const chats = [
    await row(IMPULSE, 'Impulse', false, and(eq(t.messages.userId, u.id), isNull(t.messages.groupId))!, await busy(u.id)),
    ...(await Promise.all(groups.map(async ({ g }) => row(g.id, g.name ?? 'Group', true, eq(t.messages.groupId, g.id), await groupBusy(g.id), g.picture)))),
  ]
  chats.sort((a, b) => (a.id === IMPULSE ? -1 : b.id === IMPULSE ? 1 : (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '') || (b.last?.at ?? '').localeCompare(a.last?.at ?? '')))
  json(res, 200, { chats })
})

/** Only the unread total, for pages outside Chat that show it on the Chats tab (the whole list costs a query per chat). */
route('GET', '/api/chat/unread', async (_req, res, ctx) => {
  json(res, 200, { unread: await unreadTotal(me(ctx).id) })
})

/** Messages that contain what was typed in the list's search, across the person's chats, newest first. */
route('GET', '/api/chat/search', async (_req, res, ctx) => {
  const u = me(ctx)
  const text = (ctx.url.searchParams.get('q') ?? '').trim().slice(0, 80)
  if (text.length < 2) return json(res, 200, { items: [] })
  const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  const groups = await orm().select({ g: t.groups }).from(t.groupMembers).innerJoin(t.groups, eq(t.groups.id, t.groupMembers.groupId)).where(and(eq(t.groupMembers.userId, u.id), eq(t.groups.channel, 'app')))
  const names = new Map(groups.map(({ g }) => [g.id, g.name ?? 'Group']))
  const scope = names.size
    ? sql`((${t.messages.userId} = ${u.id} and ${t.messages.groupId} is null) or ${t.messages.groupId} in (${sql.join([...names.keys()].map((id) => sql`${id}`), sql`, `)}))`
    : sql`(${t.messages.userId} = ${u.id} and ${t.messages.groupId} is null)`
  const rows = (await orm().select().from(t.messages).where(and(scope, sql`${t.messages.body} ilike ${like}`, notInArray(t.messages.kind, ['contact_card', 'reaction', 'member_joined']))).orderBy(desc(t.messages.createdAt)).limit(40)) as Row[]
  const hidden = await messageStates(u.id, rows.map((r) => r.id))
  const items = rows.filter((r) => !hidden.get(r.id)?.hidden).map((r) => {
    const i = itemOf(r, r.groupId ? u.id : undefined)
    return { id: i.id, at: i.at, from: i.from, text: i.kind === 'email' ? `${i.email?.subject ?? ''} ${i.text}`.trim() : i.text, thread: r.groupId ?? IMPULSE, chat: r.groupId ? names.get(r.groupId)! : 'Impulse' }
  })
  json(res, 200, { items })
})

/** The newest message of a chat is on the person's screen: all of it is read. */
route('POST', '/api/chat/read', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { thread?: unknown }
  const g = await threadOf(u, b.thread)
  await markRead(u.id, g ? g.id : IMPULSE)
  json(res, 200, { ok: true })
})

/** Pin, mute, archive, or mark a chat unread (or read), as its row on the list offers. */
route('POST', '/api/chat/state', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { thread?: unknown; pin?: unknown; mute?: unknown; archive?: unknown; unread?: unknown }
  const g = await threadOf(u, b.thread)
  const thread = g ? g.id : IMPULSE
  const patch: Parameters<typeof setState>[2] = {}
  if (typeof b.pin === 'boolean') patch.pinnedAt = b.pin ? new Date() : null
  if (typeof b.mute === 'boolean') patch.muted = b.mute
  if (typeof b.archive === 'boolean') patch.archived = b.archive
  if (typeof b.unread === 'boolean') Object.assign(patch, b.unread ? { markedUnread: true } : { markedUnread: false, readAt: new Date() })
  if (!Object.keys(patch).length) throw new AuthError('Bad request.')
  await setState(u.id, thread, patch)
  json(res, 200, { ok: true })
})

/** A message this person may act on: one in their own chat with Impulse, or in an app group they are in. */
async function ownMessage(userId: string, id: unknown): Promise<Row | undefined> {
  if (typeof id !== 'string' || !UUID.test(id)) return undefined
  const [m] = (await orm().select().from(t.messages).where(eq(t.messages.id, id))) as Row[]
  if (!m) return undefined
  if (m.groupId) return (await memberGroup(userId, m.groupId)) ? m : undefined
  return m.userId === userId ? m : undefined
}

route('POST', '/api/chat/star', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { id?: unknown; on?: unknown }
  const m = await ownMessage(u.id, b.id)
  if (!m) throw new AuthError('Not found.', 404)
  await setStar(u.id, m.id, b.on !== false)
  json(res, 200, { ok: true })
})

/** Deletes messages from this person's own Chat. */
route('POST', '/api/chat/delete', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { ids?: unknown }
  const ids = Array.isArray(b.ids) ? b.ids.slice(0, 100) : []
  const mine = (await Promise.all(ids.map((id) => ownMessage(u.id, id)))).filter((m): m is Row => !!m)
  if (!mine.length) throw new AuthError('Not found.', 404)
  await hide(u.id, mine.map((m) => m.id))
  json(res, 200, { ok: true, deleted: mine.length })
})

/** Everything this person has starred, newest first, each with the chat it is in. */
route('GET', '/api/chat/starred', async (_req, res, ctx) => {
  const u = me(ctx)
  const rows = await orm().select({ m: t.messages, at: t.messageState.starredAt }).from(t.messageState).innerJoin(t.messages, eq(t.messages.id, t.messageState.messageId))
    .where(and(eq(t.messageState.userId, u.id), sql`${t.messageState.starredAt} is not null`, eq(t.messageState.hidden, false))).orderBy(desc(t.messageState.starredAt)).limit(200)
  const names = new Map<string, string>()
  const items = []
  for (const { m } of rows as Array<{ m: Row }>) {
    if (m.groupId) {
      const g = await memberGroup(u.id, m.groupId)
      if (!g) continue
      names.set(m.groupId, g.name ?? 'Group')
    } else if (m.userId !== u.id) continue
    items.push({ ...itemOf(m, m.groupId ? u.id : undefined), starred: true, thread: m.groupId ?? IMPULSE, chat: m.groupId ? names.get(m.groupId)! : 'Impulse' })
  }
  json(res, 200, { items })
})

/**
 * A stored file as something a new message can carry: our own storage, by its key. A link counts only when it is one
 * of ours, on our own address and with its signature: any other address that merely looked like one ("/m/...") would
 * otherwise be turned into a key of our storage and then signed for whoever reads the forwarded message.
 */
export function carried(a: Record<string, unknown>): Attachment | undefined {
  const url = typeof a.url === 'string' ? a.url : ''
  const key = url.startsWith('r2:') ? url.slice(3) : (() => {
    try {
      const p = new URL(url)
      if (p.host !== new URL(config.publicUrl).host || !p.pathname.startsWith('/m/')) return undefined
      const k = decodeURIComponent(p.pathname.slice(3))
      return verifyMedia(k, p.searchParams.get('s') ?? '') ? k : undefined
    } catch {
      return undefined
    }
  })()
  if (!key) return undefined
  const { url: _u, ...rest } = a
  return { ...rest, url: `r2:${key}`, mime: typeof a.mime === 'string' ? a.mime : 'application/octet-stream' } as Attachment
}

/**
 * Passes a message on to other chats of this person's (their chat with Impulse, or app groups they are in),
 * as WhatsApp's Forward does: it arrives there as a new message from them, marked as forwarded, with its
 * files reused where they are stored.
 */
route('POST', '/api/chat/forward', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { id?: unknown; to?: unknown }
  const m = await ownMessage(u.id, b.id)
  const to = Array.isArray(b.to) ? [...new Set(b.to)].slice(0, 5) : []
  if (!m || !to.length) throw new AuthError('Not found.', 404)
  if (!(await allow(`forward:${u.id}`, 200, windows.DAY))) throw new AuthError('Too many forwards today.', 429)
  const meta = (m.meta ?? {}) as Record<string, unknown>
  await ensureAppIdentity(u.id)
  let sent = 0
  for (const thread of to) {
    const g = await threadOf(u, thread === IMPULSE ? undefined : thread)
    const base = { id: `${u.id}:${randomUUID()}`, channel: 'app' as const, from: u.id, threadId: g ? g.externalId : u.id, at: new Date(), forwarded: true, ...(g ? { groupId: g.externalId } : {}) }
    const files = Array.isArray(meta.attachments) ? (meta.attachments as Array<Record<string, unknown>>).map(carried).filter((f): f is Attachment => !!f) : []
    const audio = m.kind === 'voice_note' && meta.audio ? carried(meta.audio as Record<string, unknown>) : undefined
    const text = (m.body ?? '').replace(/^\[voice note\]\s*/, '')
    const e: Inbound | undefined =
      m.kind === 'location' && Number.isFinite(Number(meta.lat)) ? { ...base, kind: 'location', lat: Number(meta.lat), lon: Number(meta.lon), ...(typeof meta.label === 'string' ? { label: meta.label } : {}), ...(typeof meta.address === 'string' ? { address: meta.address } : {}) }
      : audio ? { ...base, kind: 'voice_note', audio }
      : text || files.length ? { ...base, kind: 'text', text, ...(files.length ? { attachments: files } : {}) }
      : undefined
    if (!e) continue
    await sendAllowed(u.id)
    const r = await handleInbound(e)
    if (g && r.action === 'group') await alertGroup(g, u.id, text || 'Forwarded message')
    sent++
  }
  if (!sent) throw new AuthError('That message cannot be forwarded.')
  json(res, 200, { ok: true, sent })
})

route('POST', '/api/chat/groups', async (_req, res, ctx) => {
  const u = open(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { name?: unknown }
  const name = typeof b.name === 'string' ? b.name.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
  if (!name) throw new AuthError('Give the group a name.')
  if (!(await allow(`groups:${u.id}`, 20, windows.DAY))) throw new AuthError('Too many new groups today.', 429)
  if ((await groupsOf(u.id)) >= ceilings.groupsPerPerson()) throw new AuthError('You are in a great many groups. Leave one to start another.', 409)
  const g = await createGroup(u, name)
  json(res, 200, { id: g.id, invite: inviteLink(g.externalId) })
})

route('POST', '/api/chat/join', async (_req, res, ctx) => {
  const u = open(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { code?: unknown }
  if (!(await allow(`join:${u.id}`, 50, windows.DAY))) throw new AuthError('Too many tries today.', 429)
  const g = typeof b.code === 'string' ? await joinGroup(u, b.code) : undefined
  if (!g) throw new AuthError('This invite link is not valid.', 404)
  await ensureAppIdentity(u.id)
  json(res, 200, { id: g.id, name: g.name ?? 'Group' })
})

/** Leaves an app group: the person is no longer a member, the others see that they left, and it is gone from their list. */
route('POST', '/api/chat/leave', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = JSON.parse(ctx.raw || '{}') as { thread?: unknown }
  const g = await threadOf(u, b.thread)
  if (!g) throw new AuthError('Not found.', 404)
  await orm().delete(t.groupMembers).where(and(eq(t.groupMembers.groupId, g.id), eq(t.groupMembers.userId, u.id)))
  await orm().delete(t.chatState).where(and(eq(t.chatState.userId, u.id), eq(t.chatState.thread, g.id)))
  await orm().insert(t.messages).values({ groupId: g.id, channel: 'app', direction: 'in', kind: 'member_joined', body: `${u.name?.split(' ')[0] ?? 'Someone'} left`, meta: { from: u.id } })
  json(res, 200, { ok: true })
})

/** How we name ourselves to OpenStreetMap, as its rules ask: the app, and where to reach us. */
const OSM_AGENT = 'Impulse/1.0 (https://impulse.you; ops@impulse.you)'
/** A kept tile is checked against the map again after this long (OpenStreetMap asks for at least seven days). */
const TILE_FRESH_MS = 7 * 86_400_000

/**
 * A date or time tapped in a message, as a calendar event (lib/when.ts in the app): a standard calendar file, which
 * an iPhone opens in its own "add event" screen and an Android phone or a computer hands to its calendar. It carries
 * only what the app sends: a short title and the time. An address the phone opens is what brings up that screen, so
 * the title is in it; the message itself is not sent, to keep it out of request logs and history. Signed in only.
 */
route('GET', '/api/chat/event.ics', async (_req, res, ctx) => {
  me(ctx)
  const sp = ctx.url.searchParams
  const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => '\\' + c).replace(/\r\n|\r|\n/g, '\\n')
  // A line longer than 75 bytes is folded onto the next with a leading space (RFC 5545 3.1), never inside a character.
  const fold = (line: string) => {
    const out: string[] = []
    let cur = '', size = 0
    for (const ch of line) {
      const n = Buffer.byteLength(ch)
      if (size + n > (out.length ? 74 : 75)) (out.push(cur), (cur = ''), (size = 0))
      cur += ch
      size += n
    }
    out.push(cur)
    return out.join('\r\n ')
  }
  const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const title = (sp.get('t') ?? '').trim().slice(0, 120) || 'Event'
  const day = sp.get('d')
  const start = new Date(sp.get('s') ?? '')
  // A whole-day event's day must be a real one (20261399 is not): it is built and must read back the same.
  const realDay = !!day && /^\d{8}$/.test(day) && new Date(Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8))).toISOString().slice(0, 10).replace(/-/g, '') === day
  if (day && !realDay) throw new AuthError('Bad request.')
  if (!realDay && Number.isNaN(start.getTime())) throw new AuthError('Bad request.')
  const endAt = new Date(sp.get('e') ?? '')
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Impulse//Chat//EN', 'BEGIN:VEVENT', `UID:${Date.now()}-${Math.random().toString(36).slice(2)}@impulse.you`, `DTSTAMP:${stamp(new Date())}`]
  if (realDay && day) {
    const next = new Date(Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8) + 1)).toISOString().slice(0, 10).replace(/-/g, '')
    lines.push(`DTSTART;VALUE=DATE:${day}`, `DTEND;VALUE=DATE:${next}`)
  } else {
    const end = !Number.isNaN(endAt.getTime()) && endAt > start ? endAt : new Date(start.getTime() + 3600e3)
    lines.push(`DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`)
  }
  lines.push(`SUMMARY:${esc(title)}`)
  lines.push('END:VEVENT', 'END:VCALENDAR')
  res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="event.ics"', 'cache-control': 'no-store' }).end(lines.map(fold).join('\r\n') + '\r\n')
})

/**
 * A map tile, for location bubbles and the full-screen map. The server fetches it from OpenStreetMap when
 * someone first looks at that square and keeps it, so a phone never contacts the map provider itself (which
 * would tell it where the person is looking). OpenStreetMap's tile rules are followed: we name ourselves,
 * fetch nothing ahead of need, keep each tile at least a week and then ask whether it has changed, and show
 * their credit on every map. If the map cannot be reached, a tile we already hold is served as it is.
 */
route('GET', '/api/chat/tile/:z/:x/:y', async (_req, res, ctx) => {
  const u = open(ctx)
  const [z, x, y] = [ctx.params.z, ctx.params.x, ctx.params.y].map((n) => (/^\d{1,7}$/.test(n ?? '') ? Number(n) : -1)) as [number, number, number]
  if (z < 3 || z > 18 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw new AuthError('Bad request.')
  const key = `tiles/${z}/${x}/${y}.png`
  const headers = { 'content-type': 'image/png', 'cache-control': 'private, max-age=604800' }
  const kept = await getObject(key).catch(() => undefined)
  const age = kept ? Date.now() - Number(kept.meta.fetched ?? 0) : Infinity
  if (kept && age < TILE_FRESH_MS) return void res.writeHead(200, headers).end(Buffer.from(kept.data))
  const serveKept = () => void res.writeHead(200, headers).end(Buffer.from(kept!.data))
  // New squares are rationed per person and overall: a map that is moved about needs many, a scraper needs more.
  if (!(await allow(`tiles:${u.id}`, 2000, windows.DAY)) || !(await allow('tiles:all', 20_000, windows.DAY))) {
    if (kept) return serveKept()
    throw new AuthError('Too many maps today.', 429)
  }
  const r = await fetch(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`, { headers: { 'user-agent': OSM_AGENT, referer: 'https://app.impulse.you/', ...(kept?.meta.etag ? { 'if-none-match': kept.meta.etag } : {}) }, signal: AbortSignal.timeout(8000) }).catch(() => undefined)
  if (kept && r?.status === 304) {
    await putObject(key, kept.data, 'image/png', { fetched: String(Date.now()), ...(kept.meta.etag ? { etag: kept.meta.etag } : {}) }).catch(() => {})
    return serveKept()
  }
  if (!r?.ok || !/^image\/png/.test(r.headers.get('content-type') ?? '')) {
    if (kept) return serveKept()
    throw new AuthError('The map is not available right now.', 502)
  }
  const data = Buffer.from(await r.arrayBuffer())
  if (data.length > 512 * 1024) throw new AuthError('The map is not available right now.', 502)
  const etag = r.headers.get('etag')
  await putObject(key, data, 'image/png', { fetched: String(Date.now()), ...(etag ? { etag } : {}) }).catch(() => {})
  res.writeHead(200, headers).end(data)
})

let lastPlaceAt = 0

/**
 * Places by name for the "Send location" screen, as WhatsApp lists them: what is around a point, or what
 * matches a search near it. From Photon, the open geocoder komoot runs on OpenStreetMap's data (its terms:
 * free for a project's use, "please be fair - extensive usage will be throttled"). OpenStreetMap's own services
 * do not allow this: their place listing forbids an app backend, their address service forbids search as you
 * type. As with tiles, our server asks and keeps the answer; the phone never contacts the provider, and who
 * asked is never sent. When Photon is slow, refuses or is gone, the list is simply empty.
 */
export const PLACES_PER_DAY = 300
let lastPhotonAt = 0
const photonBase = () => (process.env.PHOTON_URL ?? 'https://photon.komoot.io').replace(/\/+$/, '')
export interface NamedPlace { lat: number; lon: number; label: string; address: string; kind: string; metres?: number }
interface PhotonFeature { geometry?: { coordinates?: [number, number] }; properties?: Record<string, string | number | undefined> }
function namedPlace(f: PhotonFeature, near?: { lat: number; lon: number }): NamedPlace | undefined {
  const [lon, lat] = f.geometry?.coordinates ?? []
  const pr = f.properties ?? {}
  const label = String(pr.name ?? '').trim().slice(0, 80)
  if (!label || !Number.isFinite(lat) || !Number.isFinite(lon)) return undefined
  // A road on its own is not a place to send.
  if (pr.osm_key === 'highway') return undefined
  const street = [pr.housenumber, pr.street].filter(Boolean).join(' ')
  const area = [pr.locality ?? pr.district, pr.city ?? pr.county, pr.state].filter(Boolean).map(String)
  const address = [street, ...area].filter((v, n, all) => v && v !== label && all.indexOf(v) === n).join(', ').slice(0, 200)
  const out: NamedPlace = { lat: Number(lat!.toFixed(6)), lon: Number(lon!.toFixed(6)), label, address, kind: String(pr.osm_value ?? pr.osm_key ?? '') }
  if (near) out.metres = metresBetween(out, near)
  return out
}
function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const k = Math.PI / 180
  const x = (a.lon - b.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k)
  return Math.round(Math.hypot(x, (a.lat - b.lat) * k) * 6371000)
}

route('GET', '/api/chat/places', async (_req, res, ctx) => {
  const u = open(ctx)
  const sp = ctx.url.searchParams
  const lat = Number(sp.get('lat')), lon = Number(sp.get('lon'))
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || sp.get('lat') === null || sp.get('lon') === null) throw new AuthError('Bad request.')
  const words = (sp.get('q') ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (sp.has('q') && words.length < 3) return json(res, 200, { places: [] })
  const near = { lat, lon }
  // Nearby: by position rounded to about 110 m, kept a week. A search: by its words near about 1 km, kept a day.
  const key = words
    ? `places/q/${createHash('sha256').update(`${words.toLowerCase()}|${lat.toFixed(2)}|${lon.toFixed(2)}`).digest('hex').slice(0, 32)}.json`
    : `places/near/${lat.toFixed(3)}_${lon.toFixed(3)}.json`
  const fresh = words ? 86_400_000 : 7 * 86_400_000
  const kept = await getObject(key).catch(() => undefined)
  if (kept && Date.now() - Number(kept.meta.fetched ?? 0) < fresh) {
    const list = JSON.parse(Buffer.from(kept.data).toString('utf8')) as NamedPlace[]
    return json(res, 200, { places: list.map((p) => ({ ...p, metres: metresBetween(p, near) })) })
  }
  const none = () => json(res, 200, { places: [] })
  if (!(await allow(`places:${u.id}`, PLACES_PER_DAY, windows.DAY))) return none()
  // One request at a time, a second apart, across everyone: being fair to a free service.
  const wait = lastPhotonAt + 1000 - Date.now()
  lastPhotonAt = Math.max(Date.now(), lastPhotonAt + 1000)
  if (wait > 4000) return none()
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  const url = words
    ? `${photonBase()}/api/?q=${encodeURIComponent(words)}&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&limit=8&lang=en`
    : `${photonBase()}/reverse?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&radius=0.3&limit=20&lang=en`
  const r = await fetch(url, { headers: { 'user-agent': OSM_AGENT }, signal: AbortSignal.timeout(5000) }).catch(() => undefined)
  if (!r?.ok) return none()
  const d = (await r.json().catch(() => ({}))) as { features?: PhotonFeature[] }
  const seen = new Set<string>()
  const list = (d.features ?? [])
    .map((f) => namedPlace(f, near))
    .filter((p): p is NamedPlace => !!p && !seen.has(p.label.toLowerCase()) && !!seen.add(p.label.toLowerCase()))
    .sort((a, b) => (words ? 0 : (a.metres ?? 0) - (b.metres ?? 0)))
    .slice(0, words ? 8 : 12)
  await putObject(key, JSON.stringify(list.map(({ metres: _m, ...p }) => p)), 'application/json', { fetched: String(Date.now()) }).catch(() => {})
  json(res, 200, { places: list })
})
/**
 * The name and address of a point on the map, for a place the person picked to send. Asked of OpenStreetMap's
 * Nominatim by our server (never by the phone), kept by position to about ten metres so the same spot is asked
 * once, and held to its rule of one request a second. Only a person's own pick asks; nothing is looked up in bulk.
 */
route('GET', '/api/chat/place', async (_req, res, ctx) => {
  const u = open(ctx)
  const lat = Number(ctx.url.searchParams.get('lat')), lon = Number(ctx.url.searchParams.get('lon'))
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new AuthError('Bad request.')
  const key = `places/${lat.toFixed(4)}_${lon.toFixed(4)}.json`
  const kept = await getObject(key).catch(() => undefined)
  if (kept) return json(res, 200, JSON.parse(Buffer.from(kept.data).toString('utf8')))
  const none = { label: '', address: '' }
  if (!(await allow(`place:${u.id}`, 200, windows.DAY))) return json(res, 200, none)
  const wait = lastPlaceAt + 1100 - Date.now()
  lastPlaceAt = Math.max(Date.now(), lastPlaceAt + 1100)
  if (wait > 4000) return json(res, 200, none)
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`, { headers: { 'user-agent': OSM_AGENT, 'accept-language': 'en' }, signal: AbortSignal.timeout(6000) }).catch(() => undefined)
  if (!r?.ok) return json(res, 200, none)
  const d = (await r.json().catch(() => ({}))) as { name?: string; display_name?: string; address?: Record<string, string> }
  const a = d.address ?? {}
  const street = [a.house_number, a.road ?? a.pedestrian ?? a.neighbourhood].filter(Boolean).join(' ')
  const town = a.city ?? a.town ?? a.village ?? a.suburb ?? a.county ?? ''
  const address = [street, a.suburb && a.suburb !== town ? a.suburb : '', town, a.state].filter(Boolean).filter((v, n, all) => all.indexOf(v) === n).join(', ').slice(0, 200) || (d.display_name ?? '').slice(0, 200)
  const label = (d.name || street || town || '').slice(0, 80)
  // The name is not said twice: an address that begins with it carries on from after it.
  const rest = address.startsWith(`${label}, `) ? address.slice(label.length + 2) : address === label ? '' : address
  const out = { label, address: rest }
  await putObject(key, JSON.stringify(out), 'application/json').catch(() => {})
  json(res, 200, out)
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
