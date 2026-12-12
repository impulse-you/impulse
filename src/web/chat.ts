// Chat in the Impulse app (issue #172): the whole conversation with Impulse, from every app, and a way to
// write into it. The screen asks for news every few seconds while it is on screen (a poll needs no signal
// between the server's copies, and corrects itself); an answer that has not changed costs a 304.
import { namedTranscript } from '../voice/contact.ts'
import { theirImpulse } from '../../shared/trusted.ts'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNull, lt, notInArray, or, sql, type SQL } from 'drizzle-orm'
import { route, json, body, RAW_BODY, type Ctx } from '../server.ts'
import { Readable } from 'node:stream'
import { AuthError } from './auth.ts'
import { orm, q, tx } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { identities, messages, users, type User } from '../db/repo.ts'
import { usage } from '../agent/usage.ts'
import { changed } from '../db/changes.ts'
import { handleInbound } from '../gateway/inbound.ts'
import { eventItem, intake, nextInChat } from '../gateway/intake.ts'
import type { Attachment, Inbound } from '../gateway/types.ts'
import { mediaUrl, verifyMedia } from '../storage/media.ts'
import { putStream } from '../storage/r2.ts'
import { linkable } from '../storage/keys.ts'
import { isAdmin } from '../admins.ts'
import { allow, ceilings, takeSlot, used, windows } from '../safety/limits.ts'
import { hide, IMPULSE, markRead, messageStates, setStar, setState, statesOf, unreadIn, unreadTotal } from './chatstate.ts'
import { config } from '../config.ts'
import { alertEach, alertLabelOf, labelOf, SEEN_EVERY_MS, type Labelled } from '../gateway/adapters/app.ts'
import type { ChatFile, ChatItem, Preview } from '../../shared/chat.ts'
import { cardOf } from './cardof.ts'
import { listTopics, topicFor, topicsOf, TopicError } from '../chat/topics.ts'

/** A thread that is not the person's, or a message that cannot start one, is not found, as if it did not exist. */
const notFound = (err: unknown): never => {
  if (err instanceof TopicError) throw new AuthError('Not found.', 404)
  throw err
}

export function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

/**
 * The same, for what costs Impulse something to do (keeping a file, fetching a map or a page, starting a group):
 * only for someone whose account is open. A person still on the waitlist can sign in, and so could ask for these.
 */
export function open(ctx: Ctx): User {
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

// The shapes the screen draws (a file, a link's card, one thing in the conversation) are in shared/chat.ts, the
// one copy each client reads too.
export type { ChatFile, ChatItem, Preview }

type Row = typeof t.messages.$inferSelect
type CallRow = Pick<typeof t.calls.$inferSelect, 'id' | 'medium' | 'direction' | 'status' | 'summary' | 'startedAt' | 'endedAt' | 'purpose'> & { userId?: string | null; calleeId?: string | null; otherName?: string | null }

/** A tiny blurred preview kept with a picture: a JPEG of about a kilobyte, as a data address. */
const THUMB = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]{20,2800}$/

/** A signed link for a key kept on a stored message, or none for a key that is never linked (storage/keys.ts). */
const signed = (key: string): string | undefined => (linkable(key) ? mediaUrl(key) : undefined)

