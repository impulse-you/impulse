// Threads in a person's own chat with Impulse, in the Impulse app (issue #374), as in Instinct's app. Replying to a
// message starts a thread on it, and what is sent in a thread stays in it. Impulse names a thread once it has a few
// messages, and named threads are listed as the person's conversations.
//
// In code a thread is a "topic": "thread" already names a whole chat everywhere (the person's own, or a group's).
// How many messages a thread has and when it was last used are read from messages through
// messages_topic_id_created_at, never kept on the topic, so no row is written again for every message.
import { and, eq, inArray, isNull, ne } from 'drizzle-orm'
import { decideLater } from '../agent/claude.ts'
import { one, orm, q } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { changed } from '../db/changes.ts'
import { messages, tasks, users, type Job } from '../db/repo.ts'
import { sensitive } from '../memory/sensitive.ts'

/** The job that takes a thread's name, once the batch has it (decideLater). */
export const TOPIC_NAMED = 'topic_named'
/** A thread is named once it has this many messages, its first included. */
export const NAME_AT = 4
/** The kinds of message a thread can start on: what the person and Impulse say in the chat. A mail never is. */
const ROOT_KINDS = ['text', 'voice_note', 'location']

export class TopicError extends Error {}

/**
 * The thread a message the person is sending belongs to, from what the app sent with it: `topic`, a thread of theirs,
 * or `startOn`, a message of their own chat they replied to. Replying to a message already in a thread joins that
 * thread. Otherwise the thread is made, once however many replies race to make it: the message replied to holds
 * one thread at most (topics_root_id), and it joins the thread only if it is in none.
 */
export async function topicFor(userId: string, o: { topic?: unknown; startOn?: unknown }): Promise<string | undefined> {
  if (o.topic !== undefined && o.topic !== null && o.topic !== '') {
    if (typeof o.topic !== 'string' || o.topic.length > 64) throw new TopicError('Not found.')
    const own = await one(`SELECT 1 FROM topics WHERE id = $1 AND user_id = $2`, [o.topic, userId])
    if (!own) throw new TopicError('Not found.')
    return o.topic
  }
  if (o.startOn === undefined || o.startOn === null || o.startOn === '') return undefined
  if (typeof o.startOn !== 'string' || o.startOn.length > 64) throw new TopicError('Not found.')
  const [root] = await orm().select({ id: t.messages.id, topicId: t.messages.topicId }).from(t.messages)
    .where(and(eq(t.messages.id, o.startOn), eq(t.messages.userId, userId), isNull(t.messages.groupId), inArray(t.messages.kind, ROOT_KINDS), ne(t.messages.channel, 'email')))
  if (!root) throw new TopicError('Not found.')
  if (root.topicId) return root.topicId
  await q(`INSERT INTO topics (id, user_id, root_id) VALUES (gen_random_uuid()::text, $1, $2) ON CONFLICT (root_id) DO NOTHING`, [userId, root.id])
  const made = await one<{ id: string }>(`SELECT id FROM topics WHERE root_id = $1`, [root.id])
  if (!made) throw new TopicError('Not found.')
  await messages.joinTopic(userId, root.id, made.id)
  // A race lost to a message sent in another thread meanwhile is not possible: a message is sent into a thread only
  // by naming it, and this root was in none. Read back all the same, so both replies name the one it is in.
  const now = await one<{ topic_id: string | null }>(`SELECT topic_id FROM messages WHERE id = $1`, [root.id])
  return now?.topic_id ?? made.id
}

/** The thread work started in reports back to: that of the message that started it. */
export async function taskTopic(userId: string, taskId: string): Promise<string | undefined> {
  const task = await tasks.byId(taskId).catch(() => undefined)
  if (!task?.startedBy || task.userId !== userId) return undefined
  return (await messages.byProviderIdFor(userId, task.startedBy))?.topicId ?? undefined
}

/**
 * The thread a wake answers in: that of the newest message that woke it, when it was written in a thread in the app,
 * or else that of the work it reports on (taskTopic). A wake started by a message outside a thread answers outside.
 */
export async function wakeTopic(userId: string, evs: Array<{ kind: string; payload: unknown }>): Promise<string | undefined> {
  const last = [...evs].reverse().find((e) => e.kind === 'message' || e.kind === 'answer')
  if (last) {
    const p = last.payload as { channel?: string; topic?: unknown } | null
    return p?.channel === 'app' && typeof p.topic === 'string' ? p.topic : undefined
  }
  const work = evs.find((e) => e.kind === 'task_done' || e.kind === 'task_failed' || e.kind === 'task_waiting')
  const taskId = (work?.payload as { taskId?: unknown } | null)?.taskId
  return typeof taskId === 'string' ? taskTopic(userId, taskId) : undefined
}

