// Data access. Plain SQL over the Prisma-migrated tables; each function
// returns plain objects with camelCase keys.
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { one, q } from './pool.ts'
import type { MachineKind, SandboxRegistry } from '../computer/e2b.ts'
import type { PendingQuestions, SeenEvents } from '../gateway/interpret.ts'

export interface User {
  id: string
  phone: string
  name: string | null
  email: string | null
  birthDate: Date | null
  gender: string | null
  country: string | null
  timeZone: string
  language: string | null
  status: 'waitlist' | 'active' | 'deleted'
  homeChannel: string | null
  agentEmail: string | null
  trainingOptIn: boolean
  connectionsOn: boolean
  invitesLeft: number
  invitedBy: string | null
  createdAt: Date
  lastUserMsgAt: Date | null
  lastAgentMsgAt: Date | null
}

const USER_COLS = `id, phone, name, email, birth_date as "birthDate", gender, country, time_zone as "timeZone", language, status,
  home_channel as "homeChannel", agent_email as "agentEmail", training_opt_in as "trainingOptIn", connections_on as "connectionsOn",
  invites_left as "invitesLeft", invited_by as "invitedBy", created_at as "createdAt", last_user_msg_at as "lastUserMsgAt",
  last_agent_msg_at as "lastAgentMsgAt"`

export const users = {
  byId: (id: string) => one<User>(`SELECT ${USER_COLS} FROM users WHERE id = $1`, [id]),
  byPhone: (phone: string) => one<User>(`SELECT ${USER_COLS} FROM users WHERE phone = $1`, [phone]),
  byAgentEmail: (addr: string) => one<User>(`SELECT ${USER_COLS} FROM users WHERE lower(agent_email) = lower($1)`, [addr]),
  async create(phone: string, fields: { country?: string; timeZone?: string; status?: string; invitedBy?: string; agentEmail: string }): Promise<User> {
    const id = randomUUID()
    await q(
      `INSERT INTO users (id, phone, country, time_zone, status, invited_by, agent_email) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, phone, fields.country ?? null, fields.timeZone ?? 'UTC', fields.status ?? 'waitlist', fields.invitedBy ?? null, fields.agentEmail],
    )
    return (await users.byId(id))!
  },
  async update(id: string, fields: Partial<Record<'name' | 'email' | 'birth_date' | 'gender' | 'time_zone' | 'language' | 'status' | 'home_channel' | 'training_opt_in' | 'connections_on' | 'invites_left' | 'phone', unknown>>) {
    const keys = Object.keys(fields)
    if (!keys.length) return
    await q(`UPDATE users SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (fields as Record<string, unknown>)[k])])
  },
  touch: (id: string, who: 'user' | 'agent') =>
    q(`UPDATE users SET ${who === 'user' ? 'last_user_msg_at' : 'last_agent_msg_at'} = now() WHERE id = $1`, [id]),
  active: () => q<User>(`SELECT ${USER_COLS} FROM users WHERE status = 'active'`),
}

export interface Identity {
  id: string
  userId: string
  channel: string
  externalId: string
  bsuid: string | null
  agentAddr: string | null
}
const ID_COLS = `id, user_id as "userId", channel, external_id as "externalId", bsuid, agent_addr as "agentAddr"`