/** A stored file as a link the page can load: our own storage is signed; a link we sent is kept; anything else (a provider's id) cannot be shown. */
export function fileLink(a: { url?: unknown; mime?: unknown; name?: unknown }): ChatFile | undefined {
  const url = typeof a.url === 'string' ? a.url : ''
  const mime = typeof a.mime === 'string' ? a.mime : 'application/octet-stream'
  const name = typeof a.name === 'string' ? a.name : undefined
  const size = typeof (a as { size?: unknown }).size === 'number' ? (a as { size: number }).size : undefined
  const link = url.startsWith('r2:') ? signed(url.slice(3)) : /^https:\/\//.test(url) ? url : undefined
  const x = a as { w?: unknown; h?: unknown; thumb?: unknown }
  const shape = typeof x.w === 'number' && typeof x.h === 'number' && x.w > 0 && x.h > 0 ? { w: x.w, h: x.h } : {}
  const thumb = typeof x.thumb === 'string' && THUMB.test(x.thumb) ? { thumb: x.thumb } : {}
  const doc = (a as { doc?: unknown }).doc === true ? { doc: true } : {}
  const seconds = typeof (a as { seconds?: unknown }).seconds === 'number' ? { seconds: (a as { seconds: number }).seconds } : {}
  const p = (a as { poster?: unknown }).poster
  const posterLink = typeof p === 'string' && p.startsWith('r2:') ? signed(p.slice(3)) : undefined
  const poster = posterLink ? { poster: posterLink } : {}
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
  // When Impulse took up what the person wrote in the app (repo.ts messages.taken): their own chat only.
  const readAt = from === 'me' && !viewer && typeof meta.readAt === 'string' ? meta.readAt : undefined
  const base = { id: m.id, at: m.createdAt.toISOString(), from, channel: channelLabel(m.channel), ...(cid ? { cid } : {}), ...(readAt ? { readAt } : {}) }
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
  // A card Impulse placed (agent/cards.ts): the Android app draws it in place of the words.
  const card = m.direction === 'out' ? cardOf(meta) : undefined
  return { ...base, kind: 'text', text: body, ...(files.length ? { files } : {}), ...(link ? { link } : {}), ...(preview !== undefined ? { preview } : {}), ...(meta.forwarded ? { forwarded: true } : {}), ...(card ? { card } : {}) }
}

function previewOf(p: Record<string, unknown>): ChatItem['preview'] {
  const url = String(p.url ?? ''), title = String(p.title ?? '')
  if (!url || !title) return null
  const image = typeof p.image === 'string' ? (p.image.startsWith('r2:') ? signed(p.image.slice(3)) : p.image) : undefined
  // Only an icon in our storage is shown: a reader's phone never asks the linked site for anything.
  const icon = typeof p.icon === 'string' && p.icon.startsWith('r2:') ? signed(p.icon.slice(3)) : undefined
  return { url, title, site: String(p.site ?? ''), ...(image ? { image } : {}), ...(icon ? { icon } : {}), ...(typeof p.description === 'string' && p.description ? { description: p.description } : {}) }
}

/** A call with Impulse as a row in the conversation. Calls Impulse made to a business are not here: it reports those in a message. */
export function callItem(c: CallRow, now = new Date(), viewer?: string): ChatItem {
  // A call still going runs to now: while it is live its ended_at is only its last heartbeat (voice/calls.ts).
  const end = c.status === 'connected' ? now : (c.endedAt ?? c.startedAt)
  const answered = ['connected', 'ended', 'done'].includes(c.status)
  // A call to someone else's Impulse: who the other person is, and whether this person made it or their Impulse took it.
  const other = c.calleeId ? { name: c.otherName?.split(' ')[0] || 'Someone you trust', theirs: c.calleeId !== viewer } : undefined
  return {
    id: `call:${c.id}`,
    at: c.startedAt.toISOString(),
    // A call someone else made to this person's Impulse sits on Impulse's side: the person was not on it.
    from: c.calleeId && c.calleeId === viewer ? 'impulse' : c.direction === 'in' ? 'me' : 'impulse',
    channel: 'call',
    kind: 'call',
    text: '',
    call: { medium: c.medium === 'whatsapp' ? 'whatsapp' : c.medium === 'app' ? 'app' : 'phone', theyCalled: c.direction === 'in', seconds: answered ? Math.max(0, Math.round((end.getTime() - c.startedAt.getTime()) / 1000)) : 0, answered, transcript: other ? namedTranscript((c.summary ?? '').trim(), other.theirs ? 'You' : other.name, other.theirs ? theirImpulse(other.name) : 'Your Impulse') : (c.summary ?? '').trim(), ...(other ? { other } : {}) },
  }
}

/** Calls with the person themself: the ones they rang, and the ones Impulse rang them about something urgent. */
/**
 * The calls in a person's conversation: the ones they made or took (calls_user_id_started_at), and the ones other
 * people made to their Impulse that connected (calls_callee_id_started_at). One that only rang is the caller's alone.
 */