/** The messages of one thread, oldest first, for the context of a wake in it. */
export async function topicMessages(topicId: string, limit = 30): Promise<Array<{ direction: string; kind: string; body: string | null; createdAt: Date; providerId: string | null }>> {
  const rows = await q<{ direction: string; kind: string; body: string | null; created_at: Date; provider_id: string | null }>(
    `SELECT direction, kind, body, created_at, provider_id FROM messages WHERE topic_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [topicId, limit],
  )
  return rows.reverse().map((r) => ({ direction: r.direction, kind: r.kind, body: r.body, createdAt: r.created_at, providerId: r.provider_id }))
}

/** Each thread's name and how many messages it has, for the threads a page of the chat shows. */
export async function topicsOf(ids: string[]): Promise<Map<string, { id: string; name?: string; count: number }>> {
  const out = new Map<string, { id: string; name?: string; count: number }>()
  if (!ids.length) return out
  const rows = await q<{ id: string; name: string | null; n: number }>(
    `SELECT tp.id, tp.name, (SELECT count(*)::int FROM messages m WHERE m.topic_id = tp.id) AS n FROM topics tp WHERE tp.id = ANY($1::text[])`,
    [[...new Set(ids)]],
  )
  for (const r of rows) out.set(r.id, { id: r.id, ...(r.name ? { name: r.name } : {}), count: r.n })
  return out
}

/** How many threads the list reads at most: a person's newest, by when each was started (topics_user_id_created_at). */
const LIST_MAX = 200

/**
 * The person's named threads, the one used last first. The list reads the newest threads by when they started (an
 * index read) and orders those by their last message (one index read each), so it never reads every thread.
 */
export async function listTopics(userId: string): Promise<Array<{ id: string; name: string; count: number; at: string }>> {
  const rows = await q<{ id: string; name: string; n: number; at: Date }>(
    `SELECT tp.id, tp.name, l.n, l.at FROM (SELECT id, name FROM topics WHERE user_id = $1 AND name IS NOT NULL ORDER BY created_at DESC LIMIT ${LIST_MAX}) tp
     CROSS JOIN LATERAL (SELECT count(*)::int AS n, max(created_at) AS at FROM messages m WHERE m.topic_id = tp.id) l
     WHERE l.n > 0 ORDER BY l.at DESC`,
    [userId],
  )
  return rows.map((r) => ({ id: r.id, name: r.name, count: r.n, at: r.at.toISOString() }))
}

const NAME_RULE = `You name a thread of messages between a person and Impulse, their assistant, so they can find it again in a list of their conversations.
Give a name of two to five plain words that says what the thread is about, in the language the messages are written in, like a subject line ("Friday dinner", "Flights to Rome in May").
No quotes, no punctuation at the end, no emoji. Never put a number, code, password, card or account detail, or a health detail in the name.`
const NAME_SCHEMA = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false }

/**
 * Asks for a thread's name once it has NAME_AT messages and none yet. Every writer of a message in a thread calls it
 * (messages.put), the person's and Impulse's alike. The ask is claimed in the same statement that counts, so two
 * messages arriving together ask once. Nobody waits on the name, so it goes through the batch at half price.
 */
export async function maybeName(userId: string, topicId: string): Promise<void> {
  const claimed = await one<{ id: string }>(
    `UPDATE topics SET name_asked_at = now() WHERE id = $1 AND user_id = $2 AND name IS NULL AND name_asked_at IS NULL
       AND (SELECT count(*) FROM (SELECT 1 FROM messages WHERE topic_id = $1 LIMIT ${NAME_AT}) x) >= ${NAME_AT} RETURNING id`,
    [topicId, userId],
  )
  if (!claimed) return
  const said = await q<{ direction: string; body: string | null }>(
    `SELECT direction, body FROM messages WHERE topic_id = $1 AND kind IN ('text', 'voice_note', 'location') ORDER BY created_at LIMIT 12`,
    [topicId],
  )
  const input = said.map((m) => `${m.direction === 'in' ? 'Them' : 'Impulse'}: ${(m.body ?? '').replace(/\s+/g, ' ').slice(0, 400)}`).join('\n')
  await decideLater({ userId, purpose: 'topic_name', system: NAME_RULE, input, schema: NAME_SCHEMA, then: TOPIC_NAMED, payload: { topicId } })
}

/** A name as kept: plain words, at most six, nothing private. Undefined when nothing fit is left. */
export function nameOf(raw: string): string | undefined {
  const words = raw.replace(/["“”'‘’«»]/g, '').replace(/[:;.!?,—–]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean).slice(0, 6)
  const name = words.join(' ').slice(0, 60).trim()
  if (!name || sensitive(name) || /\d{4}/.test(name.replace(/\s/g, ''))) return undefined
  return name
}

/** Takes a thread's name from the batch's answer: kept only if the thread is still unnamed and its owner still here. */
export async function topicNamed(job: Job): Promise<void> {
  const p = job.payload as { topicId?: string; result?: { name?: unknown } }
  if (!job.userId || !p.topicId) return
  const u = await users.byId(job.userId)
  if (!u || u.status === 'deleted') return
  const name = typeof p.result?.name === 'string' ? nameOf(p.result.name) : undefined
  if (!name) return
  const set = await one(`UPDATE topics SET name = $3 WHERE id = $1 AND user_id = $2 AND name IS NULL RETURNING 1`, [p.topicId, job.userId, name])
  // The name shows under the thread's messages and in the list: the chat has changed for every screen open on it.
  if (set) changed.thread(job.userId)
}