export const identities = {
  /** Finds who sent a message: by the channel's id, or by WhatsApp BSUID when the number is hidden. */
  async find(channel: string, externalId: string | undefined, bsuid?: string): Promise<Identity | undefined> {
    if (externalId) {
      const byId = await one<Identity>(`SELECT ${ID_COLS} FROM identities WHERE channel = $1 AND external_id = $2`, [channel, externalId])
      if (byId) return byId
    }
    if (bsuid) return one<Identity>(`SELECT ${ID_COLS} FROM identities WHERE channel = $1 AND bsuid = $2`, [channel, bsuid])
    return undefined
  },
  forUser: (userId: string) => q<Identity>(`SELECT ${ID_COLS} FROM identities WHERE user_id = $1 ORDER BY created_at`, [userId]),
  async upsert(userId: string, channel: string, externalId: string, extra: { bsuid?: string | undefined; agentAddr?: string | undefined } = {}) {
    await q(
      `INSERT INTO identities (id, user_id, channel, external_id, bsuid, agent_addr) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (channel, external_id) DO UPDATE SET user_id = EXCLUDED.user_id,
         bsuid = COALESCE(EXCLUDED.bsuid, identities.bsuid), agent_addr = COALESCE(EXCLUDED.agent_addr, identities.agent_addr)`,
      [randomUUID(), userId, channel, externalId, extra.bsuid ?? null, extra.agentAddr ?? null],
    )
  },
  /** A WhatsApp user changed number: their BSUID was regenerated; carry the account over. */
  relinkBsuid: (channel: string, previous: string, next: string) =>
    q(`UPDATE identities SET bsuid = $3 WHERE channel = $1 AND bsuid = $2`, [channel, previous, next]),
}

export interface StoredMessage {
  id: string
  userId: string | null
  groupId: string | null
  channel: string
  direction: 'in' | 'out'
  providerId: string | null
  replyTo: string | null
  kind: string
  body: string | null
  meta: Record<string, unknown> | null
  taskId: string | null
  createdAt: Date
}
const MSG_COLS = `id, user_id as "userId", group_id as "groupId", channel, direction, provider_id as "providerId", reply_to as "replyTo",
  kind, body, meta, task_id as "taskId", created_at as "createdAt"`