const mineOrToMine = (userId: string) => or(eq(t.calls.userId, userId), and(eq(t.calls.calleeId, userId), inArray(t.calls.status, ['connected', 'ended', 'done'])))
/** The other person on a call to someone's Impulse: its owner for the caller, the caller for its owner. */
const otherName = (userId: string) => sql<string | null>`(select w.name from users w where w.id = case when ${t.calls.userId} = ${userId} then ${t.calls.calleeId} else ${t.calls.userId} end and ${t.calls.calleeId} is not null)`
const personCall = sql`(${t.calls.direction} = 'in' or ${t.calls.purpose} like '{"person":true%')`

/**
 * One page of the conversation, oldest first: this person's own messages on every channel (not group chats,
 * not the contact card iMessage is sent once), with their calls with Impulse merged in by time. A reaction is
 * not a row of its own: it is shown on the message it was put on. `before` is the time of the oldest thing
 * already shown. With `group`, the page is that app group's chat instead, seen by `userId`.
 */
export async function history(userId: string, o: { before?: Date; now?: Date; group?: string; topic?: string } = {}): Promise<{ items: ChatItem[]; more: boolean }> {
  const now = o.now ?? new Date()
  const scope: SQL = o.group ? eq(t.messages.groupId, o.group) : and(eq(t.messages.userId, userId), isNull(t.messages.groupId))!
  const viewer = o.group ? userId : undefined
  const rows = (await orm().select().from(t.messages)
    .where(and(scope, notInArray(t.messages.kind, ['contact_card', 'reaction']), o.before ? lt(t.messages.createdAt, o.before) : undefined, o.topic ? eq(t.messages.topicId, o.topic) : undefined))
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
    // A call is never in a thread.
    o.group || o.topic ? Promise.resolve([] as CallRow[]) : orm().select({ id: t.calls.id, medium: t.calls.medium, direction: t.calls.direction, status: t.calls.status, summary: t.calls.summary, startedAt: t.calls.startedAt, endedAt: t.calls.endedAt, purpose: t.calls.purpose, userId: t.calls.userId, calleeId: t.calls.calleeId, otherName: otherName(userId) }).from(t.calls)
      .where(and(mineOrToMine(userId), inArray(t.calls.medium, ['pstn', 'whatsapp', 'app']), personCall, inSpan(t.calls.startedAt))).orderBy(asc(t.calls.startedAt)),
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
      if (q) {
        // A file is named for what it is from what was stored, even one that could not be kept for showing.
        const quotedItem = itemOf(q, viewer)
        const stored = (q.meta as Record<string, unknown> | null)?.attachments
        item.reply = { id: q.id, text: labelOf({ ...quotedItem, ...(Array.isArray(stored) ? { files: stored as Labelled['files'] } : {}) }).slice(0, 160), from: quotedItem.from }
      }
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
  // Each message in a thread carries the thread, with its name and size, for the line under its run of messages.
  const inTopic = new Map(rows.filter((r) => r.topicId).map((r) => [r.id, r.topicId!]))
  const topics = await topicsOf([...inTopic.values()])
  for (const i of kept) {
    const tp = topics.get(inTopic.get(i.id) ?? '')
    if (tp) i.topic = tp
  }
  for (const c of calls) kept.push(callItem(c, now, userId))
  kept.sort((a, b) => a.at.localeCompare(b.at))
  return { items: kept, more }
}

/** Whether Impulse is working on something for them: a message not yet taken up, or a turn running now. */
export async function busy(userId: string, now = new Date()): Promise<boolean> {
  const [r] = await q<{ busy: boolean }>(`SELECT EXISTS (SELECT 1 FROM events WHERE user_id = $1 AND consumed_at IS NULL AND kind IN ('message', 'answer', 'reset'))
    OR EXISTS (SELECT 1 FROM jobs WHERE user_id = $1 AND kind = 'agent_turn' AND done_at IS NULL AND locked_at > $2) AS busy`, [userId, new Date(now.getTime() - 10 * 60_000)])
  if (!r?.busy) return false
  // Once replies have stopped for the day (agent/usage.ts), what they sent waits for their midnight: nobody is
  // working on it, and the chat must not show Impulse typing for hours.
  const u = await users.byId(userId)
  return !(u && (await usage(u, now)).stopped)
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

/** The chat is on their screen now (written at most every 30 s), or was put away (null). */
export async function markSeen(userId: string, now: Date | null) {
  if (!now) return void (await orm().update(t.users).set({ appSeenAt: null }).where(eq(t.users.id, userId)))
  await orm().update(t.users).set({ appSeenAt: now }).where(and(eq(t.users.id, userId), sql`(${t.users.appSeenAt} is null or ${t.users.appSeenAt} < ${new Date(now.getTime() - SEEN_EVERY_MS)})`))
}

/**
 * What a chat's answer depends on, in one statement: how many times the person's own view of it and (for a group)
 * the group have changed (chat_versions, counted by db/changes.ts), with the look marked as markSeen marks it. Each
 * row is found by its primary key. Nothing for a group they are not in. The minute is part of it, so an answer is
 * made in full at least once a minute whatever the counts say: a count that was missed is never trusted for long.
 */
async function versionOf(userId: string, groupId: string | undefined, now: Date): Promise<string | undefined> {
  const [r] = await q<{ mine: number; theirs: number; member: boolean }>(
    `WITH member AS (SELECT $3::text IS NULL OR EXISTS (SELECT 1 FROM group_members m JOIN groups g ON g.id = m.group_id WHERE m.group_id = $3 AND m.user_id = $1 AND g.channel = 'app') AS ok),
     seen AS (UPDATE users SET app_seen_at = $4 WHERE id = $1 AND (SELECT ok FROM member) AND (app_seen_at IS NULL OR app_seen_at < $5) RETURNING 1)
     SELECT (SELECT ok FROM member) AS member,
       coalesce((SELECT v FROM chat_versions WHERE owner = $1 AND thread = $2), 0) AS mine,
       coalesce((SELECT v FROM chat_versions WHERE owner = $3 AND thread = ''), 0) AS theirs`,
    [userId, groupId ?? IMPULSE, groupId ?? null, now, new Date(now.getTime() - SEEN_EVERY_MS)],
  )
  if (!r?.member) return undefined
  return `${r.mine}.${r.theirs}.${Math.floor(now.getTime() / 60_000)}`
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
  await messages.put({ groupId: g!.id, channel: 'app', direction: 'in', kind: 'member_joined', body: `${u.name?.split(' ')[0] ?? 'Someone'} created the group "${name}"`, meta: { from: u.id } })
  changed.groups(u.id)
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
  // Joined under the group's row lock, which the last person's exit also takes (POST /api/chat/leave): a link
  // opened in the moment the group empties either joins it before it is deleted, or finds it gone.
  const added = await tx(async (c) => {
    if (!(await c.query(`SELECT 1 FROM groups WHERE id = $1 FOR UPDATE`, [g.id])).rows.length) return undefined
    return (await c.query(`INSERT INTO group_members (group_id, external_id, user_id) VALUES ($1, $2, $2) ON CONFLICT DO NOTHING RETURNING user_id`, [g.id, u.id])).rows
  })
  if (!added) return undefined
  if (added.length) {
    // Replies a member's own Impulse was asked for before now wait for their owner's yes again (R11.6).
    await orm().update(t.groups).set({ lastJoinAt: new Date() }).where(eq(t.groups.id, g.id))
    await messages.put({ groupId: g.id, channel: 'app', direction: 'in', kind: 'member_joined', body: `${u.name?.split(' ')[0] ?? 'Someone'} joined`, meta: { from: u.id } })
    changed.groups(u.id)
  }
  return g
}

/** Everyone in an app group who should hear about a new message, but the one who wrote it. */
export async function alertGroup(g: AppGroup, writer: string | undefined, text: string) {
  const members = await groupMembersOf(g.id)
  const name = members.find((m) => m.id === writer)?.name
  const others = members.filter((m) => m.id !== writer).map((m) => ({ userId: m.id, title: g.name ?? 'Group', url: `/chat/${g.id}`, thread: g.id }))
  await alertEach(others, name ? `${name}: ${text}` : text, g.id)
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
  const thread = ctx.url.searchParams.get('thread')
  const groupId = thread && thread !== IMPULSE ? thread : undefined
  // One thread of their own chat (chat/topics.ts): checked first, since its id goes into the answer's tag.
  const topicAsked = ctx.url.searchParams.get('topic') || undefined
  if (topicAsked && groupId) throw new AuthError('Bad request.')
  const topic = topicAsked ? await topicFor(u.id, { topic: topicAsked }).catch(notFound) : undefined
  const now = new Date()
  // The newest page asked for again: when nothing it shows has changed, one read answers it (and marks the look).
  // Asking is being here: the chat is open, so messages appear in it with no notification.
  const counted = !at && (!groupId || UUID.test(groupId)) ? await versionOf(u.id, groupId, now) : undefined
  // A thread changes with the chat it is in, and its tag is its own, so the chat's tag never stands for it.
  const version = counted && topic ? `${counted}.${topic}` : counted
  const asked = req.headers['if-none-match']
  if (version && typeof asked === 'string' && asked.startsWith(`"${version}.`)) return void res.writeHead(304, { etag: asked, 'cache-control': 'no-store' }).end()
  const g = await threadOf(u, thread)
  await ensureAppIdentity(u.id)
  if (!version) await markSeen(u.id, now)
  const page = await history(u.id, { ...(at ? { before: at } : {}), ...(g ? { group: g.id } : {}), ...(topic ? { topic } : {}) })
  const info = g ? { title: g.name ?? 'Group', ...(g.picture ? { picture: g.picture } : {}), isGroup: true, members: await groupMembersOf(g.id), invite: inviteLink(g.externalId) } : undefined
  const body = { ...page, ...(at ? {} : { busy: g ? await groupBusy(g.id) : await busy(u.id) }), ...(info ? { info } : {}) }
  const hash = createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 22)
  const tag = version ? `"${version}.${hash}"` : `"${hash}"`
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

/**
 * The person writes in the app. `id` is made on their device, so a retry is the same message, stored once.
 *
 * In their own chat the message is stored as an inbound job before the app is answered, as a webhook's is
 * (gateway/intake.ts): a copy that stops part way, or a store that fails, leaves the job for a worker, and the
 * phone's retry with the same id finds it already taken. It is run here at once, so it shows as fast as before.
 */
route('POST', '/api/chat/send', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ id?: unknown; text?: unknown; replyTo?: unknown; files?: unknown; voice?: unknown; location?: unknown; thread?: unknown; noCard?: unknown; topic?: unknown; startTopic?: unknown }>(ctx)
  if (typeof b.id !== 'string' || !UUID.test(b.id)) throw new AuthError('Bad request.')
  const g = await threadOf(u, b.thread)
  // Threads are only in the person's own chat with Impulse (chat/topics.ts).
  if (g && (b.topic || b.startTopic)) throw new AuthError('Bad request.')
  const topic = g ? undefined : await topicFor(u.id, { topic: b.topic, startOn: b.startTopic }).catch(notFound)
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
  const base = { id: `${u.id}:${b.id.toLowerCase()}`, channel: 'app' as const, from: u.id, threadId: g ? g.externalId : u.id, at: new Date(), ...(g ? { groupId: g.externalId } : {}), ...(topic ? { topic } : {}) }
  const e: Inbound = voice
    ? { ...base, kind: 'voice_note', audio: voice, ...(replyTo ? { replyTo } : {}) }
    : location
      ? { ...base, kind: 'location', ...location }
      : { ...base, kind: 'text', text, ...(files.length ? { attachments: files as Attachment[] } : {}), ...(replyTo ? { replyTo } : {}), ...(b.noCard === true && text ? { noCard: true } : {}) }
  await markSeen(u.id, new Date())
  if (!g) {
    const { runJob } = await import('../worker.ts')
    await import('../gateway/wire.ts')
    const item = eventItem(e)
    const mine = await intake([item])
    for (const job of mine) await runJob(job)
    // A message sent meanwhile waited for this one: it is handled now, after the answer, as a webhook's would be.
    if (mine.length) void nextInChat(item.thread!).catch((err) => console.error('[chat] next in chat', String(err).slice(0, 160)))
    return json(res, 200, { ok: true, ...(topic ? { topic } : {}) })
  }
  const r = await handleInbound(e)
  // The card was taken off before sending (✕ over it, as in WhatsApp): the message keeps none.
  if (b.noCard === true && text) await messages.noCard(base.id)
  if (r.action === 'group') await alertGroup(g, u.id, alertLabelOf(voice ? { kind: 'voice' } : location ? { kind: 'location', location } : { kind: 'text', text, files: files as Attachment[] }))
  json(res, 200, { ok: true, action: r.action })
})