export const messages = {
  async add(m: Omit<StoredMessage, 'id' | 'createdAt'>): Promise<string> {
    const id = randomUUID()
    await q(
      `INSERT INTO messages (id, user_id, group_id, channel, direction, provider_id, reply_to, kind, body, meta, task_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, m.userId, m.groupId, m.channel, m.direction, m.providerId, m.replyTo, m.kind, m.body, m.meta ? JSON.stringify(m.meta) : null, m.taskId],
    )
    return id
  },
  recent: (userId: string, limit = 40) =>
    q<StoredMessage>(`SELECT * FROM (SELECT ${MSG_COLS} FROM messages WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2) t ORDER BY "createdAt"`, [userId, limit]),
  byProviderId: (providerId: string) => one<StoredMessage>(`SELECT ${MSG_COLS} FROM messages WHERE provider_id = $1`, [providerId]),
  search: (userId: string, text: string, limit = 20) =>
    q<StoredMessage>(`SELECT ${MSG_COLS} FROM messages WHERE user_id = $1 AND body ILIKE $2 ORDER BY created_at DESC LIMIT $3`, [userId, `%${text}%`, limit]),
}

export interface Job {
  id: string
  kind: string
  userId: string | null
  payload: Record<string, unknown>
  attempts: number
}

export const jobs = {
  async add(kind: string, userId: string | null, payload: Record<string, unknown>, runAt?: Date, c?: PoolClient): Promise<string> {
    const id = randomUUID()
    const sql = `INSERT INTO jobs (id, kind, user_id, payload, run_at) VALUES ($1,$2,$3,$4,$5)`
    const params = [id, kind, userId, JSON.stringify(payload), runAt ?? new Date()]
    if (c) await c.query(sql, params)
    else await q(sql, params)
    return id
  },
  /**
   * Claims the next due job. A job whose worker stopped heartbeating for two
   * minutes is reclaimed. task_run jobs are never retried automatically: a
   * task may have placed an order before it died, so the task runner checks
   * what happened instead (R15.3). One agent turn per user at a time.
   */
  async claim(worker: string): Promise<Job | undefined> {
    return one<Job>(
      `UPDATE jobs SET locked_at = now(), heartbeat_at = now(), locked_by = $1, attempts = attempts + 1
       WHERE id = (
         SELECT j.id FROM jobs j
         WHERE j.done_at IS NULL AND j.run_at <= now()
           AND (j.locked_at IS NULL OR j.heartbeat_at < now() - interval '2 minutes')
           AND j.attempts < CASE WHEN j.kind = 'task_run' THEN 1 ELSE 5 END
           AND NOT (j.kind = 'agent_turn' AND EXISTS (
             SELECT 1 FROM jobs o WHERE o.user_id = j.user_id AND o.kind = 'agent_turn' AND o.done_at IS NULL
               AND o.locked_at IS NOT NULL AND o.heartbeat_at >= now() - interval '2 minutes' AND o.id <> j.id))
         ORDER BY j.run_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1)
       RETURNING id, kind, user_id as "userId", payload, attempts`,
      [worker],
    )
  },
  heartbeat: (id: string) => q(`UPDATE jobs SET heartbeat_at = now() WHERE id = $1`, [id]),
  /** task_run jobs whose worker died mid-task (never retried; the runner reports them). */
  orphanedTasks: () =>
    q<Job>(`SELECT id, kind, user_id as "userId", payload, attempts FROM jobs WHERE kind = 'task_run' AND done_at IS NULL
      AND locked_at IS NOT NULL AND heartbeat_at < now() - interval '2 minutes'`),
  done: (id: string) => q(`UPDATE jobs SET done_at = now(), locked_at = NULL WHERE id = $1`, [id]),
  failed: (id: string, error: string, retryInMs: number) =>
    q(`UPDATE jobs SET locked_at = NULL, error = $2, run_at = now() + ($3 || ' milliseconds')::interval WHERE id = $1`, [id, error.slice(0, 2000), String(retryInMs)]),
  pending: (userId: string, kind: string) =>
    q<Job>(`SELECT id, kind, user_id as "userId", payload, attempts FROM jobs WHERE user_id = $1 AND kind = $2 AND done_at IS NULL`, [userId, kind]),
}

export interface Task {
  id: string
  userId: string
  title: string
  instructions: string | null
  status: 'running' | 'waiting_on_user' | 'done' | 'failed' | 'cancelled'
  startedBy: string | null
  channel: string | null
  notes: string | null
  result: string | null
  waitingFor: string | null
  nudgedAt: Date | null
  createdAt: Date
  updatedAt: Date
}
const TASK_COLS = `id, user_id as "userId", title, instructions, status, started_by as "startedBy", channel, notes, result, waiting_for as "waitingFor",
  nudged_at as "nudgedAt", created_at as "createdAt", updated_at as "updatedAt"`

export const tasks = {
  async create(userId: string, title: string, startedBy: string | null, channel: string | null, instructions: string | null = null): Promise<Task> {
    const id = randomUUID()
    await q(`INSERT INTO tasks (id, user_id, title, started_by, channel, instructions) VALUES ($1,$2,$3,$4,$5,$6)`, [id, userId, title, startedBy, channel, instructions])
    return (await tasks.byId(id))!
  },
  byId: (id: string) => one<Task>(`SELECT ${TASK_COLS} FROM tasks WHERE id = $1`, [id]),
  open: (userId: string) => q<Task>(`SELECT ${TASK_COLS} FROM tasks WHERE user_id = $1 AND status IN ('running','waiting_on_user') ORDER BY created_at`, [userId]),
  recent: (userId: string, limit = 10) => q<Task>(`SELECT ${TASK_COLS} FROM tasks WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2`, [userId, limit]),
  update: (id: string, f: Partial<Record<'status' | 'notes' | 'result' | 'waiting_for' | 'nudged_at' | 'title', unknown>>) => {
    const keys = Object.keys(f)
    return q(`UPDATE tasks SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [id, ...keys.map((k) => (f as Record<string, unknown>)[k])])
  },
  /** Tasks blocked on the user for over `ms`, not yet nudged (R9.10). */
  needingNudge: (ms: number) =>
    q<Task>(`SELECT ${TASK_COLS} FROM tasks WHERE status = 'waiting_on_user' AND nudged_at IS NULL AND updated_at < now() - ($1 || ' milliseconds')::interval`, [String(ms)]),
}