/** The person's conversations: the threads of their chat that Impulse has named, the one used last first. */
route('GET', '/api/topics', async (_req, res, ctx) => {
  const u = me(ctx)
  json(res, 200, { topics: await listTopics(u.id) })
})

/** A reaction from the person on a message in the chat (an empty one takes theirs away). */
route('POST', '/api/chat/react', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ id?: unknown; emoji?: unknown; thread?: unknown }>(ctx)
  const g = await threadOf(u, b.thread)
  const emoji = typeof b.emoji === 'string' ? b.emoji.trim() : ''
  if (emoji.length > 16 || /[\w<>]/.test(emoji)) throw new AuthError('Bad request.')
  const target = await ownProviderId(u.id, b.id, g?.id)
  if (!target) throw new AuthError('That message cannot take a reaction.')
  await sendAllowed(u.id)
  await ensureAppIdentity(u.id)
  // Taking a reaction away is only remembered: there is nothing for Impulse to act on.
  if (!emoji) {
    await messages.put({ userId: g ? null : u.id, groupId: g?.id ?? null, channel: 'app', direction: 'in', kind: 'reaction', body: '', providerId: `${u.id}:${randomUUID()}`, meta: { target, from: u.id } })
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

/** A message as one line on the chat list: its words or what it is (labelOf), and what kind of thing it is. */
export function lineOf(i: ChatItem): { text: string; kind: 'text' | 'photo' | 'video' | 'document' | 'voice' | 'location' | 'email' | 'call' | 'note' } {
  if (i.kind === 'voice') return { text: i.audio?.seconds ? `${Math.floor(i.audio.seconds / 60)}:${String(i.audio.seconds % 60).padStart(2, '0')}` : labelOf(i), kind: 'voice' }
  if (i.kind === 'location') return { text: labelOf(i), kind: 'location' }
  if (i.kind === 'email') return { text: labelOf(i), kind: 'email' }
  if (i.kind === 'note') return { text: i.text, kind: 'note' }
  const f = i.files?.[0]
  if (f && /^image\//.test(f.mime)) return { text: labelOf(i), kind: 'photo' }
  if (f && /^video\//.test(f.mime)) return { text: labelOf(i), kind: 'video' }
  if (f) return { text: labelOf(i), kind: 'document' }
  return { text: i.text, kind: 'text' }
}

/**
 * The chats on the list: Impulse first, then the person's app groups, pinned ones on top and the rest by
 * their newest message. Each comes with its last message as a preview, how many are unread, and how the
 * person keeps it (pinned, muted, archived).
 */
route('GET', '/api/chats', async (_req, res, ctx) => json(res, 200, await chatList(me(ctx))))

/**
 * The Chats list: Impulse first, then the groups, pinned ones first and the rest by their newest message. Also put
 * into the page that opens the app (web/boot.ts), so the list drawn at launch is already the current one.
 */
export async function chatList(u: User) {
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
  // The groups they are the only one in: exiting one of those deletes it, and the list says so before they do.
  const sizes = groups.length ? new Map((await q<{ id: string; n: number }>(`SELECT group_id AS id, count(*)::int AS n FROM group_members WHERE group_id = ANY($1::text[]) GROUP BY 1`, [groups.map(({ g }) => g.id)])).map((r) => [r.id, r.n])) : new Map<string, number>()
  const chats = [
    await row(IMPULSE, 'Impulse', false, and(eq(t.messages.userId, u.id), isNull(t.messages.groupId))!, await busy(u.id)),
    ...(await Promise.all(groups.map(async ({ g }) => ({ ...(await row(g.id, g.name ?? 'Group', true, eq(t.messages.groupId, g.id), await groupBusy(g.id), g.picture)), ...(sizes.get(g.id) === 1 ? { alone: true } : {}) })))),
  ]
  chats.sort((a, b) => (a.id === IMPULSE ? -1 : b.id === IMPULSE ? 1 : (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '') || (b.last?.at ?? '').localeCompare(a.last?.at ?? '')))
  return { chats }
}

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
  const b = body<{ thread?: unknown }>(ctx)
  const g = await threadOf(u, b.thread)
  await markRead(u.id, g ? g.id : IMPULSE)
  json(res, 200, { ok: true })
})

/** Pin, mute, archive, or mark a chat unread (or read), as its row on the list offers. */
route('POST', '/api/chat/state', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ thread?: unknown; pin?: unknown; mute?: unknown; archive?: unknown; unread?: unknown }>(ctx)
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
export async function ownMessage(userId: string, id: unknown): Promise<Row | undefined> {
  if (typeof id !== 'string' || !UUID.test(id)) return undefined
  const [m] = (await orm().select().from(t.messages).where(eq(t.messages.id, id))) as Row[]
  if (!m) return undefined
  if (m.groupId) return (await memberGroup(userId, m.groupId)) ? m : undefined
  return m.userId === userId ? m : undefined
}

route('POST', '/api/chat/star', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ id?: unknown; on?: unknown }>(ctx)
  const m = await ownMessage(u.id, b.id)
  if (!m) throw new AuthError('Not found.', 404)
  await setStar(u.id, m.id, b.on !== false)
  changed.thread(u.id, m.groupId ?? undefined)
  json(res, 200, { ok: true })
})

/** Deletes messages from this person's own Chat. */
route('POST', '/api/chat/delete', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ ids?: unknown }>(ctx)
  // Each message once: hide() writes a row per id in a single statement, and Postgres refuses a statement that
  // changes the same row twice.
  const ids = Array.isArray(b.ids) ? [...new Set(b.ids)].slice(0, 100) : []
  const mine = (await Promise.all(ids.map((id) => ownMessage(u.id, id)))).filter((m): m is Row => !!m)
  if (!mine.length) throw new AuthError('Not found.', 404)
  await hide(u.id, mine.map((m) => m.id))
  for (const thread of new Set(mine.map((m) => m.groupId ?? undefined))) changed.thread(u.id, thread)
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
  if (!key || !linkable(key)) return undefined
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
  const b = body<{ id?: unknown; to?: unknown }>(ctx)
  const m = await ownMessage(u.id, b.id)
  const to = Array.isArray(b.to) ? [...new Set(b.to)].slice(0, 5) : []
  if (!m || !to.length) throw new AuthError('Not found.', 404)
  // Every chat named is checked before anything is sent or counted: one that is missing or not theirs fails the whole
  // forward, rather than after the chats named before it already have their copy.
  const groups = await Promise.all(to.map((thread) => threadOf(u, thread === IMPULSE ? undefined : thread)))
  if (!(await allow(`forward:${u.id}`, ceilings.forwardsPerPersonPerDay(), windows.DAY))) throw new AuthError('Too many forwards today.', 429)
  const meta = (m.meta ?? {}) as Record<string, unknown>
  await ensureAppIdentity(u.id)
  let sent = 0
  for (const g of groups) {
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
  const b = body<{ name?: unknown }>(ctx)
  const name = typeof b.name === 'string' ? b.name.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
  if (!name) throw new AuthError('Give the group a name.')
  if (!(await allow(`groups:${u.id}`, ceilings.newGroupsPerPersonPerDay(), windows.DAY))) throw new AuthError('Too many new groups today.', 429)
  if ((await groupsOf(u.id)) >= ceilings.groupsPerPerson()) throw new AuthError('You are in a great many groups. Leave one to start another.', 409)
  const g = await createGroup(u, name)
  json(res, 200, { id: g.id, invite: inviteLink(g.externalId) })
})