export const questions = {
  async add(f: { userId: string; taskId?: string | null; messageId: string; threadKey: string; text: string; kind?: string; meta?: unknown }): Promise<string> {
    const id = randomUUID()
    await q(`INSERT INTO questions (id, user_id, task_id, message_id, thread_key, text, kind, meta) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [
      id, f.userId, f.taskId ?? null, f.messageId, f.threadKey, f.text, f.kind ?? 'confirm', f.meta ? JSON.stringify(f.meta) : null,
    ])
    return id
  },
  answer: (id: string, yes: boolean) => q(`UPDATE questions SET answer = $2, answered_at = now() WHERE id = $1`, [id, yes]),
  byId: (id: string) => one<{ id: string; userId: string; taskId: string | null; text: string; kind: string; meta: unknown; answer: boolean | null }>(
    `SELECT id, user_id as "userId", task_id as "taskId", text, kind, meta, answer FROM questions WHERE id = $1`, [id]),
}

/** The gateway's PendingQuestions, backed by the questions table. */
export const pendingQuestions: PendingQuestions = {
  find: (threadKey, messageId) => one<{ id: string }>(`SELECT id FROM questions WHERE thread_key = $1 AND message_id = $2 AND answer IS NULL`, [threadKey, messageId]),
}

/** The gateway's SeenEvents, backed by seen_events (insert wins once). */
export const seenEvents: SeenEvents = {
  async firstTime(id) {
    const r = await q(`INSERT INTO seen_events (id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id`, [id])
    return r.length === 1
  },
}

/** E2B sandbox registry in Postgres (src/computer/e2b.ts SandboxRegistry). */
export class PgSandboxRegistry implements SandboxRegistry {
  async token(sandboxId: string) {
    return (await one<{ token: string | null }>(`SELECT token FROM sandboxes WHERE id = $1`, [sandboxId]))?.token ?? undefined
  }
  async setToken(sandboxId: string, token: string) {
    await q(`INSERT INTO sandboxes (id, token) VALUES ($1,$2) ON CONFLICT (id) DO UPDATE SET token = EXCLUDED.token`, [sandboxId, token])
  }
  async primary(userId: string, kind: MachineKind) {
    return (await one<{ id: string }>(`SELECT id FROM sandboxes WHERE user_id = $1 AND kind = $2 AND "primary" ORDER BY created_at DESC LIMIT 1`, [userId, kind]))?.id
  }
  async setPrimary(userId: string, kind: MachineKind, sandboxId: string) {
    await q(`UPDATE sandboxes SET "primary" = false WHERE user_id = $1 AND kind = $2`, [userId, kind])
    await q(
      `INSERT INTO sandboxes (id, user_id, kind, "primary") VALUES ($1,$2,$3,true)
       ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, kind = EXCLUDED.kind, "primary" = true`,
      [sandboxId, userId, kind],
    )
  }
}

export interface MemoryNote {
  id: string
  kind: string
  subject: string | null
  text: string
  updatedAt: Date
}
export const memory = {
  async add(userId: string, kind: string, text: string, subject?: string): Promise<string> {
    const id = randomUUID()
    await q(`INSERT INTO memory_notes (id, user_id, kind, subject, text) VALUES ($1,$2,$3,$4,$5)`, [id, userId, kind, subject ?? null, text])
    return id
  },
  update: (userId: string, id: string, text: string) => q(`UPDATE memory_notes SET text = $3, updated_at = now() WHERE id = $2 AND user_id = $1`, [userId, id, text]),
  remove: (userId: string, id: string) => q(`DELETE FROM memory_notes WHERE id = $2 AND user_id = $1`, [userId, id]),
  rules: (userId: string) => q<MemoryNote>(`SELECT id, kind, subject, text, updated_at as "updatedAt" FROM memory_notes WHERE user_id = $1 AND kind = 'rule' ORDER BY created_at`, [userId]),
  /** Simple relevance: notes whose words overlap the query, newest first. */
  search: (userId: string, query: string, limit = 15) => {
    const words = query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)?.slice(0, 12) ?? []
    if (!words.length) return q<MemoryNote>(`SELECT id, kind, subject, text, updated_at as "updatedAt" FROM memory_notes WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2`, [userId, limit])
    return q<MemoryNote>(
      `SELECT id, kind, subject, text, updated_at as "updatedAt",
         (SELECT count(*) FROM unnest($2::text[]) w WHERE lower(coalesce(subject,'') || ' ' || text) LIKE '%' || w || '%') AS score
       FROM memory_notes WHERE user_id = $1 ORDER BY score DESC, updated_at DESC LIMIT $3`,
      [userId, words, limit],
    )
  },
  all: (userId: string) => q<MemoryNote>(`SELECT id, kind, subject, text, updated_at as "updatedAt" FROM memory_notes WHERE user_id = $1 ORDER BY kind, updated_at`, [userId]),
}

export interface AgentEvent {
  id: string
  kind: string
  payload: Record<string, unknown>
  createdAt: Date
}

export const events = {
  /**
   * Records something the user's agent should react to and wakes it. Only
   * one wake waits per user: events arriving while one waits join it.
   */
  async add(userId: string, kind: string, payload: Record<string, unknown>, opts: { at?: Date } = {}): Promise<string> {
    const id = randomUUID()
    await q(`INSERT INTO events (id, user_id, kind, payload) VALUES ($1,$2,$3,$4)`, [id, userId, kind, JSON.stringify(payload)])
    await events.wake(userId, opts.at)
    return id
  },
  async wake(userId: string, at?: Date) {
    // Only a wake that can still run counts; one that failed 5 times never will.
    const waiting = await one(`SELECT id FROM jobs WHERE user_id = $1 AND kind = 'agent_turn' AND done_at IS NULL AND locked_at IS NULL AND attempts < 5`, [userId])
    if (!waiting) await jobs.add('agent_turn', userId, {}, at)
  },
  /** Unconsumed events, oldest first, left unconsumed (a failed turn must not lose them). */
  pending: (userId: string) =>
    q<AgentEvent>(`SELECT id, kind, payload, created_at as "createdAt" FROM events WHERE user_id = $1 AND consumed_at IS NULL ORDER BY created_at`, [userId]),
  /** Marks events handled, after the turn that read them succeeded. */
  consume: (ids: string[]) => (ids.length ? q(`UPDATE events SET consumed_at = now() WHERE id = ANY($1::text[])`, [ids]) : Promise.resolve([])),
  /** Takes every unconsumed event for a user, oldest first, marking them consumed. */
  take: (userId: string) =>
    q<AgentEvent>(`UPDATE events SET consumed_at = now() WHERE id IN (SELECT id FROM events WHERE user_id = $1 AND consumed_at IS NULL ORDER BY created_at FOR UPDATE SKIP LOCKED)
      RETURNING id, kind, payload, created_at as "createdAt"`, [userId]).then((r) => r.sort((a, b) => +a.createdAt - +b.createdAt)),
}

export const spend = {
  add: (f: { userId?: string | null; model: string; purpose: string; inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number; usd: number }) =>
    q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
      randomUUID(), f.userId ?? null, f.model, f.purpose, f.inputTokens, f.outputTokens, f.cacheRead, f.cacheWrite, f.usd,
    ]),
  total: async (since?: Date) => Number((await one<{ usd: number }>(`SELECT coalesce(sum(usd),0) AS usd FROM spend WHERE created_at >= $1`, [since ?? new Date(0)]))?.usd ?? 0),
}