route('POST', '/api/chat/join', async (_req, res, ctx) => {
  const u = open(ctx)
  const b = body<{ code?: unknown }>(ctx)
  if (!(await allow(`join:${u.id}`, ceilings.joinTriesPerPersonPerDay(), windows.DAY))) throw new AuthError('Too many tries today.', 429)
  const g = typeof b.code === 'string' ? await joinGroup(u, b.code) : undefined
  if (!g) throw new AuthError('This invite link is not valid.', 404)
  await ensureAppIdentity(u.id)
  json(res, 200, { id: g.id, name: g.name ?? 'Group' })
})

/**
 * Leaves an app group: the person is no longer a member, the others see that they left, and it is gone from their
 * list. When they were the last one in it, the group is deleted with everything said in it: a group nobody is in
 * can be read by nobody, and left in place it would still open for anyone holding its invite link.
 */
route('POST', '/api/chat/leave', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ thread?: unknown }>(ctx)
  const g = await threadOf(u, b.thread)
  if (!g) throw new AuthError('Not found.', 404)
  const deleted = await tx(async (c) => {
    // Held while it is decided whether anyone is left: a join at the same moment waits for it (joinGroup).
    await c.query(`SELECT 1 FROM groups WHERE id = $1 FOR UPDATE`, [g.id])
    await c.query(`DELETE FROM group_members WHERE group_id = $1 AND user_id = $2`, [g.id, u.id])
    // What this person kept of it (how they kept the chat, their own count of its changes) goes at their exit, by
    // their id, so nothing of the group is left under anyone once the last has gone.
    await c.query(`DELETE FROM chat_state WHERE user_id = $1 AND thread = $2`, [u.id, g.id])
    await c.query(`DELETE FROM chat_versions WHERE owner = $1 AND thread = $2`, [u.id, g.id])
    if ((await c.query(`SELECT 1 FROM group_members WHERE group_id = $1 LIMIT 1`, [g.id])).rows.length) return false
    // Everything kept for the group itself, each through an index: what was said (messages_group_id_created_at_idx;
    // each person's stars and hidden marks go with the messages), its own counters (by owner), what it had planned
    // and any turn still waiting to run (as groups.ts finds them). A file sent into it stays in its sender's own
    // folder, and goes when they delete it or their account.
    await c.query(`DELETE FROM messages WHERE group_id = $1`, [g.id])
    await c.query(`DELETE FROM chat_versions WHERE owner = $1`, [g.id])
    await c.query(`DELETE FROM schedules WHERE kind = 'group' AND payload->>'groupId' = $1`, [g.id])
    await c.query(`DELETE FROM jobs WHERE kind = 'group_turn' AND payload->>'groupId' = $1 AND done_at IS NULL AND locked_at IS NULL`, [g.id])
    await c.query(`DELETE FROM groups WHERE id = $1`, [g.id])
    return true
  })
  if (!deleted) await messages.put({ groupId: g.id, channel: 'app', direction: 'in', kind: 'member_joined', body: `${u.name?.split(' ')[0] ?? 'Someone'} left`, meta: { from: u.id } })
  changed.groups(u.id)
  json(res, 200, { ok: true, ...(deleted ? { deleted: true } : {}) })
})

/**
 * What the owner's own phone reports while the keyboard opens and closes in Chat (the visible area's height
 * and pan, over time), written to the log. No two phones animate the keyboard alike and none can be watched
 * from here; this is how its handling is tuned. Owners only; nothing about the conversation is in it.
 */
route('POST', '/api/chat/diag', async (req, res, ctx) => {
  const u = me(ctx)
  if (!isAdmin(u.phone)) throw new AuthError('Not found.', 404)
  // Read whole and cut when written: a body cut before it is read is no longer JSON. Every body is already held to
  // 5 MB by the server.
  const b = body<Record<string, unknown>>(ctx)
  console.log(`[chat-diag] ${JSON.stringify({ ua: String(req.headers['user-agent'] ?? '').slice(0, 160), ...b }).slice(0, 8000)}`)
  json(res, 200, { ok: true })
})
