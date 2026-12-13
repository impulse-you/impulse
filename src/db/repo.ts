// Data access, typed with Drizzle over src/db/schema.ts. Rows come back in
// camelCase with the column types the schema declares. The job claim stays
// hand-written SQL (row locking and the one-wake-per-user rule).
import { randomUUID } from 'node:crypto'
import { canonicalZone } from '../zones.ts'
import { queryWords, topicWords } from '../memory/terms.ts'
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, isNull, lt, ne, notInArray, sql, lte } from 'drizzle-orm'
import { db, one, orm, q, tx } from './pool.ts'
import { changed } from './changes.ts'
import { SUGGESTED_DAYS, SUGGESTED_OPEN, type TaskStatus } from '../../shared/task.ts'
import { jobsQueued } from './wake.ts'
import { THREAD_LOCKS } from './locks.ts'
import { QUIET_FROM, QUIET_UNTIL } from '../agent/policy.ts'
import * as t from './schema.ts'
import type { MachineKind, SandboxRegistry, SweepFacts } from '../computer/e2b.ts'
import { seal, unseal } from '../vault/kms.ts'
import type { PendingQuestions, SeenEvents } from '../gateway/interpret.ts'

/**
 * Events that come from Impulse itself, not from anything the person is waiting on: its reminders, letting go,
 * check-ins. Their wakes are claimed after everyone else's, so a busy spell delays them, not replies.
 */
const BACKGROUND = new Set(['nudge', 'let_go', 'initiative'])
/**
 * The priority of Impulse's own work that has a moment to keep: check-ins, the evening note, and the wakes they
 * lead to. Claimed after replies (0), and counted by the autoscaler, so it never misses its hour for want of copies.
 */
export const TIMELY = 1
/**
 * The priority of bulk background jobs (habits, reading mail and calendars): claimed after replies (0) and after
 * the check-ins that have a moment to keep (1), so a backlog of them never makes an evening note miss its hour.
 */
export const BULK = 2
/** How many rows a background pass takes at once. The next pass, seconds later, takes the next ones. */
const BATCH = 500
const TASK_COLS = `t.id, t.user_id AS "userId", t.title, t.status, t.started_by AS "startedBy", t.channel, t.notes, t.result, t.waiting_for AS "waitingFor", t.nudged_at AS "nudgedAt", t.created_at AS "createdAt", t.updated_at AS "updatedAt", t.instructions`
const LOOP_COLS = `l.id, l.user_id AS "userId", l.about, l.need, l.reply_to AS "replyTo", l.channel, l.opened_at AS "openedAt", l.nudged_at AS "nudgedAt", l.closed_at AS "closedAt", l.outcome`
/**
 * "Really active" (#304): the one rule for who gets Google push and how often their accounts are looked at, written
 * once here for every pass to share. Someone is really active when they used Impulse this week (a message to it, a
 * call or a group message: USED_AT within 7 days) and either wrote on at least ACTIVE_DAYS of the last 30 local days
 * (`active_days`, kept by the nightly day job) or joined less than 30 days ago, so nobody's first weeks are slower
 * than before. The use this week comes first, so a stale count never keeps a quiet person in. Until the nightly
 * job has counted someone (`active_at` is null), their last use alone decides, so nobody who used it this week
 * loses their reads the day this ships.
 */
export const ACTIVE_DAYS = 8
/** How recent a use keeps someone really active. */
export const ACTIVE_WITHIN_DAYS = 7
/** How recent a use keeps someone read at all (once a day when not really active). */
export const RECENT_WITHIN_DAYS = 30
/**
 * When the person last used Impulse, as SQL over the users row aliased `u`: a message to it, a call, a group message
 * (users.touch). Rows from before last_used_at was kept fall back to their last message.
 */
const USED_AT = (u: string) => `greatest(${u}.last_used_at, ${u}.last_user_msg_at)`
/** The really-active rule as SQL, over the users row aliased `u`, as of `now` (a timestamp expression). */
export const reallyActiveSql = (u: string, now: string) =>
  `(${USED_AT(u)} > ${now}::timestamp - interval '${ACTIVE_WITHIN_DAYS} days' AND (${u}.active_at IS NULL OR ${u}.active_days >= ${ACTIVE_DAYS} OR ${u}.created_at > ${now}::timestamp - interval '30 days'))`
/**
 * Whether the person wrote within RECENT_WITHIN_DAYS, as SQL over the users row aliased `u`: false, never null, for
 * someone who never wrote. Impulse's own background work (habits, check-ins, the evening look, the regular look) is
 * for these people only, so a dormant account costs nothing; users.touch brings someone back the moment they write.
 */
export const recentSql = (u: string, now: string) => `coalesce(${USED_AT(u)} > ${now}::timestamp - interval '${RECENT_WITHIN_DAYS} days', false)`
/** How far a pass moves someone who has not written this month: they are read again about once a week, for nothing. */
const DORMANT_WAIT = `interval '7 days'`
/** Whether this person is really active (see reallyActiveSql). One read by primary key. */
export async function reallyActive(userId: string, now = new Date()): Promise<boolean> {
  return !!(await one(`SELECT 1 FROM users u WHERE u.id = $1 AND ${reallyActiveSql('u', '$2')}`, [userId, now]))
}

/** Active people whose stored zone the database does not know: for them "daytime" would silently mean UTC. Should always be empty. */
export async function unknownZones(): Promise<Array<{ id: string; timeZone: string }>> {
  return q<{ id: string; timeZone: string }>(`SELECT id, time_zone AS "timeZone" FROM users WHERE status = 'active' AND time_zone NOT IN (SELECT name FROM pg_timezone_names) LIMIT 50`)
}

/**
 * True outside the person's quiet hours (agent/policy.ts QUIET_FROM and QUIET_UNTIL; an unknown zone counts as UTC).
 * `$NOW` is the moment. For what Impulse starts itself and can as well say in the morning.
 */
const AWAKE = `extract(hour from ($NOW::timestamptz at time zone (case when u.time_zone in (select name from pg_timezone_names) then u.time_zone else 'UTC' end))) between ${QUIET_UNTIL} and ${QUIET_FROM - 1}`
/** True in the person's daytime (09:00 to 20:59 in their time zone; an unknown zone counts as UTC). `$NOW` is the moment. */
const DAYTIME = `extract(hour from ($NOW::timestamptz at time zone (case when u.time_zone in (select name from pg_timezone_names) then u.time_zone else 'UTC' end))) between 9 and 20`

const first = <T>(rows: T[]): T | undefined => rows[0]
/** The pool, or one connection holding a transaction open. */
export type Querier = Pick<ReturnType<typeof db>, 'query'>

// ---- Users -----------------------------------------------------------------

export type User = Omit<typeof t.users.$inferSelect, 'status'> & { status: 'waitlist' | 'active' | 'deleted' }
export type UserFields = Partial<Pick<typeof t.users.$inferInsert, 'name' | 'email' | 'birthDate' | 'gender' | 'timeZone' | 'language' | 'status' | 'appInstalledAt' | 'appSeenAt' | 'homeChannel' | 'channelChoice' | 'proactive' | 'trainingOptIn' | 'connectionsOn' | 'invitesLeft' | 'phone' | 'country' | 'autopayLimit' | 'autopayCurrency' | 'nextDayAt' | 'activeDays' | 'activeAt' | 'profileDueAt' | 'signupPlace'>>

export const users = {
  byId: async (id: string) => first(await orm().select().from(t.users).where(eq(t.users.id, id))) as User | undefined,
  byPhone: async (phone: string) => first(await orm().select().from(t.users).where(eq(t.users.phone, phone))) as User | undefined,
  byAgentEmail: async (addr: string) => first(await orm().select().from(t.users).where(sql`lower(${t.users.agentEmail}) = lower(${addr})`)) as User | undefined,
  async create(phone: string, fields: { country?: string; timeZone?: string; status?: string; invitedBy?: string; agentEmail: string }): Promise<User> {
    const [u] = await orm()
      .insert(t.users)
      .values({ phone, country: fields.country ?? null, timeZone: canonicalZone(fields.timeZone) ?? 'UTC', status: fields.status ?? 'waitlist', invitedBy: fields.invitedBy ?? null, agentEmail: fields.agentEmail })
      .returning()
    return u as User
  },
  async update(id: string, fields: UserFields) {
    if (!Object.keys(fields).length) return
    // A zone is always stored under the name the database knows (see zones.ts); one that is no zone at all is not stored.
    if (fields.timeZone !== undefined) {
      const zone = canonicalZone(fields.timeZone)
      if (zone) fields = { ...fields, timeZone: zone }
      else { const { timeZone: _, ...rest } = fields; fields = rest }
      if (!Object.keys(fields).length) return
    }
    // Their next check-in and evening were worked out on their old clock (or while they were not active): the
    // passes look again at once and work them out afresh.
    const again = fields.timeZone !== undefined || fields.status !== undefined ? { nextInitiativeAt: sql`'epoch'`, nextEveningAt: sql`'epoch'` } : {}
    await orm().update(t.users).set({ ...fields, ...again }).where(eq(t.users.id, id))
  },
  /**
   * Changes some of the person's preferences (the `proactive` JSON, which holds the pace they set and the voice
   * they chose) and keeps the rest, in one statement, so saving one never loses another. A key given as null is
   * removed, and preferences left empty are stored as nothing.
   */
  async setPrefs(id: string, patch: Record<string, unknown>) {
    const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null && v !== undefined))
    let kept = sql`coalesce(${t.users.proactive}, '{}'::jsonb)`
    for (const k of Object.keys(patch).filter((k) => !(k in set))) kept = sql`(${kept} - ${k}::text)`
    await orm().update(t.users).set({ proactive: sql`nullif(${kept} || ${JSON.stringify(set)}::jsonb, '{}'::jsonb)` }).where(eq(t.users.id, id))
  },
  /**
   * Notes when the person (or Impulse) last wrote, or that the person used Impulse another way.
   * - 'user': they wrote to Impulse. Both last_user_msg_at (what waits on their answer reads it: the nudges and
   *   WhatsApp's 24 hours) and last_used_at.
   * - 'use': they used it without writing to it: a call from a number the network vouches for, a message in a group.
   *   Only last_used_at, so someone who ignored two check-ins and then posts in a family group has not answered them.
   * - 'agent': Impulse wrote to them.
   * Use after a quiet week also puts their Google accounts first in line for the background read (connect/observe.ts),
   * in the same statement: someone dormant is not read at all, and someone quiet for a week may have just become
   * really active again. Someone who had not used it this month is brought back at once in the habits, check-in,
   * evening and morning brief passes too, which had moved them a week at a time (recentSql), so nobody waits for Impulse to be itself
   * again. The check is on the use before this event, so for everyone who used it this week it is a constant false
   * and touches nothing more. One statement per event either way.
   */
  async touch(id: string, who: 'user' | 'use' | 'agent') {
    if (who === 'agent') return void (await orm().update(t.users).set({ lastAgentMsgAt: new Date() }).where(eq(t.users.id, id)))
    await q(`WITH was AS (SELECT ${USED_AT('users')} AS at FROM users WHERE id = $1),
        wrote AS (UPDATE users SET last_used_at = $2,${who === 'user' ? ' last_user_msg_at = $2,' : ''}
            next_habits_at = CASE WHEN ${recentSql('users', '$2')} THEN next_habits_at ELSE least(next_habits_at, $2) END,
            next_initiative_at = CASE WHEN ${recentSql('users', '$2')} THEN next_initiative_at ELSE least(next_initiative_at, $2) END,
            next_evening_at = CASE WHEN ${recentSql('users', '$2')} THEN next_evening_at ELSE least(next_evening_at, $2) END,
            next_brief_at = CASE WHEN ${recentSql('users', '$2')} THEN next_brief_at ELSE least(next_brief_at, $2) END
          WHERE id = $1)
      UPDATE connectors SET indexed_at = NULL WHERE user_id = $1 AND provider = 'google'
        AND (SELECT coalesce(at, '-infinity'::timestamp) FROM was) < $2::timestamp - interval '${ACTIVE_WITHIN_DAYS} days'`, [id, new Date()])
  },
  active: async () => (await orm().select().from(t.users).where(eq(t.users.status, 'active'))) as User[],
}

// ---- Identities ------------------------------------------------------------

export type Identity = Pick<typeof t.identities.$inferSelect, 'id' | 'userId' | 'channel' | 'externalId' | 'bsuid' | 'agentAddr'>
const ID = { id: t.identities.id, userId: t.identities.userId, channel: t.identities.channel, externalId: t.identities.externalId, bsuid: t.identities.bsuid, agentAddr: t.identities.agentAddr }

export const identities = {
  /** Finds who sent a message: by the channel's id, or by WhatsApp BSUID when the number is hidden. */
  async find(channel: string, externalId: string | undefined, bsuid?: string): Promise<Identity | undefined> {
    if (externalId) {
      const byId = first(await orm().select(ID).from(t.identities).where(and(eq(t.identities.channel, channel), eq(t.identities.externalId, externalId))))
      if (byId) return byId
    }
    if (bsuid) return first(await orm().select(ID).from(t.identities).where(and(eq(t.identities.channel, channel), eq(t.identities.bsuid, bsuid))))
    return undefined
  },
  forUser: (userId: string) => orm().select(ID).from(t.identities).where(eq(t.identities.userId, userId)).orderBy(asc(t.identities.createdAt)),
  async upsert(userId: string, channel: string, externalId: string, extra: { bsuid?: string | undefined; agentAddr?: string | undefined } = {}) {
    await orm()
      .insert(t.identities)
      .values({ userId, channel, externalId, bsuid: extra.bsuid ?? null, agentAddr: extra.agentAddr ?? null })
      .onConflictDoUpdate({
        target: [t.identities.channel, t.identities.externalId],
        set: { userId: sql`excluded.user_id`, bsuid: sql`coalesce(excluded.bsuid, ${t.identities.bsuid})`, agentAddr: sql`coalesce(excluded.agent_addr, ${t.identities.agentAddr})` },
      })
  },
  /**
   * Links an address someone typed to their account, unless another account already has it, and says whether
   * it is theirs now. Typing an address proves nothing, so one linked to someone else is never moved by it:
   * that would send the other person's messages to whoever typed it.
   */
  async claim(userId: string, channel: string, externalId: string): Promise<boolean> {
    const r = await orm()
      .insert(t.identities)
      .values({ userId, channel, externalId })
      .onConflictDoUpdate({ target: [t.identities.channel, t.identities.externalId], set: { userId }, setWhere: eq(t.identities.userId, userId) })
      .returning({ id: t.identities.id })
    return r.length === 1
  },
  /** A WhatsApp user changed number: their BSUID was regenerated; carry the account over. */
  relinkBsuid: (channel: string, previous: string, next: string) =>
    orm().update(t.identities).set({ bsuid: next }).where(and(eq(t.identities.channel, channel), eq(t.identities.bsuid, previous))),
  /** A WhatsApp user's number changed: the identity found by BSUID gets the new number. */
  renumber: (channel: string, bsuid: string, externalId: string) =>
    orm().update(t.identities).set({ externalId }).where(and(eq(t.identities.channel, channel), eq(t.identities.bsuid, bsuid))),
}

// ---- Messages --------------------------------------------------------------

export type StoredMessage = Omit<typeof t.messages.$inferSelect, 'direction' | 'meta'> & { direction: 'in' | 'out'; meta: Record<string, unknown> | null }

// Every write to a message is made here, so each one tells the screens that show it (db/changes.ts); a test
// (tests/chatlive.test.ts) keeps it so.
export const messages = {
  async add(m: Omit<StoredMessage, 'id' | 'createdAt' | 'topicId'> & { topicId?: string | null }): Promise<string> {
    return messages.put(m)
  },
  /** Puts the message a thread was started on into it, unless it is in one already (chat/topics.ts). */
  async joinTopic(userId: string, id: string, topicId: string): Promise<void> {
    await orm().update(t.messages).set({ topicId }).where(and(eq(t.messages.id, id), eq(t.messages.userId, userId), isNull(t.messages.topicId)))
    // Its line in the chat now says it starts a thread.
    changed.thread(userId)
  },
  /** Stores any message row, a group's included. */
  /** Whether a group already has this incoming message (by provider id). Served by messages_provider_id_idx. */
  inGroup: async (groupId: string, providerId: string) =>
    !!first(await orm().select({ id: t.messages.id }).from(t.messages).where(and(eq(t.messages.providerId, providerId), eq(t.messages.groupId, groupId), eq(t.messages.direction, 'in'))).limit(1)),
  async put(m: typeof t.messages.$inferInsert): Promise<string> {
    const [r] = await orm().insert(t.messages).values(m).returning({ id: t.messages.id })
    changed.message(m)
    // Every message stored in a thread, the person's or Impulse's, may be the one that makes it worth naming.
    if (m.topicId && m.userId) {
      const { maybeName } = await import('../chat/topics.ts')
      await maybeName(m.userId, m.topicId).catch((err) => console.error('[topics] naming not asked:', String(err).slice(0, 160)))
    }
    return r!.id
  },
  /**
   * The moment Impulse first took these messages up, kept once on each (meta.readAt): the Android app's "Read
   * 3:18 am" under what the person wrote (issue #348). Only this person's own messages written in the app, and only
   * those not marked yet, so a turn that runs again does not move the time. Found by messages_provider_id_idx.
   */
  async taken(userId: string, providerIds: string[], at: Date): Promise<void> {
    if (!providerIds.length) return
    const rows = await orm().update(t.messages).set({ meta: sql`coalesce(${t.messages.meta}, '{}'::jsonb) || jsonb_build_object('readAt', ${at.toISOString()}::text)` })
      .where(and(inArray(t.messages.providerId, providerIds), eq(t.messages.userId, userId), isNull(t.messages.groupId), eq(t.messages.channel, 'app'), eq(t.messages.direction, 'in'), sql`(${t.messages.meta}->>'readAt') IS NULL`))
      .returning({ userId: t.messages.userId, groupId: t.messages.groupId })
    // One telling for the lot: they are all in the one chat.
    if (rows[0]) changed.message(rows[0])
  },
  /** Merges fields into one message's meta. */
  async mergeMeta(id: string, fields: Record<string, unknown>): Promise<void> {
    const rows = await orm().update(t.messages).set({ meta: sql`coalesce(${t.messages.meta}, '{}'::jsonb) || ${JSON.stringify(fields)}::jsonb` }).where(eq(t.messages.id, id)).returning({ userId: t.messages.userId, groupId: t.messages.groupId })
    rows.forEach(changed.message)
  },
  /** The person took the link card off a message before sending it, so it keeps none. */
  async noCard(providerId: string): Promise<void> {
    const rows = await orm().update(t.messages).set({ meta: sql`coalesce(${t.messages.meta}, '{}'::jsonb) || '{"preview":"none"}'::jsonb` }).where(eq(t.messages.providerId, providerId)).returning({ userId: t.messages.userId, groupId: t.messages.groupId })
    rows.forEach(changed.message)
  },
  /** A voice note's sound, now kept in our own storage. */
  async keepAudio(id: string, audio: unknown): Promise<void> {
    const rows = await orm().update(t.messages).set({ meta: sql`jsonb_set(${t.messages.meta}, '{audio}', ${JSON.stringify(audio)}::jsonb)` }).where(eq(t.messages.id, id)).returning({ userId: t.messages.userId, groupId: t.messages.groupId })
    rows.forEach(changed.message)
  },
  recent: async (userId: string, limit = 40) =>
    ((await orm().select().from(t.messages).where(eq(t.messages.userId, userId)).orderBy(desc(t.messages.createdAt)).limit(limit)) as StoredMessage[]).reverse(),
  /**
   * The message a reply points at, for this person. Channels name it in their own way: Telegram gives the bare
   * message number while we store the person's own messages as "<chat>:<number>".
   */
  async replied(userId: string, channel: string, ref: string): Promise<StoredMessage | undefined> {
    const where = channel === 'telegram' && /^\d+$/.test(ref)
      ? sql`(${t.messages.providerId} = ${ref} OR ${t.messages.providerId} LIKE ${'%:' + ref})`
      : eq(t.messages.providerId, ref)
    return first(await orm().select().from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.channel, channel), where)).orderBy(desc(t.messages.createdAt)).limit(1)) as StoredMessage | undefined
  },
  /**
   * Messages with files sent together with this one: WhatsApp and Telegram deliver an album as one message per
   * photo, so a reply to one photo should still know about the rest of the set (same sender, within 15 seconds).
   */
  async sentWith(m: StoredMessage): Promise<StoredMessage[]> {
    const near = 15_000
    const rows = (await orm().select().from(t.messages).where(and(
      sql`${t.messages.userId} = ${m.userId}`, eq(t.messages.channel, m.channel), eq(t.messages.direction, m.direction),
      gte(t.messages.createdAt, new Date(m.createdAt.getTime() - near)), lte(t.messages.createdAt, new Date(m.createdAt.getTime() + near)),
      sql`jsonb_array_length(coalesce(${t.messages.meta}->'attachments', '[]'::jsonb)) > 0`,
    )).orderBy(asc(t.messages.createdAt)).limit(20)) as StoredMessage[]
    return rows.filter((r) => r.id !== m.id)
  },
  /**
   * The person's recent albums: two or more files they sent together (within 15 seconds), newest first.
   * WhatsApp gives no reply link for a reply to an album, so these are the likely things such a reply means.
   */
  async recentAlbums(userId: string, channel: string, since: Date, limit = 3): Promise<Array<{ at: Date; files: Array<{ url: string; mime: string; name?: string }>; text: string }>> {
    const rows = (await orm().select().from(t.messages).where(and(
      eq(t.messages.userId, userId), eq(t.messages.channel, channel), eq(t.messages.direction, 'in'), gte(t.messages.createdAt, since),
      sql`jsonb_array_length(coalesce(${t.messages.meta}->'attachments', '[]'::jsonb)) > 0`,
    )).orderBy(asc(t.messages.createdAt)).limit(200)) as StoredMessage[]
    const groups: Array<{ at: Date; last: number; files: Array<{ url: string; mime: string; name?: string }>; text: string }> = []
    for (const r of rows) {
      const files = ((r.meta as { attachments?: Array<{ url: string; mime: string; name?: string }> } | null)?.attachments ?? []).filter((a) => a.url.startsWith('r2:'))
      const g = groups[groups.length - 1]
      if (g && r.createdAt.getTime() - g.last <= 15_000) {
        g.files.push(...files)
        g.last = r.createdAt.getTime()
        if (r.body) g.text = g.text || r.body
      } else groups.push({ at: r.createdAt, last: r.createdAt.getTime(), files, text: r.body ?? '' })
    }
    return groups.filter((g) => g.files.length >= 2).reverse().slice(0, limit).map(({ at, files, text }) => ({ at, files, text }))
  },
  byProviderId: async (providerId: string) => first(await orm().select().from(t.messages).where(eq(t.messages.providerId, providerId))) as StoredMessage | undefined,
  /** One of this person's own messages, by the channel's id for it. Ids are not unique across people (a retry, two providers), so anything a person names is looked up within their own. */
  byProviderIdFor: async (userId: string, providerId: string) =>
    first(await orm().select().from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.providerId, providerId))).orderBy(desc(t.messages.createdAt)).limit(1)) as StoredMessage | undefined,
  search: async (userId: string, text: string, limit = 20) =>
    (await orm().select().from(t.messages).where(and(eq(t.messages.userId, userId), ilike(t.messages.body, `%${text}%`))).orderBy(desc(t.messages.createdAt)).limit(limit)) as StoredMessage[],
  /** When the person last wrote on a channel. */
  /**
   * What this person's reply wakes still open have sent them since `since`, oldest first: what a wake run again,
   * or a new wake that took over the events of one put back for later, has already said (turn.ts). Each send
   * carries the job that made it (outbox.ts recorded); a wake that has finished is not counted, so another wake's
   * reply sent meanwhile is not taken for an answer to these events. Notices (a capacity line, the line saying a
   * turn failed) are not replies. Served by messages_user_id_created_at_idx and jobs_open_user.
   */
  sentByOpenWakes: async (userId: string, since: Date, limit = 10) =>
    (await q<{ body: string | null; kind: string; createdAt: Date }>(`SELECT body, kind, created_at AS "createdAt" FROM messages
       WHERE user_id = $1 AND created_at >= $2 AND direction = 'out' AND meta->>'notice' IS NULL
         AND meta->>'job' IN (SELECT id FROM jobs WHERE user_id = $1 AND kind = 'agent_turn' AND done_at IS NULL)
       ORDER BY created_at LIMIT $3`, [userId, since, limit])),
  /**
   * How the person's latest text on Impulse's text line came (iMessage, SMS or RCS), when that was kept with it.
   * One row, the newest, as lastInboundAt reads it: an older text is not searched for, so the cost does not grow
   * with how long they have been writing.
   */
  async lineService(userId: string): Promise<string | undefined> {
    return first(await orm().select({ service: sql<string | null>`${t.messages.meta}->>'service'` }).from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.direction, 'in'), eq(t.messages.channel, 'imessage'))).orderBy(desc(t.messages.createdAt)).limit(1))?.service ?? undefined
  },
  async lastInboundAt(userId: string, channel: string): Promise<Date | undefined> {
    return first(await orm().select({ at: t.messages.createdAt }).from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.direction, 'in'), eq(t.messages.channel, channel))).orderBy(desc(t.messages.createdAt)).limit(1))?.at
  },
  /**
   * The channel the person mostly talks to Impulse on: the most messages from them in the past week (not
   * email), the latest of those breaking a tie. One stray message on another app does not move everything there.
   */
  async mainChannel(userId: string, now = new Date()): Promise<string | undefined> {
    return (await this.channelsByUse(userId, now))[0]
  },
  /**
   * The apps the person writes to Impulse on, most used first: by messages from them in the past week (the
   * latest breaking a tie), then any they used before that, latest first. Not email. Read on every message sent,
   * so both reads are bounded whatever the person's history: the week's messages, and their last 200 before it,
   * each through messages_user_id_created_at.
   */
  async channelsByUse(userId: string, now = new Date()): Promise<string[]> {
    const weekAgo = new Date(now.getTime() - 7 * 86400_000)
    const theirs = and(eq(t.messages.userId, userId), eq(t.messages.direction, 'in'), ne(t.messages.channel, 'email'))
    const week = await orm().select({ c: t.messages.channel, n: sql<number>`count(*)::int`, last: sql<Date>`max(${t.messages.createdAt})` }).from(t.messages)
      .where(and(theirs, gte(t.messages.createdAt, weekAgo)))
      .groupBy(t.messages.channel)
    week.sort((a, b) => b.n - a.n || new Date(b.last).getTime() - new Date(a.last).getTime())
    const before = orm().select({ c: t.messages.channel, at: t.messages.createdAt }).from(t.messages)
      .where(and(theirs, lt(t.messages.createdAt, weekAgo))).orderBy(desc(t.messages.createdAt)).limit(200).as('before')
    const older = await orm().select({ c: before.c, last: sql<Date>`max(${before.at})` }).from(before).groupBy(before.c)
    older.sort((a, b) => new Date(b.last).getTime() - new Date(a.last).getTime())
    const used = week.map((r) => r.c)
    return [...used, ...older.map((r) => r.c).filter((c) => !used.includes(c))]
  },
  /** The channel of the person's last message (not email). */
  async lastInboundChannel(userId: string): Promise<string | undefined> {
    return first(await orm().select({ c: t.messages.channel }).from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.direction, 'in'), ne(t.messages.channel, 'email'))).orderBy(desc(t.messages.createdAt)).limit(1))?.c
  },
  /** The last location the person shared in chat, if any. */
  async lastLocation(userId: string): Promise<{ lat: number; lon: number; at: Date } | undefined> {
    const r = first(await orm().select({ meta: t.messages.meta, at: t.messages.createdAt }).from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.kind, 'location'), eq(t.messages.direction, 'in'))).orderBy(desc(t.messages.createdAt)).limit(1))
    const m = r?.meta as { lat?: number; lon?: number } | null | undefined
    return r && typeof m?.lat === 'number' && typeof m?.lon === 'number' ? { lat: m.lat, lon: m.lon, at: r.at } : undefined
  },
  /** Messages that carried files, newest first: which message or mail brought which document. */
  withFiles: (userId: string, limit = 40) =>
    orm().select().from(t.messages).where(and(eq(t.messages.userId, userId), sql`jsonb_array_length(coalesce(${t.messages.meta}->'attachments', '[]'::jsonb)) > 0`)).orderBy(desc(t.messages.createdAt)).limit(limit),
  /**
   * Unprompted messages (check-ins, findings) sent to a person since a time, each with the wake that sent it: the
   * job's id, or the message's own for one sent outside a job. A check-in often goes out as two or three messages
   * (the words, then a link), and it is the check-in that is counted, not its messages.
   */
  unpromptedSince: (userId: string, since: Date) =>
    orm().select({ createdAt: t.messages.createdAt, wake: sql<string>`coalesce(${t.messages.meta}->>'job', ${t.messages.id})` }).from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.direction, 'out'), inArray(sql`${t.messages.meta}->>'origin'`, ['checkin', 'finding']), gte(t.messages.createdAt, since))),
  async hasReplied(userId: string): Promise<boolean> {
    return !!first(await orm().select({ id: t.messages.id }).from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.direction, 'out'), sql`${t.messages.meta}->>'origin' = 'reply'`)).limit(1))
  },
  /** Whether a notice of this kind went to the person in the current window (before `until`, within a day). */
  async hasNoticeToday(userId: string, notice: string, until: Date): Promise<boolean> {
    return !!first(await orm().select({ id: t.messages.id }).from(t.messages).where(and(eq(t.messages.userId, userId), sql`${t.messages.meta}->>'notice' = ${notice}`, gte(t.messages.createdAt, new Date(until.getTime() - 24 * 3600_000)))).limit(1))
  },
  /** Notes the reaction Impulse put on one of the person's messages, once it has landed. */
  async ack(userId: string, providerId: string, emoji: string): Promise<void> {
    await orm().update(t.messages).set({ meta: sql`coalesce(${t.messages.meta}, '{}'::jsonb) || ${JSON.stringify({ ack: emoji })}::jsonb` }).where(and(eq(t.messages.userId, userId), eq(t.messages.providerId, providerId), eq(t.messages.direction, 'in')))
    changed.thread(userId)
  },
  /** Records that a message was looked at on arrival and what was decided ('' for no reaction), so nothing later second-guesses it. */
  async glanced(userId: string, providerId: string, emoji: string): Promise<void> {
    await orm().update(t.messages).set({ meta: sql`coalesce(${t.messages.meta}, '{}'::jsonb) || ${JSON.stringify({ glance: emoji })}::jsonb` }).where(and(eq(t.messages.userId, userId), eq(t.messages.providerId, providerId), eq(t.messages.direction, 'in')))
    changed.thread(userId)
  },
  /** Whether one of the person's messages already carries a reaction from Impulse. */
  async acked(userId: string, providerId: string): Promise<boolean> {
    return !!first(await orm().select({ id: t.messages.id }).from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.providerId, providerId), eq(t.messages.direction, 'in'), sql`${t.messages.meta}->>'ack' IS NOT NULL`)).limit(1))
  },
  /**
   * Marks a message Impulse sent on a channel as never delivered, with the provider's code: only the first report
   * of it gets the row back, so it is never sent on twice.
   */
  async failedLater(channel: string, providerId: string, code: string): Promise<StoredMessage | undefined> {
    const m = first(await orm().update(t.messages).set({ meta: sql`coalesce(${t.messages.meta}, '{}'::jsonb) || ${JSON.stringify({ failed: code })}::jsonb` })
      .where(and(eq(t.messages.channel, channel), eq(t.messages.providerId, providerId), eq(t.messages.direction, 'out'), sql`${t.messages.meta}->>'failed' IS NULL`)).returning()) as StoredMessage | undefined
    if (m) changed.message(m)
    return m
  },
  /** When a notice of this kind last went to the person (e.g. a progress line from any of their tasks). */
  async lastNoticeAt(userId: string, notice: string): Promise<Date | undefined> {
    return first(await orm().select({ at: t.messages.createdAt }).from(t.messages).where(and(eq(t.messages.userId, userId), sql`${t.messages.meta}->>'notice' = ${notice}`)).orderBy(desc(t.messages.createdAt)).limit(1))?.at
  },
  /** The provider id of the person's last message on a channel (WhatsApp shows typing against it). */
  async lastInboundProviderId(userId: string, channel: string): Promise<string | undefined> {
    return first(await orm().select({ p: t.messages.providerId }).from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.channel, channel), eq(t.messages.direction, 'in'))).orderBy(desc(t.messages.createdAt)).limit(1))?.p ?? undefined
  },
  /** Whether anything was ever sent to the person on a channel. */
  async sentOn(userId: string, channel: string): Promise<boolean> {
    // Ordered, though any one will do: without an order Postgres bets that a scan of every message finds one soon,
    // and for someone never sent one on that app it read them all. Ordered, messages_user_channel_direction serves it.
    return !!first(await orm().select({ id: t.messages.id }).from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.channel, channel), eq(t.messages.direction, 'out'))).orderBy(desc(t.messages.createdAt)).limit(1))
  },
  /** Whether the person wrote anything after a time. */
  async inboundAfter(userId: string, after: Date, kind?: string): Promise<boolean> {
    return !!first(await orm().select({ id: t.messages.id }).from(t.messages).where(and(eq(t.messages.userId, userId), eq(t.messages.direction, 'in'), sql`${t.messages.createdAt} > ${after}`, ...(kind ? [eq(t.messages.kind, kind)] : []))).limit(1))
  },
}

// ---- Jobs ------------------------------------------------------------------

/** `holder` is the claim that holds the job (see jobs.claim); a job's completion counts only from its holder. */
export type Job = { id: string; kind: string; userId: string | null; payload: Record<string, unknown>; attempts: number; holder?: string; /** Set by a claim: BULK and above is Impulse's own catching up. */ priority?: number }
const JOB = { id: t.jobs.id, kind: t.jobs.kind, userId: t.jobs.userId, payload: t.jobs.payload, attempts: t.jobs.attempts }
const STALE = sql`now() - interval '2 minutes'`
/** How many tries a job has (a task has one: see jobs.claim). */
export const TRIES = 5
/** The tries a job of this kind has, in SQL over the jobs row `j`. A task gets one: it may have paid before it stopped. */
const TRIES_OF = (j: string) => `CASE WHEN ${j}.kind = 'task_run' THEN 1 ELSE ${TRIES} END`
/**
 * What closing a job clears, when it closes (`closing`, in SQL). An inbound job carries the message as it came, and
 * its chat (a phone number) as its key: once it is closed, neither is needed, so neither is kept. The retention
 * pass (retention.ts) removes the empty row with other finished jobs.
 */
const SCRUB = (closing: string) => `payload = CASE WHEN kind = 'inbound' AND (${closing}) THEN '{}'::jsonb ELSE payload END,
         user_id = CASE WHEN kind = 'inbound' AND (${closing}) THEN NULL ELSE user_id END`
/** Only the claim that holds a job may end it or put it back: one that stalled and lost it changes nothing ($n is the holder, or null). */
const HELD = (n: number) => `AND ($${n}::text IS NULL OR locked_by = $${n})`

/**
 * A reply being answered now for the person of job `j` (another than `j`): a live row of running_turns, or, from a
 * copy still on the code before that table, a held reply of theirs in jobs. Both are one lookup by the person's key.
 */
const TURN_RUNNING = `(EXISTS (SELECT 1 FROM running_turns r WHERE r.user_id = j.user_id AND r.job_id <> j.id AND r.heartbeat_at >= now() - interval '2 minutes')
             OR EXISTS (SELECT 1 FROM jobs o WHERE o.user_id = j.user_id AND o.kind = 'agent_turn' AND o.done_at IS NULL
               AND o.locked_at IS NOT NULL AND o.heartbeat_at >= now() - interval '2 minutes' AND o.id <> j.id))`

/**
 * What a job must meet to be taken, besides being free ($1 is the copy asking, $2 how many tasks one person may have
 * running): see CLAIMABLE.
 */
const RULES = `j.done_at IS NULL AND j.run_at <= now()
           AND j.attempts < ${TRIES_OF('j')}
           AND NOT (j.kind = 'agent_turn' AND ${TURN_RUNNING})
           -- One person's tasks may hold only so many workers at once, or one account could keep everyone
           -- else waiting. A task whose worker died (stale heartbeat) does not count, as above.
           AND NOT (j.kind = 'task_run' AND (
             SELECT count(*) FROM jobs o WHERE o.user_id = j.user_id AND o.kind = 'task_run' AND o.done_at IS NULL
               AND o.locked_at IS NOT NULL AND o.heartbeat_at >= now() - interval '2 minutes' AND o.id <> j.id) >= $2)
           -- A chat's messages are handled in the order they came (gateway/intake.ts): one waits while an earlier
           -- message of its chat is yet to have its first try, or is being handled now. One that failed, or whose
           -- tries are spent, holds nothing up: a message that cannot be handled must not silence the chat.
           AND NOT (j.kind = 'inbound' AND j.user_id IS NOT NULL AND EXISTS (
             SELECT 1 FROM jobs o WHERE o.user_id = j.user_id AND o.kind = 'inbound' AND o.done_at IS NULL AND o.id <> j.id
               AND (o.payload->>'seq')::numeric < (j.payload->>'seq')::numeric
               AND ((o.error IS NULL AND o.attempts < ${TRIES}) OR (o.locked_at IS NOT NULL AND o.heartbeat_at >= now() - interval '2 minutes'))))
           -- A card's security code lives only in the memory of the copy that received it. While another
           -- copy that is alive and taking work holds one for this person, their task is left for that copy.
           AND NOT (j.kind = 'task_run' AND EXISTS (
             SELECT 1 FROM cvv_holders h JOIN replicas r ON r.id = h.replica
             WHERE h.user_id = j.user_id AND h.until > now() AND h.replica <> $1
               AND r.heartbeat_at > now() - interval '45 seconds' AND NOT r.draining))`

/** A held job whose worker stopped heartbeating two minutes ago: another worker takes it over. */
const STALE_HOLD = `j.locked_at IS NOT NULL AND j.heartbeat_at < now() - interval '2 minutes'`

/**
 * Which jobs a free worker could take right now ($1 is the copy asking, $2 how many tasks one person may have
 * running). The queue hands out work by this rule, and the autoscaler counts waiting work by the same rule:
 * a job that is waiting for a reason more copies would not fix (a person's third task, a reply queued behind
 * their own running reply, a slow reply scheduled for later, a job that has used up its tries) is not load.
 */
const CLAIMABLE = `${RULES} AND (j.locked_at IS NULL OR ${STALE_HOLD})`

/**
 * The lock one chat's inbound messages are stored and taken in turn under (gateway/intake.ts). In the two-number
 * form, whose keys never meet the one-number lock the leading copy holds (leader.ts).
 */
export const THREAD_LOCK = `SELECT pg_advisory_xact_lock(${THREAD_LOCKS}, hashtext($1))`

/**
 * The claim of up to $5 due jobs, in one statement ($1 the copy, $2 tasks one person may run at once, $3 how many
 * tasks may be taken, $4 one chat only).
 *
 * Its cost does not grow with the jobs being run: free jobs are read in order from jobs_free, which holds no held
 * job, and jobs whose worker died from jobs_held_heartbeat, which reaches only the stale ones. Every rule is then one
 * lookup by a key.
 *
 * In one batch it takes at most one reply and one task per person, and no more tasks than $3. A reply also takes its
 * person's row of running_turns, in the same statement: when two copies claim the same person's replies at once, the
 * row's key lets only one through, and the other's reply stays free. A row whose heartbeat is stale (its worker died)
 * is taken over. Only the row's own heartbeat is read there, never the jobs table: a statement waiting on another's
 * row sees that row as it now is, but other tables as they were when it started.
 */
const CLAIM = `WITH free AS MATERIALIZED (
         SELECT j.id, j.kind, j.user_id, j.priority, j.run_at FROM jobs j
         WHERE j.locked_at IS NULL AND ${RULES} AND ($3::int > 0 OR j.kind <> 'task_run') AND ($4::text IS NULL OR (j.user_id = $4 AND j.kind = 'inbound'))
           AND ($6::int IS NULL OR $6 > 0 OR j.priority < ${BULK})
         ORDER BY j.priority, j.run_at LIMIT $5 FOR UPDATE SKIP LOCKED),
       stale AS MATERIALIZED (
         SELECT j.id, j.kind, j.user_id, j.priority, j.run_at FROM jobs j
         WHERE ${STALE_HOLD} AND ${RULES} AND ($3::int > 0 OR j.kind <> 'task_run') AND ($4::text IS NULL OR (j.user_id = $4 AND j.kind = 'inbound'))
           AND ($6::int IS NULL OR $6 > 0 OR j.priority < ${BULK})
         LIMIT $5 FOR UPDATE SKIP LOCKED),
       cand AS (SELECT * FROM free UNION ALL SELECT * FROM stale),
       one AS (
         SELECT c.* FROM (SELECT c.*, row_number() OVER (PARTITION BY c.user_id, c.kind ORDER BY c.priority, c.run_at) AS theirs FROM cand c) c
         WHERE c.kind NOT IN ('agent_turn', 'task_run') OR c.user_id IS NULL OR c.theirs = 1),
       pick AS MATERIALIZED (
         SELECT id, kind, user_id, $1 || '/' || gen_random_uuid() AS holder FROM (
           SELECT o.*, row_number() OVER (PARTITION BY o.kind = 'task_run' ORDER BY o.priority, o.run_at) AS nth,
             row_number() OVER (PARTITION BY o.priority >= ${BULK} ORDER BY o.priority, o.run_at) AS nb FROM one o) x
         WHERE (x.kind <> 'task_run' OR x.nth <= $3) AND (x.priority < ${BULK} OR $6::int IS NULL OR x.nb <= $6)
         ORDER BY x.priority, x.run_at LIMIT $5),
       turns AS (
         INSERT INTO running_turns (user_id, job_id, holder, heartbeat_at)
         SELECT user_id, id, holder, now() FROM pick WHERE kind = 'agent_turn' AND user_id IS NOT NULL
         ON CONFLICT (user_id) DO UPDATE SET job_id = excluded.job_id, holder = excluded.holder, heartbeat_at = excluded.heartbeat_at
           WHERE running_turns.heartbeat_at < now() - interval '2 minutes'
         RETURNING job_id)
       UPDATE jobs SET locked_at = now(), heartbeat_at = now(), locked_by = p.holder, attempts = jobs.attempts + 1
       FROM pick p WHERE jobs.id = p.id AND (p.kind <> 'agent_turn' OR p.user_id IS NULL OR p.id IN (SELECT job_id FROM turns))
       RETURNING jobs.id, jobs.kind, jobs.user_id AS "userId", jobs.payload, jobs.attempts, jobs.locked_by AS holder, jobs.priority`

/**
 * Lets the person's next reply go when one ends (`ended`: the SQL of the jobs it ended, with their id and the holder
 * that held them). Only the row of the claim that ended: a worker that stalled and lost its job ends nothing, and so
 * frees nothing that another worker now holds.
 */
const FREE_TURN = (ended: string) => `freed AS (DELETE FROM running_turns r USING (${ended}) e WHERE r.job_id = e.id AND (e.holder IS NULL OR r.holder = e.holder))`

export const jobs = {
  /** Queues a job. In the caller's transaction when given one (`c`), so it is queued only if the rest is written. */
  async add(kind: string, userId: string | null, payload: Record<string, unknown>, runAt?: Date, priority = 0, c?: Querier): Promise<string> {
    // Every job queued wakes the workers once it is committed (db/wake.ts), here and in each statement below that
    // queues jobs itself.
    if (c) {
      const id = (await c.query<{ id: string }>(`INSERT INTO jobs (id, kind, user_id, payload, run_at, priority) VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5) RETURNING id`, [kind, userId, JSON.stringify(payload), runAt ?? new Date(), priority])).rows[0]!.id
      jobsQueued(runAt, c)
      return id
    }
    const [r] = await orm().insert(t.jobs).values({ kind, userId, payload, runAt: runAt ?? new Date(), priority }).returning({ id: t.jobs.id })
    jobsQueued(runAt)
    return r!.id
  },
  /**
   * Queues a job under an id of the caller's, once: while a job with that id is kept, queueing it again does
   * nothing. For work that many events share (every Gmail push in one half hour is one sync, its id naming the
   * account and the half hour). Returns whether this call queued it.
   */
  async addOnce(id: string, kind: string, userId: string | null, payload: Record<string, unknown>, runAt?: Date, priority = 0, c: Querier = db()): Promise<boolean> {
    const r = await c.query(`INSERT INTO jobs (id, kind, user_id, payload, run_at, priority) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`, [id, kind, userId, JSON.stringify(payload), runAt ?? new Date(), priority])
    if (r.rowCount) jobsQueued(runAt, c)
    return !!r.rowCount
  },
  /**
   * Claims the next due job. A job whose worker stopped heartbeating for two
   * minutes is reclaimed. task_run jobs are never retried automatically: a
   * task may have placed an order before it died, so the task runner checks
   * what happened instead (R15.3). One agent turn per user at a time.
   */
  async claim(worker: string, tasksAtOnce = Number(process.env.IMPULSE_TASKS_AT_ONCE ?? 2), o: { tasks?: boolean; thread?: string } = {}, c?: Querier): Promise<Job | undefined> {
    // `tasks: false` when this copy's task slots are full: a reply or any other job, but not a task.
    return (await jobs.claimMany(worker, 1, { tasksAtOnce, tasks: o.tasks === false ? 0 : 1, thread: o.thread }, c))[0]
  },
  /**
   * Claims up to `n` due jobs in one round trip, for a copy with that many workers free: at most `tasks` of them
   * tasks, at most `bulk` of them bulk work (priority BULK; no limit when not given), and at most one reply and one
   * task per person (CLAIM).
   */
  async claimMany(worker: string, n: number, o: { tasksAtOnce?: number; tasks?: number; thread?: string; bulk?: number } = {}, c?: Querier): Promise<Job[]> {
    // Each claim has its own holder, not only its copy's name: one copy runs many jobs, and may itself be the one
    // that takes over a job its own stalled worker lost.
    const tasksAtOnce = o.tasksAtOnce ?? Number(process.env.IMPULSE_TASKS_AT_ONCE ?? 2)
    return (await (c ?? db()).query<Job>(CLAIM, [worker, tasksAtOnce, Math.max(0, o.tasks ?? n), o.thread ?? null, Math.max(1, n), o.bulk === undefined ? null : Math.max(0, o.bulk)])).rows
  },
  /**
   * Claims the next inbound message of one chat, if one waits its turn: run as soon as the one before it ends. Under
   * the chat's lock, as the webhook's intake stores one (gateway/intake.ts): a message stored while the one before
   * it was finishing is either found here or finds the chat free there, never neither.
   */
  claimThread: (thread: string, worker: string) =>
    tx(async (c) => {
      await c.query(THREAD_LOCK, [thread])
      return (await jobs.claimMany(worker, 1, { tasks: 0, thread }, c))[0]
    }),

  /**
   * How much work is waiting that a free worker could take now, of priority `upTo` or more pressing, and how long
   * the oldest of it has waited. By default only what people are waiting on.
   */
  async waiting(tasksAtOnce = Number(process.env.IMPULSE_TASKS_AT_ONCE ?? 2), upTo = 0): Promise<{ count: number; oldestMs: number }> {
    const r = await one<{ n: string; oldest: string | null }>(`SELECT count(*) AS n, extract(epoch FROM now() - min(j.run_at)) * 1000 AS oldest FROM jobs j WHERE ${CLAIMABLE} AND j.priority <= $3`, ['-', tasksAtOnce, upTo])
    return { count: Number(r?.n ?? 0), oldestMs: Math.max(0, Number(r?.oldest ?? 0)) }
  },
  /**
   * How long the oldest job a free worker could take now has waited, in ms (0 when none waits). Read from the
   * start of jobs_done_at_run_at_idx, open jobs oldest first, so it costs a few rows however long the queue is.
   */
  async oldestWaitingMs(tasksAtOnce = Number(process.env.IMPULSE_TASKS_AT_ONCE ?? 2)): Promise<number> {
    const r = await one<{ ms: string }>(`SELECT extract(epoch FROM now() - j.run_at) * 1000 AS ms FROM jobs j WHERE j.done_at IS NULL AND ${CLAIMABLE} ORDER BY j.run_at LIMIT 1`, ['-', tasksAtOnce])
    return Math.max(0, Number(r?.ms ?? 0))
  },
  /** Says this claim is still at work on the job. False when it no longer holds it (another worker took it over). */
  async heartbeat(id: string, holder?: string): Promise<boolean> {
    // A reply's row of running_turns is beaten with it: the row counts only while its heartbeat is fresh.
    return (await q(`WITH beat AS (UPDATE jobs SET heartbeat_at = now() WHERE id = $1 AND done_at IS NULL ${HELD(2)} RETURNING id, locked_by),
        turn AS (UPDATE running_turns r SET heartbeat_at = now() FROM beat WHERE r.job_id = beat.id AND r.holder = beat.locked_by)
      SELECT id FROM beat`, [id, holder ?? null])).length > 0
  },
  /**
   * Removes the inbound jobs still open for these chats, with the messages they carry: deleting an account takes
   * them at once (web/account.ts). Closed ones keep nothing to remove (SCRUB). Served by jobs_open_user.
   */
  async eraseInbound(threads: string[]): Promise<number> {
    if (!threads.length) return 0
    return (await q(`DELETE FROM jobs WHERE kind = 'inbound' AND done_at IS NULL AND user_id = ANY($1::text[]) RETURNING id`, [threads])).length
  },
  /** Whether this claim still holds the job: what a send asks before it goes (held.ts). */
  async holds(id: string, holder: string): Promise<boolean> {
    return !!(await one(`SELECT 1 FROM jobs WHERE id = $1 AND locked_by = $2`, [id, holder]))
  },
  /** task_run jobs whose worker died mid-task (never retried; the runner reports them). */
  orphanedTasks: async () =>
    (await orm().select(JOB).from(t.jobs).where(and(eq(t.jobs.kind, 'task_run'), isNull(t.jobs.doneAt), isNotNull(t.jobs.lockedAt), lt(t.jobs.heartbeatAt, STALE)))) as Job[],
  /**
   * Closes other jobs whose worker died on their last try: nothing can claim them again, and open they would stay
   * in the index of open work for ever. A batch at a time. Returns them, so a reply's person can be told.
   */
  closeDead: async (limit = 500) =>
    q<Job & { createdAt: Date }>(`WITH dead AS (UPDATE jobs SET done_at = now(), locked_at = NULL, error = coalesce(error, 'its worker stopped on its last try'), ${SCRUB('true')}
       WHERE id IN (SELECT id FROM jobs j WHERE done_at IS NULL AND kind <> 'task_run' AND locked_at IS NOT NULL
         AND heartbeat_at < now() - interval '2 minutes' AND attempts >= ${TRIES_OF('j')} LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING id, kind, user_id AS "userId", payload, attempts, created_at AS "createdAt", locked_by),
       ${FREE_TURN('SELECT id, locked_by AS holder FROM dead')}
       SELECT id, kind, "userId", payload, attempts, "createdAt" FROM dead`, [limit]),
  /** Ends a job. With its holder, only if that claim still holds it: true when this call closed it. */
  async done(id: string, holder?: string): Promise<boolean> {
    return (await q(`WITH ended AS (UPDATE jobs SET done_at = now(), locked_at = NULL, ${SCRUB('true')} WHERE id = $1 AND done_at IS NULL ${HELD(2)} RETURNING id),
        ${FREE_TURN('SELECT id, $2::text AS holder FROM ended')}
      SELECT id FROM ended`, [id, holder ?? null])).length > 0
  },
  /** Closes a job, but only if it is still open: true for the one caller that did. */
  async close(id: string): Promise<boolean> {
    return (await q(`WITH ended AS (UPDATE jobs SET done_at = now(), locked_at = NULL WHERE id = $1 AND done_at IS NULL RETURNING id),
        ${FREE_TURN('SELECT id, NULL::text AS holder FROM ended')}
      SELECT id FROM ended`, [id])).length > 0
  },
  /**
   * A provider said "slow down" (a rate limit, an overloaded model): put the job back to run after a pause,
   * without counting the try. A busy spell must not use up the tries a reply has and leave someone unanswered.
   * Returns the tries the job has used, counting this one or not, or undefined when this claim no longer held it.
   * A job left with no tries is closed.
   */
  async later(id: string, error: string, retryInMs: number, holder?: string): Promise<number | undefined> {
    // For half an hour after a job was made, tries spent waiting out a provider are not counted. After that they
    // are, so a provider that stays down for good ends the job like any other failure, not in a loop for ever.
    const tries = (await q<{ attempts: number }>(`WITH put AS (UPDATE jobs j SET locked_at = NULL, locked_by = NULL, heartbeat_at = NULL,
         attempts = CASE WHEN created_at > now() - interval '30 minutes' THEN greatest(attempts - 1, 0) ELSE attempts END,
         done_at = CASE WHEN created_at <= now() - interval '30 minutes' AND attempts >= ${TRIES_OF('j')} THEN now() END,
         ${SCRUB(`created_at <= now() - interval '30 minutes' AND attempts >= ${TRIES_OF('j')}`)},
         error = $2, run_at = now() + $3 * interval '1 millisecond' WHERE id = $1 AND done_at IS NULL ${HELD(4)} RETURNING id, attempts),
         ${FREE_TURN('SELECT id, $4::text AS holder FROM put')}
       SELECT attempts FROM put`, [id, error.slice(0, 2000), retryInMs, holder ?? null]))[0]?.attempts
    // Put back, it is due again: the workers are woken then, here or on another copy.
    if (tries !== undefined) jobsQueued(Date.now() + retryInMs)
    return tries
  },
  /** A try failed: it runs again after `retryInMs`, or, with no tries left, it is closed. False when not held. */
  failed: async (id: string, error: string, retryInMs: number, holder?: string): Promise<boolean> => {
    const put = (await q(`WITH put AS (UPDATE jobs j SET locked_at = NULL, error = $2, run_at = now() + $3 * interval '1 millisecond',
       done_at = CASE WHEN attempts >= ${TRIES_OF('j')} THEN now() END, ${SCRUB(`attempts >= ${TRIES_OF('j')}`)}
       WHERE id = $1 AND done_at IS NULL ${HELD(4)} RETURNING id),
       ${FREE_TURN('SELECT id, $4::text AS holder FROM put')}
     SELECT id FROM put`, [id, error.slice(0, 2000), retryInMs, holder ?? null])).length > 0
    if (put) jobsQueued(Date.now() + retryInMs)
    return put
  },
  pending: async (userId: string, kind: string) =>
    (await orm().select(JOB).from(t.jobs).where(and(eq(t.jobs.userId, userId), eq(t.jobs.kind, kind), isNull(t.jobs.doneAt)))) as Job[],
  /**
   * The queue at a glance, for /metrics (metrics.ts): what a free worker could take now by kind and priority, by the
   * same rule the claim uses, what is running, and what was closed undone in the last hour. The first two read only
   * open jobs (jobs_open_run_at), the last a range of done_at (jobs_done_at_run_at_idx).
   */
  async gauges(tasksAtOnce = Number(process.env.IMPULSE_TASKS_AT_ONCE ?? 2)) {
    const [waiting, running, dead] = await Promise.all([
      q<{ kind: string; priority: number; count: string; oldest: string }>(`SELECT j.kind, j.priority, count(*) AS count, extract(epoch FROM now() - min(j.run_at)) AS oldest
         FROM jobs j WHERE ${CLAIMABLE} GROUP BY 1, 2 ORDER BY 1, 2`, ['-', tasksAtOnce]),
      q<{ kind: string; count: string }>(`SELECT kind, count(*) AS count FROM jobs WHERE done_at IS NULL AND locked_at IS NOT NULL AND heartbeat_at >= now() - interval '2 minutes' GROUP BY 1 ORDER BY 1`),
      q<{ kind: string; count: string }>(`SELECT kind, count(*) AS count FROM jobs j WHERE done_at > now() - interval '1 hour' AND error IS NOT NULL AND attempts >= ${TRIES_OF('j')} GROUP BY 1 ORDER BY 1`),
    ])
    return {
      waiting: waiting.map((w) => ({ kind: w.kind, priority: Number(w.priority), count: Number(w.count), oldestS: Math.max(0, Math.round(Number(w.oldest))) })),
      running: running.map((r) => ({ kind: r.kind, count: Number(r.count) })),
      dead: dead.map((r) => ({ kind: r.kind, count: Number(r.count) })),
    }
  },
}

// ---- Tasks -----------------------------------------------------------------

export type Task = Omit<typeof t.tasks.$inferSelect, 'status'> & { status: TaskStatus }
export type TaskFields = Partial<Pick<typeof t.tasks.$inferInsert, 'status' | 'notes' | 'result' | 'waitingFor' | 'nudgedAt' | 'title' | 'careful' | 'instructions'>>

/** What a person is told of a task that stopped with nothing running it (see tasks.failStranded and task.ts reportOrphan). */
export const STRANDED = 'It was interrupted partway. Before starting it again, check whether anything was already ordered or booked (orders page or confirmation email).'

export const tasks = {
  async create(userId: string, title: string, startedBy: string | null, channel: string | null, instructions: string | null = null, careful = true): Promise<Task> {
    const [r] = await orm().insert(t.tasks).values({ userId, title, startedBy, channel, instructions, careful }).returning()
    return r as Task
  },
  byId: async (id: string) => first(await orm().select().from(t.tasks).where(eq(t.tasks.id, id))) as Task | undefined,
  open: async (userId: string) =>
    (await orm().select().from(t.tasks).where(and(eq(t.tasks.userId, userId), inArray(t.tasks.status, ['running', 'waiting_on_user']))).orderBy(asc(t.tasks.createdAt))) as Task[],
  /** Their newest tasks, of any state but the suggestions they hid. */
  recent: async (userId: string, limit = 10) => (await orm().select().from(t.tasks).where(and(eq(t.tasks.userId, userId), ne(t.tasks.status, 'dismissed'))).orderBy(desc(t.tasks.updatedAt)).limit(limit)) as Task[],
  /** Their newest finished tasks (done or stopped), whatever else is newer (tasks_user_id_status_idx). */
  finished: async (userId: string, limit = 6) => (await orm().select().from(t.tasks).where(and(eq(t.tasks.userId, userId), inArray(t.tasks.status, ['done', 'failed']))).orderBy(desc(t.tasks.updatedAt)).limit(limit)) as Task[],
  update: (id: string, f: TaskFields) => orm().update(t.tasks).set({ ...f, updatedAt: new Date() }).where(eq(t.tasks.id, id)),
  /** Appends a line to the task's working notes. `own`: the task wrote it about its own progress (not something the person added, which is passed `false`). */
  note: (id: string, line: string, own = true) => orm().update(t.tasks).set({ notes: sql`coalesce(${t.tasks.notes} || E'\\n', '') || ${line}`, updatedAt: new Date(), ...(own ? { progressAt: new Date() } : {}) }).where(eq(t.tasks.id, id)),
  /**
   * Resumes a task waiting on its person, once: it is moved to running and its run queued together, only while it
   * is still waiting, so the same answer taken twice (two copies at once, a job run again) starts one run, and a
   * failure between the two never leaves it running with nothing to run it. `job` is the run's payload beside the
   * task id (what it resumes with). In the caller's transaction when given one. True when this call resumed it.
   */
  async resume(id: string, job: Record<string, unknown>, c?: Querier): Promise<boolean> {
    const go = async (t: Querier) => {
      const { rows: [task] } = await t.query<{ user_id: string }>(`UPDATE tasks SET status = 'running', waiting_for = NULL, updated_at = now() WHERE id = $1 AND status = 'waiting_on_user' RETURNING user_id`, [id])
      if (!task) return false
      await t.query(`INSERT INTO jobs (id, kind, user_id, payload, run_at, priority) VALUES (gen_random_uuid()::text, 'task_run', $1, $2, now(), 0)`, [task.user_id, JSON.stringify({ taskId: id, ...job })])
      jobsQueued(undefined, t)
      return true
    }
    return c ? go(c) : tx(go)
  },
  /**
   * Fails running tasks that nothing is running: no open run of theirs in the queue, and no change for `graceMs`
   * (a task is made a moment before its first run is queued). A run that ended without finishing or handing on
   * left them "running" for good, the person waiting on work no one was doing. A bounded batch, oldest first, taken
   * and marked in one statement, and the person told in the same transaction (task_failed, with its wake). Served by
   * tasks_running, and jobs_open_user for each one's runs.
   */
  failStranded: (graceMs: number, limit = BATCH) =>
    tx(async (c) => {
      const { rows } = await c.query<{ id: string; userId: string; title: string; startedBy: string | null }>(`UPDATE tasks t SET status = 'failed', result = 'interrupted', updated_at = now()
        WHERE t.id IN (SELECT s.id FROM tasks s WHERE s.status = 'running' AND s.updated_at < now() - $1 * interval '1 millisecond'
            AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.user_id = s.user_id AND j.kind = 'task_run' AND j.done_at IS NULL AND j.payload->>'taskId' = s.id)
          ORDER BY s.updated_at LIMIT $2 FOR UPDATE SKIP LOCKED)
          AND t.status = 'running'
        RETURNING t.id, t.user_id AS "userId", t.title, t.started_by AS "startedBy"`, [graceMs, limit])
      await events.addMany(rows.map((t) => ({ userId: t.userId, kind: 'task_failed', payload: { taskId: t.id, title: t.title, error: STRANDED, replyTo: t.startedBy } })), c)
      return rows
    }),
  /** Cancels an open task of this person. */
  /**
   * A task Impulse suggests (shared/task.ts): kept as 'suggested', and never run until the person starts it. Its
   * decisions and updates are written with it, in one transaction.
   */
  async suggest(userId: string, f: { title: string; why: string; instructions: string; steps?: Array<{ text: string }>; offer?: string; docPageId?: string; fromAccount?: boolean; channel?: string | null; careful?: boolean; updates?: Array<{ text: string; sourceLabel?: string; sourceKind?: string; at?: Date }> }): Promise<Task | undefined> {
    const id = await tx(async (c) => {
      // Suggestions left untouched for SUGGESTED_DAYS are let go, and no more than SUGGESTED_OPEN wait at once: undefined
      // when full. Both on tasks_user_id_status_idx; the person's row is locked so two at once cannot both squeeze in.
      await c.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [userId])
      await c.query(`UPDATE tasks SET status = 'dismissed', updated_at = now() WHERE user_id = $1 AND status = 'suggested' AND noticed_at < now() - $2 * interval '1 day'`, [userId, SUGGESTED_DAYS])
      const { rows: [{ n }] } = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE user_id = $1 AND status = 'suggested'`, [userId])
      if (n >= SUGGESTED_OPEN) return undefined
      const { rows: [r] } = await c.query<{ id: string }>(
        `INSERT INTO tasks (id, user_id, title, status, channel, instructions, careful, why, noticed_at, steps, offer, doc_page_id, from_account)
         VALUES (gen_random_uuid()::text, $1, $2, 'suggested', $3, $4, $5, $6, now(), $7, $8, $9, $10) RETURNING id`,
        [userId, f.title, f.channel ?? null, f.instructions, f.careful ?? true, f.why, JSON.stringify((f.steps ?? []).map((s) => ({ text: s.text }))), f.offer ?? null, f.docPageId ?? null, !!f.fromAccount],
      )
      for (const u of f.updates ?? []) await c.query(`INSERT INTO task_updates (id, task_id, user_id, text, source_label, source_kind, at) VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, coalesce($6, now()))`, [r!.id, userId, u.text, u.sourceLabel ?? null, u.sourceKind ?? null, u.at ?? null])
      return r!.id
    })
    return id ? (await tasks.byId(id))! : undefined
  },
  /**
   * Starts a suggested task, once: moved to running and its run queued together, only while it is still suggested,
   * so two taps (or a tap and "start" in chat) start one run. True when this call started it.
   */
  async startSuggested(userId: string, id: string): Promise<boolean> {
    return tx(async (c) => {
      const { rows: [task] } = await c.query(`UPDATE tasks SET status = 'running', updated_at = now() WHERE id = $1 AND user_id = $2 AND status = 'suggested' RETURNING id`, [id, userId])
      if (!task) return false
      await c.query(`INSERT INTO jobs (id, kind, user_id, payload, run_at, priority) VALUES (gen_random_uuid()::text, 'task_run', $1, $2, now(), 0)`, [userId, JSON.stringify({ taskId: id })])
      jobsQueued(undefined, c)
      return true
    })
  },
  /** The person hid a suggestion, or said a task is done. Only from the states where the page offers it (taskCan). */
  async settle(userId: string, id: string, to: 'dismissed' | 'done'): Promise<boolean> {
    const from = to === 'dismissed' ? ['suggested'] : ['suggested', 'waiting_on_user']
    const r = await orm().update(t.tasks).set({ status: to, updatedAt: new Date(), ...(to === 'done' ? { waitingFor: null } : {}) }).where(and(eq(t.tasks.id, id), eq(t.tasks.userId, userId), inArray(t.tasks.status, from))).returning({ id: t.tasks.id })
    return r.length === 1
  },
  /** One line on a task's page under "Decisions and updates". */
  addUpdate: (taskId: string, userId: string, text: string, source?: { label?: string; kind?: string }) =>
    orm().insert(t.taskUpdates).values({ taskId, userId, text, sourceLabel: source?.label ?? null, sourceKind: source?.kind ?? null }),
  updatesOf: (taskId: string) => orm().select().from(t.taskUpdates).where(eq(t.taskUpdates.taskId, taskId)).orderBy(asc(t.taskUpdates.at)).limit(100),
  /** Their tasks for the tasks page, newest change first, without those they hid. Served by tasks_user_id_status_idx. */
  forPage: async (userId: string, limit = 60) => (await orm().select().from(t.tasks).where(and(eq(t.tasks.userId, userId), sql`${t.tasks.status} <> 'dismissed'`)).orderBy(desc(t.tasks.updatedAt)).limit(limit)) as Task[],
  suggested: async (userId: string) => (await orm().select().from(t.tasks).where(and(eq(t.tasks.userId, userId), eq(t.tasks.status, 'suggested'))).orderBy(desc(t.tasks.createdAt)).limit(10)) as Task[],
  /** Cancels a task under way: true when this call did. */
  cancel: async (userId: string, id: string) =>
    (await orm().update(t.tasks).set({ status: 'cancelled', updatedAt: new Date() }).where(and(eq(t.tasks.id, id), eq(t.tasks.userId, userId), inArray(t.tasks.status, ['running', 'waiting_on_user']))).returning({ id: t.tasks.id })).length === 1,
  /** Tasks blocked on the user for over `ms`, not yet nudged (R9.10). */
  /** Marks a waiting task as nudged, but only if it has not been: true for the one caller that did. */
  async claimNudge(id: string): Promise<boolean> {
    const rows = await orm().update(t.tasks).set({ nudgedAt: new Date() }).where(and(eq(t.tasks.id, id), isNull(t.tasks.nudgedAt))).returning({ id: t.tasks.id })
    return rows.length > 0
  },
  /**
   * Waiting on the person for at least `ms`, not yet reminded, and the person has been quiet for at least `ms` too.
   * Never in their quiet hours: a reminder is not worth waking anyone for, so one that falls due at night goes in
   * the morning. Held here and not at the send, where a reminder already marked as sent would be lost.
   * A batch at a time, oldest first: a pass never takes longer than a moment, however many are due.
   */
  needingNudge: async (ms: number, now = new Date(), limit = BATCH) =>
    (await q<Task>(`SELECT ${TASK_COLS} FROM tasks t JOIN users u ON u.id = t.user_id
       WHERE t.status = 'waiting_on_user' AND t.nudged_at IS NULL AND t.updated_at < $1 AND (u.last_user_msg_at IS NULL OR u.last_user_msg_at <= $1)
         AND ${AWAKE.replace('$NOW', '$3')}
       ORDER BY t.updated_at LIMIT $2`, [new Date(now.getTime() - ms), limit, now])),
  /** Waiting on the person for at least `ms`, and it is daytime for them. A batch at a time, oldest first. */
  waitingSince: async (ms: number, now = new Date(), limit = BATCH) =>
    (await q<Task>(`SELECT ${TASK_COLS} FROM tasks t JOIN users u ON u.id = t.user_id
       WHERE t.status = 'waiting_on_user' AND t.updated_at < $1 AND u.status = 'active' AND ${DAYTIME.replace('$NOW', '$2')}
       ORDER BY t.updated_at LIMIT $3`, [new Date(now.getTime() - ms), now, limit])),
  /** Ends a task that waited too long for its person. True for exactly one caller. */
  async claimLetGo(id: string): Promise<boolean> {
    return (await orm().update(t.tasks).set({ status: 'cancelled', updatedAt: new Date() }).where(and(eq(t.tasks.id, id), eq(t.tasks.status, 'waiting_on_user'))).returning({ id: t.tasks.id })).length > 0
  },
}

// ---- What Impulse is waiting on a person for -----------------------------------

export type Loop = typeof t.openLoops.$inferSelect

export const loops = {
  /**
   * Impulse has asked the person for something it needs. Asking again about the same thing replaces the
   * earlier entry, so its clock starts again and there is one reminder, not two.
   */
  async open(userId: string, about: string, need: string, o: { replyTo?: string | null; channel?: string | null; at?: Date } = {}): Promise<Loop> {
    const now = o.at ?? new Date()
    await orm().update(t.openLoops).set({ closedAt: now, outcome: 'replaced' }).where(and(eq(t.openLoops.userId, userId), isNull(t.openLoops.closedAt), sql`lower(${t.openLoops.about}) = lower(${about})`))
    return first(await orm().insert(t.openLoops).values({ id: randomUUID(), userId, about: about.slice(0, 200), need: need.slice(0, 300), replyTo: o.replyTo ?? null, channel: o.channel ?? null, openedAt: now }).returning())!
  },
  /** What Impulse is waiting on this person for right now. */
  waiting: async (userId: string) => (await orm().select().from(t.openLoops).where(and(eq(t.openLoops.userId, userId), isNull(t.openLoops.closedAt))).orderBy(asc(t.openLoops.openedAt))) as Loop[],
  /** The person wrote: whatever was open is answered (if Impulse still needs something, it says so again). */
  answered: (userId: string, at = new Date()) => orm().update(t.openLoops).set({ closedAt: at, outcome: 'answered' }).where(and(eq(t.openLoops.userId, userId), isNull(t.openLoops.closedAt))),
  /** Open for at least `ms`, not yet reminded. */
  /** Open for at least `ms`, not yet reminded, the person has been quiet for at least `ms`, and it is not their quiet hours. A batch, oldest first. */
  needingNudge: async (ms: number, now = new Date(), limit = BATCH) =>
    (await q<Loop>(`SELECT ${LOOP_COLS} FROM open_loops l JOIN users u ON u.id = l.user_id
       WHERE l.closed_at IS NULL AND l.nudged_at IS NULL AND l.opened_at < $1 AND (u.last_user_msg_at IS NULL OR u.last_user_msg_at <= $1)
         AND ${AWAKE.replace('$NOW', '$3')}
       ORDER BY l.opened_at LIMIT $2`, [new Date(now.getTime() - ms), limit, now])),
  /**
   * A note beside a task that waits on the same person is the same wait said twice: the task is followed up,
   * and the note is closed. A batch at a time, taken with SKIP LOCKED like every pass.
   *
   * Only notes opened in the last hour are read. A note and a task are beside each other when the task last
   * changed within five minutes of the note opening, and a task's last change only ever moves to now, so a note
   * can only come to be beside a task within five minutes of being opened. A pass every 15 s sees each such note
   * long before it is an hour old, and reading the older ones too (every open note, on every pass) would find
   * nothing more.
   */
  closeBesideTasks: async (now = new Date(), limit = BATCH) =>
    // Only a note made in the same exchange as the task's question (within five minutes of it) is the same wait;
    // a note about something else stays open and is followed up on its own.
    (await q<{ id: string }>(`UPDATE open_loops l SET closed_at = $1, outcome = 'replaced' WHERE l.id IN (
         SELECT o.id FROM open_loops o WHERE o.closed_at IS NULL AND o.opened_at >= $1::timestamp - interval '1 hour'
           AND EXISTS (SELECT 1 FROM tasks t WHERE t.user_id = o.user_id AND t.status = 'waiting_on_user'
             AND t.updated_at BETWEEN o.opened_at - interval '5 minutes' AND o.opened_at + interval '5 minutes')
         ORDER BY o.opened_at LIMIT $2 FOR UPDATE SKIP LOCKED)
       RETURNING l.id`, [now, limit])).length,
  /** Marks it reminded. True for exactly one caller. */
  async claimNudge(id: string, now = new Date()): Promise<boolean> {
    return (await orm().update(t.openLoops).set({ nudgedAt: now }).where(and(eq(t.openLoops.id, id), isNull(t.openLoops.nudgedAt), isNull(t.openLoops.closedAt))).returning({ id: t.openLoops.id })).length > 0
  },
  /** Open for at least `ms`. */
  stale: async (ms: number, now = new Date(), limit = BATCH) =>
    (await q<Loop>(`SELECT ${LOOP_COLS} FROM open_loops l JOIN users u ON u.id = l.user_id
       WHERE l.closed_at IS NULL AND l.opened_at < $1 AND u.status = 'active' AND ${DAYTIME.replace('$NOW', '$2')}
       ORDER BY l.opened_at LIMIT $3`, [new Date(now.getTime() - ms), now, limit])),
  /** Closes it without a word to the person (it turned out to be covered some other way). */
  close: (id: string, outcome: string) => orm().update(t.openLoops).set({ closedAt: new Date(), outcome }).where(and(eq(t.openLoops.id, id), isNull(t.openLoops.closedAt))),
  /** Closes it as let go. True for exactly one caller. */
  async claimLetGo(id: string, now = new Date()): Promise<boolean> {
    return (await orm().update(t.openLoops).set({ closedAt: now, outcome: 'let_go' }).where(and(eq(t.openLoops.id, id), isNull(t.openLoops.closedAt))).returning({ id: t.openLoops.id })).length > 0
  },
}

// ---- Questions -------------------------------------------------------------

export type Question = typeof t.questions.$inferSelect

export const questions = {
  async add(f: { userId: string; taskId?: string | null; messageId: string; threadKey: string; text: string; kind?: string; meta?: unknown }): Promise<string> {
    const [r] = await orm()
      .insert(t.questions)
      .values({ userId: f.userId, taskId: f.taskId ?? null, messageId: f.messageId, threadKey: f.threadKey, text: f.text, kind: f.kind ?? 'confirm', meta: f.meta ?? null })
      .returning({ id: t.questions.id })
    return r!.id
  },
  answer: (id: string, yes: boolean) => orm().update(t.questions).set({ answer: yes, answeredAt: new Date() }).where(eq(t.questions.id, id)),
  byId: async (id: string) => first(await orm().select().from(t.questions).where(eq(t.questions.id, id))),
  /** The question this message (by provider id) answered, put on the question it reacted to. Served by questions_user_id_message_id. */
  answeredBy: async (userId: string, target: string, providerId: string) =>
    first(await orm().select({ id: t.questions.id, answer: t.questions.answer }).from(t.questions).where(and(eq(t.questions.userId, userId), eq(t.questions.messageId, target), sql`${t.questions.meta}->>'answeredBy' = ${providerId}`)).limit(1)),
  /**
   * Open yes/no questions asked of a person in the last few days. Without their meta: an inbox clean-up keeps
   * the ids of every email it would change there, and this is read on every turn.
   */
  open: (userId: string) =>
    orm().select({ id: t.questions.id, kind: t.questions.kind, taskId: t.questions.taskId, text: t.questions.text, createdAt: t.questions.createdAt }).from(t.questions).where(and(eq(t.questions.userId, userId), isNull(t.questions.answer), gte(t.questions.createdAt, new Date(Date.now() - 3 * 86400_000)))).orderBy(asc(t.questions.createdAt)),
  /** The latest unanswered purchase approval of a task. */
  pendingPurchase: async (taskId: string) =>
    first(await orm().select().from(t.questions).where(and(eq(t.questions.taskId, taskId), eq(t.questions.kind, 'purchase'), isNull(t.questions.answer))).orderBy(desc(t.questions.createdAt)).limit(1)),
  /**
   * Purchases whose pay button was pressed (the approval used) and whose outcome nobody has seen since: of one
   * task, or of a person at one seller, in the last two days, newest first. One of these may have been paid, so
   * nothing is paid there again until the site's orders page is checked (task.ts check_orders). Served by
   * questions_user_id_created_at.
   */
  unsettled: (f: { userId: string; taskId?: string; seller?: string }) =>
    orm().select().from(t.questions).where(and(
      eq(t.questions.userId, f.userId),
      gte(t.questions.createdAt, new Date(Date.now() - 2 * 86400_000)),
      eq(t.questions.kind, 'purchase'),
      sql`${t.questions.meta}->>'used' = 'true'`,
      sql`${t.questions.meta}->'outcome' IS NULL`,
      f.taskId ? eq(t.questions.taskId, f.taskId) : undefined,
      f.seller !== undefined ? sql`lower(trim(${t.questions.meta}->>'seller')) = lower(trim(${f.seller}))` : undefined,
    )).orderBy(desc(t.questions.createdAt)),
  /** Marks an approval used, once; false if it already was. `key` marks something else done once (an undo). */
  /**
   * Lets an approval stand for one more click, once: used when the click it was spent on only opened the
   * payment step (the page still offers a button that pays, and shows no order). False if it already was.
   */
  async reopenApproval(id: string): Promise<boolean> {
    const r = await orm()
      .update(t.questions)
      .set({ meta: sql`jsonb_set(jsonb_set(coalesce(${t.questions.meta}, '{}'::jsonb), '{used}', 'false'), '{reopened}', 'true')` })
      .where(and(eq(t.questions.id, id), sql`coalesce(${t.questions.meta}->>'reopened', 'false') <> 'true'`))
      .returning({ id: t.questions.id })
    return r.length === 1
  },

  async useApproval(id: string, key = 'used'): Promise<boolean> {
    const r = await orm()
      .update(t.questions)
      .set({ meta: sql`jsonb_set(coalesce(${t.questions.meta}, '{}'::jsonb), ${`{${key}}`}::text[], 'true')` })
      .where(and(eq(t.questions.id, id), sql`coalesce(${t.questions.meta}->>${key}, 'false') <> 'true'`))
      .returning({ id: t.questions.id })
    return r.length === 1
  },
  /** Adds fields to a question's meta (what an approved clean-up did, for its undo). */
  merge: (id: string, fields: Record<string, unknown>) =>
    orm().update(t.questions).set({ meta: sql`coalesce(${t.questions.meta}, '{}'::jsonb) || ${JSON.stringify(fields)}::jsonb` }).where(eq(t.questions.id, id)),
  /** The person's latest approval of this kind that was carried out and has not been undone. */
  lastRan: async (userId: string, kind: string) =>
    first(await orm().select().from(t.questions).where(and(eq(t.questions.userId, userId), eq(t.questions.kind, kind), sql`${t.questions.meta}->'ran' IS NOT NULL`, sql`coalesce(${t.questions.meta}->>'undone', 'false') <> 'true'`)).orderBy(desc(t.questions.createdAt)).limit(1)),
}

/** The gateway's PendingQuestions, backed by the questions table. */
export const pendingQuestions: PendingQuestions = {
  // A choice is never answered by a yes, a no or a reaction: only by its pick (agent/choice.ts).
  find: async (threadKey, messageId) =>
    first(await orm().select({ id: t.questions.id }).from(t.questions).where(and(eq(t.questions.threadKey, threadKey), eq(t.questions.messageId, messageId), isNull(t.questions.answer), ne(t.questions.kind, 'choice')))),
  findForUser: async (userId, messageId) =>
    messageId ? first(await orm().select({ id: t.questions.id }).from(t.questions).where(and(eq(t.questions.userId, userId), eq(t.questions.messageId, messageId), isNull(t.questions.answer), ne(t.questions.kind, 'choice')))) : undefined,
}

/** The gateway's SeenEvents, backed by seen_events (insert wins once). */
export const seenEvents: SeenEvents = {
  async firstTime(id) {
    const r = await orm().insert(t.seenEvents).values({ id }).onConflictDoNothing().returning({ id: t.seenEvents.id })
    return r.length === 1
  },
}

// ---- E2B sandboxes ---------------------------------------------------------

/**
 * A sandbox's traffic token at rest. With the sandbox's id it drives the person's signed-in browser, so it is sealed
 * as the vault is, for that sandbox only, and kept as this prefix and base64 in the same text column. A value without
 * the prefix was stored before sealing and is read as it is.
 */
const SEALED_TOKEN = 'sealed:'
const tokenContext = (sandboxId: string) => `sandbox-token:${sandboxId}`

/** E2B sandbox registry in Postgres (src/computer/e2b.ts SandboxRegistry). */
export class PgSandboxRegistry implements SandboxRegistry, SweepFacts {
  /** Tokens already opened in this process: a token never changes, and each opening is a call to KMS. */
  private readonly opened = new Map<string, string>()
  private keep(sandboxId: string, token: string) {
    if (this.opened.size >= 1000) this.opened.clear()
    this.opened.set(sandboxId, token)
  }
  async token(sandboxId: string) {
    const known = this.opened.get(sandboxId)
    if (known) return known
    const stored = first(await orm().select({ token: t.sandboxes.token }).from(t.sandboxes).where(eq(t.sandboxes.id, sandboxId)))?.token
    if (!stored) return undefined
    const token = stored.startsWith(SEALED_TOKEN) ? await unseal<string>(Buffer.from(stored.slice(SEALED_TOKEN.length), 'base64'), tokenContext(sandboxId)) : stored
    this.keep(sandboxId, token)
    return token
  }
  async setToken(sandboxId: string, token: string, userId?: string) {
    const sealed = SEALED_TOKEN + Buffer.from(await seal(token, tokenContext(sandboxId))).toString('base64')
    const set = { token: sealed, ...(userId ? { userId } : {}) }
    await orm().insert(t.sandboxes).values({ id: sandboxId, ...set }).onConflictDoUpdate({ target: t.sandboxes.id, set })
    this.keep(sandboxId, token)
  }
  async primary(userId: string, kind: MachineKind) {
    return first(await orm().select({ id: t.sandboxes.id }).from(t.sandboxes).where(and(eq(t.sandboxes.userId, userId), eq(t.sandboxes.kind, kind), eq(t.sandboxes.primary, true))).orderBy(desc(t.sandboxes.createdAt)).limit(1))?.id
  }
  async setPrimary(userId: string, kind: MachineKind, sandboxId: string) {
    await orm().update(t.sandboxes).set({ primary: false }).where(and(eq(t.sandboxes.userId, userId), eq(t.sandboxes.kind, kind)))
    await orm().insert(t.sandboxes).values({ id: sandboxId, userId, kind, primary: true }).onConflictDoUpdate({ target: t.sandboxes.id, set: { userId, kind, primary: true } })
  }
  async lease(userId: string, holder: string, staleMs: number) {
    const rows = await orm().execute(sql`
      INSERT INTO browser_leases (user_id, holder, heartbeat_at) VALUES (${userId}, ${holder}, now())
      ON CONFLICT (user_id) DO UPDATE SET holder = ${holder}, heartbeat_at = now()
        WHERE browser_leases.heartbeat_at < now() - ${`${Math.round(staleMs / 1000)} seconds`}::interval
      RETURNING user_id`)
    return ((rows as unknown as { rows?: unknown[] }).rows ?? (rows as unknown as unknown[])).length > 0
  }
  async renew(userId: string, holder: string) {
    await orm().update(t.browserLeases).set({ heartbeatAt: sql`now()` }).where(and(eq(t.browserLeases.userId, userId), eq(t.browserLeases.holder, holder)))
  }
  async unlease(userId: string, holder: string) {
    await orm().delete(t.browserLeases).where(and(eq(t.browserLeases.userId, userId), eq(t.browserLeases.holder, holder)))
  }
  /** Every sandbox a person has had (to destroy them when the account is deleted). */
  async all(userId: string) {
    return (await orm().select({ id: t.sandboxes.id }).from(t.sandboxes).where(eq(t.sandboxes.userId, userId))).map((r) => r.id)
  }
  /** Records a sandbox as this person's: one that would not die when their account was deleted. */
  async remember(sandboxId: string, userId: string) {
    await orm().insert(t.sandboxes).values({ id: sandboxId, userId }).onConflictDoUpdate({ target: t.sandboxes.id, set: { userId } })
  }
  async people(userIds: string[]): ReturnType<SweepFacts['people']> {
    const out: Awaited<ReturnType<SweepFacts['people']>> = new Map()
    // In parts: one IN of every id would pass Postgres's limit of 65,535 values in a statement.
    for (let i = 0; i < userIds.length; i += 1000) for (const [k, v] of await this.peoplePart(userIds.slice(i, i + 1000))) out.set(k, v)
    return out
  }
  private async peoplePart(userIds: string[]) {
    const out: Awaited<ReturnType<SweepFacts['people']>> = new Map()
    if (!userIds.length) return out
    for (const u of await orm().select({ id: t.users.id, status: t.users.status }).from(t.users).where(inArray(t.users.id, userIds))) {
      out.set(u.id, { live: u.status !== 'deleted', pinned: [], leased: false })
    }
    const pins = await orm().select({ id: t.sandboxes.id, userId: t.sandboxes.userId, kind: t.sandboxes.kind }).from(t.sandboxes).where(and(inArray(t.sandboxes.userId, userIds), eq(t.sandboxes.primary, true)))
    for (const p of pins) out.get(p.userId!)?.pinned.push({ id: p.id, kind: p.kind })
    // Held now: renewed within the last five minutes (a holder renews every minute or so).
    const held = await orm().select({ userId: t.browserLeases.userId }).from(t.browserLeases).where(and(inArray(t.browserLeases.userId, userIds), sql`${t.browserLeases.heartbeatAt} > now() - interval '5 minutes'`))
    for (const h of held) {
      const p = out.get(h.userId)
      if (p) p.leased = true
    }
    return out
  }
  async forget(sandboxId: string) {
    await orm().delete(t.sandboxes).where(eq(t.sandboxes.id, sandboxId))
    this.opened.delete(sandboxId)
  }
}

// ---- Memory ----------------------------------------------------------------

/** The event kind that records a note being forgotten. */
export const FORGOTTEN = 'memory_forgotten'

export type MemoryNote = Pick<typeof t.memoryNotes.$inferSelect, 'id' | 'kind' | 'subject' | 'text' | 'updatedAt' | 'source' | 'basis'>

/**
 * How Impulse came to know a note (memory_notes.basis): the person said it, Impulse inferred it, or it was read
 * from an account but did not clearly concern them, so it is confirmed before it is relied on.
 */
export const BASES = ['said', 'inferred', 'unconfirmed'] as const
export type Basis = (typeof BASES)[number]
/** A basis as given from outside (a model's answer, a tool's input): one of BASES, else none. */
export const basisOf = (x: unknown): Basis | null => (BASES as readonly unknown[]).includes(x) ? (x as Basis) : null
const NOTE = { id: t.memoryNotes.id, kind: t.memoryNotes.kind, subject: t.memoryNotes.subject, text: t.memoryNotes.text, updatedAt: t.memoryNotes.updatedAt, source: t.memoryNotes.source, basis: t.memoryNotes.basis }

/** A note's words with case and punctuation set aside, so the same fact said twice is one. */
const sameWords = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
const mine = (userId: string, id: string) => and(eq(t.memoryNotes.id, id), eq(t.memoryNotes.userId, userId))

export const memory = {
  /**
   * Adds a note. `basis` says how Impulse knows it; none (as for every note from before it was kept) when not given.
   * `source` names where it was brought from (an Instinct export), so "Delete imported data" removes it.
   */
  async add(userId: string, kind: string, text: string, subject?: string, basis?: Basis | null, source?: string): Promise<string> {
    const [r] = await orm().insert(t.memoryNotes).values({ userId, kind, text, subject: subject ?? null, basis: basisOf(basis), source: source ?? null }).returning({ id: t.memoryNotes.id })
    return r!.id
  },
  /**
   * Saves a note unless the same one is already kept: the same kind, and the same words once case and
   * punctuation are set aside. The one already kept is freshened instead. What `remember` and learning from a
   * message both use, so a thing said twice, or saved by both, is one note.
   *
   * The note kept becomes "said" when the person said it again (what they said wins over any inference), and
   * otherwise keeps its own basis. A note with none is from before bases were kept, and most of those are what the
   * person said, so being inferred again never marks one as inferred.
   */
  async keep(userId: string, kind: string, text: string, subject?: string, basis?: Basis | null, source?: string): Promise<{ id: string; added: boolean }> {
    const same = sameWords
    const given = basisOf(basis)
    const kept = await orm().select({ id: t.memoryNotes.id, text: t.memoryNotes.text }).from(t.memoryNotes).where(and(eq(t.memoryNotes.userId, userId), eq(t.memoryNotes.kind, kind)))
    const old = kept.find((m) => same(m.text) === same(text))
    if (old) {
      await orm().update(t.memoryNotes).set({ updatedAt: new Date(), ...(given === 'said' ? { basis: given } : {}) }).where(mine(userId, old.id))
      return { id: old.id, added: false }
    }
    return { id: await memory.add(userId, kind, text, subject, given, source), added: true }
  },
  /**
   * Rewrites a note, as the person corrected it. A note that came from an account becomes theirs (no source): what
   * they said is no longer imported data, so "Delete imported data" keeps it. Its basis
   * stays unless `basis` is given (the person correcting it in their own words gives "said").
   */
  update: (userId: string, id: string, text: string, basis?: Basis | null) =>
    orm().update(t.memoryNotes).set({ text, source: null, updatedAt: new Date(), ...(basisOf(basis) ? { basis: basisOf(basis) } : {}) }).where(mine(userId, id)),
  /**
   * Forgets one of the person's notes, asked in chat or from Settings: the one way a note is deleted.
   * Undefined when it is not theirs. Each forgetting is recorded with its time, so nothing said before it is
   * learned back (learn.ts, and the agent is told in its context); only what they say again afterwards is. The
   * note's words are not kept, except for a habit: the daily pass reads the same history every day and would
   * write it back, so its key and its one sentence are kept, never the evidence, and the export lists them.
   */
  async forget(userId: string, id: string, c: Querier = db()): Promise<MemoryNote | undefined> {
    // In the caller's transaction when given one (memory/forget.ts), so the note and what was made from it go together.
    const { rows: [gone] } = await c.query<MemoryNote>(`DELETE FROM memory_notes WHERE id = $1 AND user_id = $2 RETURNING id, kind, subject, text, updated_at AS "updatedAt", source, basis`, [id, userId])
    if (!gone) return undefined
    // A note on how they deal with Impulse is written by the nightly day job (memory/day.ts) by its subject: the
    // subject alone is kept, so that job never writes it again.
    const habit = gone.kind === 'pattern' ? { key: gone.subject, text: gone.text.replace(/\s*\(evidence: [\s\S]*\)$/, '') } : gone.kind === 'style' ? { key: gone.subject } : {}
    // Stamped by the database's clock, like the messages it is compared with.
    await c.query(`INSERT INTO events (id, user_id, kind, payload, created_at, consumed_at) VALUES (gen_random_uuid()::text, $1, $2, $3, now(), now())`, [userId, FORGOTTEN, JSON.stringify({ kind: gone.kind, ...habit })])
    return gone
  },
  /** When the person last had a note forgotten: words from before then are not learned from again. */
  async lastForgotten(userId: string): Promise<Date | undefined> {
    const [r] = await orm().select({ at: sql<Date | null>`max(${t.events.createdAt})`.mapWith(t.events.createdAt) }).from(t.events).where(and(eq(t.events.userId, userId), eq(t.events.kind, FORGOTTEN)))
    return r?.at ?? undefined
  },
  /** The habits they had forgotten, as kept to keep them so: key and sentence, oldest first. */
  async forgottenHabits(userId: string): Promise<Array<{ key: string | null; text: string; at: Date }>> {
    const rows = await orm().select({ payload: t.events.payload, at: t.events.createdAt }).from(t.events).where(and(eq(t.events.userId, userId), eq(t.events.kind, FORGOTTEN), sql`${t.events.payload}->>'kind' = 'pattern'`)).orderBy(asc(t.events.createdAt))
    return rows.map((r) => {
      const p = r.payload as { key?: string | null; text?: string }
      return { key: p.key ?? null, text: p.text ?? '', at: r.at }
    })
  },
  rules: (userId: string) => orm().select(NOTE).from(t.memoryNotes).where(and(eq(t.memoryNotes.userId, userId), eq(t.memoryNotes.kind, 'rule'))).orderBy(asc(t.memoryNotes.createdAt)),
  /**
   * Notes on what the query is about, best first: each of its words a note has counts twice, and being on the
   * same subject (terms.ts) once. Words match at the start of a word, so "eat" never finds "seat". A note that
   * matches nothing is left out, so the newest notes never stand in for relevant ones; with no words to go by,
   * the newest. `kinds` keeps to those kinds, `except` leaves those out.
   */
  search(userId: string, query: string, limit = 15, only: { kinds?: string[]; except?: string[] } = {}) {
    const words = queryWords(query)
    const mine = and(
      eq(t.memoryNotes.userId, userId),
      only.kinds ? inArray(t.memoryNotes.kind, only.kinds) : undefined,
      only.except ? notInArray(t.memoryNotes.kind, only.except) : undefined,
    )
    if (!words.length) return orm().select(NOTE).from(t.memoryNotes).where(mine).orderBy(desc(t.memoryNotes.updatedAt)).limit(limit)
    const hay = sql`(coalesce(${t.memoryNotes.subject}, '') || ' ' || ${t.memoryNotes.text})`
    // Every word is letters, marks and digits only (queryWords, topicWords), so none needs escaping in a pattern.
    const has = (ws: string[]) => sql`(case when ${hay} ~* ${`\\m(${ws.join('|')})`} then 1 else 0 end)`
    const subject = topicWords(query)
    const score = sql.join([...words.map((w) => sql`2 * ${has([w])}`), ...(subject.length ? [has(subject)] : [])], sql` + `)
    return orm().select(NOTE).from(t.memoryNotes).where(and(mine, sql`${score} > 0`)).orderBy(desc(score), desc(t.memoryNotes.updatedAt)).limit(limit)
  },
  /**
   * Notes of these kinds on the query's subject alone (terms.ts), newest first; none when it touches no subject.
   * Kept apart from `search`, where shared words outscore a subject: mail is full of bookings and weekdays, and
   * those took every place from the Swiggy order a dinner request was about.
   */
  async onSubject(userId: string, query: string, limit: number, kinds: string[]): Promise<MemoryNote[]> {
    const subject = topicWords(query)
    if (!subject.length) return []
    const hay = sql`(coalesce(${t.memoryNotes.subject}, '') || ' ' || ${t.memoryNotes.text})`
    return orm().select(NOTE).from(t.memoryNotes)
      .where(and(eq(t.memoryNotes.userId, userId), inArray(t.memoryNotes.kind, kinds), sql`${hay} ~* ${`\\m(${subject.join('|')})`}`))
      .orderBy(desc(t.memoryNotes.updatedAt)).limit(limit)
  },
  /** Every note of these kinds, newest first. */
  ofKinds: (userId: string, kinds: string[]) =>
    orm().select(NOTE).from(t.memoryNotes).where(and(eq(t.memoryNotes.userId, userId), inArray(t.memoryNotes.kind, kinds))).orderBy(desc(t.memoryNotes.updatedAt)),
  all: (userId: string) => orm().select(NOTE).from(t.memoryNotes).where(eq(t.memoryNotes.userId, userId)).orderBy(asc(t.memoryNotes.kind), asc(t.memoryNotes.updatedAt)),
  /** Observations distilled from connected accounts, newest first. */
  observations: (userId: string, limit = 12) =>
    orm().select(NOTE).from(t.memoryNotes).where(and(eq(t.memoryNotes.userId, userId), eq(t.memoryNotes.kind, 'observation'))).orderBy(desc(t.memoryNotes.updatedAt)).limit(limit),
  /** Where the person lives, as told or learned (one note, subject "home"). */
  async home(userId: string) {
    return first(await orm().select(NOTE).from(t.memoryNotes).where(and(eq(t.memoryNotes.userId, userId), sql`lower(${t.memoryNotes.subject}) = 'home'`)).orderBy(desc(t.memoryNotes.updatedAt)).limit(1))
  },
  /** What was learned about using one website (one note per site), or all the sites that have one. */
  async howTo(userId: string, site: string) {
    return first(await orm().select(NOTE).from(t.memoryNotes).where(and(eq(t.memoryNotes.userId, userId), eq(t.memoryNotes.kind, 'howto'), eq(t.memoryNotes.subject, site))).limit(1))
  },
  async saveHowTo(userId: string, site: string, text: string) {
    const old = await memory.howTo(userId, site)
    if (old) await memory.update(userId, old.id, text)
    else await memory.add(userId, 'howto', text, site)
  },
  async howToSites(userId: string): Promise<string[]> {
    return (await orm().select({ subject: t.memoryNotes.subject }).from(t.memoryNotes).where(and(eq(t.memoryNotes.userId, userId), eq(t.memoryNotes.kind, 'howto'))).orderBy(asc(t.memoryNotes.subject))).map((r) => r.subject ?? '').filter(Boolean)
  },
  /** How many notes of a kind the person has (to prompt tidying when it grows). */
  async count(userId: string, kind: string): Promise<number> {
    return (await orm().select({ id: t.memoryNotes.id }).from(t.memoryNotes).where(and(eq(t.memoryNotes.userId, userId), eq(t.memoryNotes.kind, kind)))).length
  },
  /** Keeps only the newest `keep` notes of a kind (observations pile up from mail and calendar). */
  async prune(userId: string, kind: string, keep: number) {
    const old = await orm().select({ id: t.memoryNotes.id }).from(t.memoryNotes).where(and(eq(t.memoryNotes.userId, userId), eq(t.memoryNotes.kind, kind))).orderBy(desc(t.memoryNotes.updatedAt)).offset(keep)
    if (old.length) await orm().delete(t.memoryNotes).where(inArray(t.memoryNotes.id, old.map((o) => o.id)))
    return old.length
  },
  /** The latest notes of any kind (for the initiative check). */
  latest: (userId: string, limit = 25) => orm().select(NOTE).from(t.memoryNotes).where(eq(t.memoryNotes.userId, userId)).orderBy(desc(t.memoryNotes.updatedAt)).limit(limit),
}

// ---- Events (what wakes a person's agent) ----------------------------------

export type AgentEvent = { id: string; kind: string; payload: Record<string, unknown>; createdAt: Date }
const EV = { id: t.events.id, kind: t.events.kind, payload: t.events.payload, createdAt: t.events.createdAt }

export const events = {
  /**
   * Records something the user's agent should react to and wakes it. Only
   * one wake waits per user: events arriving while one waits join it.
   */
  async add(userId: string, kind: string, payload: Record<string, unknown>, opts: { at?: Date; hold?: boolean } = {}): Promise<string> {
    // The event and its wake in one transaction: written apart, a failure between the two left an event that
    // nothing would run until something else woke the person. `hold` keeps the event itself out of every wake until
    // `at` (pending reads only what has come), so a wake in the night cannot take what is meant for the morning.
    return tx(async (c) => {
      const { rows: [r] } = await c.query<{ id: string }>(`INSERT INTO events (id, user_id, kind, payload, created_at) VALUES (gen_random_uuid()::text, $1, $2, $3, $4) RETURNING id`, [userId, kind, JSON.stringify(payload), opts.hold && opts.at ? opts.at : new Date()])
      await events.wake(userId, opts.at, BACKGROUND.has(kind) ? TIMELY : 0, c)
      return r!.id
    })
  },
  /**
   * add, for many people at once (schedules firing at the morning peak): their events in one statement and
   * their wakes in another, by the same rule as wake. Not for background kinds, whose wakes wait behind replies.
   */
  async addMany(items: Array<{ userId: string; kind: string; payload: Record<string, unknown> }>, c: Querier = db()): Promise<void> {
    if (!items.length) return
    if (items.some((i) => BACKGROUND.has(i.kind))) throw new Error('addMany is for events a person is waiting on')
    await c.query(`INSERT INTO events (id, user_id, kind, payload) SELECT gen_random_uuid()::text, u, k, p FROM unnest($1::text[], $2::text[], $3::jsonb[]) AS x(u, k, p)`,
      [items.map((i) => i.userId), items.map((i) => i.kind), items.map((i) => JSON.stringify(i.payload))])
    await c.query(`WITH who AS (SELECT DISTINCT unnest($1::text[]) AS id),
        waiting AS (SELECT j.id, j.user_id FROM jobs j JOIN who ON who.id = j.user_id
          WHERE j.kind = 'agent_turn' AND j.done_at IS NULL AND j.locked_at IS NULL AND j.attempts < $2 AND j.run_at <= now()),
        raised AS (UPDATE jobs SET priority = 0 WHERE id IN (SELECT id FROM waiting) AND priority <> 0 RETURNING 1)
      INSERT INTO jobs (id, kind, user_id, payload, priority)
        SELECT gen_random_uuid()::text, 'agent_turn', who.id, '{}', 0 FROM who WHERE who.id NOT IN (SELECT user_id FROM waiting)`, [items.map((i) => i.userId), TRIES])
    jobsQueued(undefined, c)
  },
  /** Records something kept for the person without waking their agent: it waits, unconsumed, for a wake that shows it (turn.ts). */
  async keep(userId: string, kind: string, payload: Record<string, unknown>): Promise<void> {
    await orm().insert(t.events).values({ userId, kind, payload })
  },
  /** Records an event that needs no wake (already handled), e.g. an initiative check that found nothing. */
  async note(userId: string, kind: string, payload: Record<string, unknown>, at = new Date()) {
    await orm().insert(t.events).values({ userId, kind, payload, createdAt: at, consumedAt: at })
  },
  async wake(userId: string, at?: Date, priority = 0, c: Querier = db()) {
    // Only a wake that can still run counts; one that failed 5 times never will.
    // A wake queued for later (e.g. at the person's midnight) doesn't count: this one runs now.
    const { rows: [waiting] } = await c.query<{ id: string }>(`SELECT id FROM jobs WHERE user_id = $1 AND kind = 'agent_turn' AND done_at IS NULL AND locked_at IS NULL
        AND attempts < $2 AND run_at <= $3 LIMIT 1`, [userId, TRIES, at ?? new Date()])
    if (!waiting) {
      await c.query(`INSERT INTO jobs (id, kind, user_id, payload, run_at, priority) VALUES (gen_random_uuid()::text, 'agent_turn', $1, '{}', $2, $3)`, [userId, at ?? new Date(), priority])
      jobsQueued(at, c)
    }
    // Something they are waiting on joins a wake that was queued as background work: it no longer waits behind others.
    else if (priority === 0) await c.query(`UPDATE jobs SET priority = 0 WHERE id = $1 AND priority <> 0`, [waiting.id])
  },
  /**
   * The event that told the agent of a message (by its provider id), if one was made: unconsumed, or consumed in the
   * last day. Asked only when an inbound job runs a second time (gateway/inbound.ts).
   */
  forProvider: async (userId: string, providerId: string) =>
    first(await orm().select({ id: t.events.id, consumedAt: t.events.consumedAt }).from(t.events).where(and(eq(t.events.userId, userId), sql`${t.events.payload}->>'providerId' = ${providerId}`, sql`(${t.events.consumedAt} IS NULL OR ${t.events.consumedAt} > now() - interval '1 day')`)).limit(1)),
  /** Unconsumed events whose time has come, oldest first, left unconsumed (a failed turn must not lose them). */
  pending: async (userId: string) =>
    (await orm().select(EV).from(t.events).where(and(eq(t.events.userId, userId), isNull(t.events.consumedAt), lte(t.events.createdAt, sql`now()`))).orderBy(asc(t.events.createdAt))) as AgentEvent[],
  /** Marks events handled, after the turn that read them succeeded. */
  consume: (ids: string[]) => (ids.length ? orm().update(t.events).set({ consumedAt: new Date() }).where(inArray(t.events.id, ids)) : Promise.resolve()),
  /** Takes every unconsumed event for a user, oldest first, marking them consumed. */
  async take(userId: string): Promise<AgentEvent[]> {
    const evs = await events.pending(userId)
    await events.consume(evs.map((e) => e.id))
    return evs
  },
  /** When the agent last checked whether to speak first. */
  async lastInitiative(userId: string): Promise<Date | null> {
    // The later of the two kinds' latest, each one read of events_user_id_kind_created_at; a max over both at once
    // would read every check-in ever considered for them.
    const latest = (kind: string) => orm().select({ at: sql<Date | null>`max(${t.events.createdAt})`.mapWith(t.events.createdAt) }).from(t.events).where(and(eq(t.events.userId, userId), eq(t.events.kind, kind)))
    const [a, b] = await Promise.all([latest('initiative'), latest('initiative_check')])
    const at = [a[0]?.at, b[0]?.at].filter((d): d is Date => !!d).sort((x, y) => y.getTime() - x.getTime())[0]
    return at ?? null
  },
}

// ---- Spend -----------------------------------------------------------------

export const spend = {
  async add(f: { userId?: string | null; model: string; purpose: string; inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number; usd: number }) {
    const { recordToLedger } = await import('../agent/claude.ts')
    recordToLedger(f.usd)
    await orm().insert(t.spend).values({ ...f, userId: f.userId ?? null })
    // This copy's own spending counts against the caps at once, without waiting for the cache to be read again.
    ;(await import('../agent/spent.ts')).noteSpent(f.userId ?? null, f.usd)
  },
  /**
   * Everyone's spending since `since`. Calls older than 30 whole days are kept as day totals (spend_days, see
   * retention.ts) and count here by whole days, so a total from the start of a day or a month is exact.
   */
  total: async (since = new Date(0)) =>
    Number((await q<{ usd: number }>(
      `SELECT (SELECT coalesce(sum(usd), 0) FROM spend WHERE created_at >= $1) + (SELECT coalesce(sum(usd), 0) FROM spend_days WHERE day >= $1::timestamp::date) AS usd`,
      [since],
    ))[0]?.usd ?? 0),
}


// ---- Schedules -------------------------------------------------------------

export type Schedule = typeof t.schedules.$inferSelect

export const schedules = {
  async add(f: { userId: string; kind: string; title: string; cron: string | null; nextRunAt: Date; instructions: string }): Promise<string> {
    const [r] = await orm().insert(t.schedules).values({ userId: f.userId, kind: f.kind, title: f.title, cron: f.cron, nextRunAt: f.nextRunAt, payload: { instructions: f.instructions } }).returning({ id: t.schedules.id })
    return r!.id
  },
  /**
   * Stops one of the person's schedules; false when it is not theirs or already stopped. It is switched off,
   * not erased: the habit planner skips offers it has a row for, so an erased offer would be planned again.
   * A reminder that went off a moment ago and is still waiting for the agent is dropped too, so a stopped
   * schedule never speaks once more. A group's set times are kept under one of its members but are the group's
   * (groups.ts): the member's own Impulse neither lists nor cancels them.
   */
  async cancel(userId: string, id: string): Promise<boolean> {
    const rows = await orm().update(t.schedules).set({ active: false }).where(and(eq(t.schedules.id, id), eq(t.schedules.userId, userId), eq(t.schedules.active, true), ne(t.schedules.kind, 'group'))).returning({ id: t.schedules.id })
    if (!rows.length) return false
    await orm().update(t.events).set({ consumedAt: new Date() }).where(and(eq(t.events.userId, userId), eq(t.events.kind, 'timer'), isNull(t.events.consumedAt), sql`${t.events.payload}->>'scheduleId' = ${id}`))
    return true
  },
  /** Records a run and sets the next one (a one-off ends). */
  advance: (id: string, next: Date | undefined) => orm().update(t.schedules).set({ lastRunAt: new Date(), nextRunAt: next ?? null, active: !!next }).where(eq(t.schedules.id, id)),
  /**
   * Moves due schedules on to their next run (none ends it), each only if nobody else has: where it is still due
   * at the time it was seen due. Two copies that both saw one due cannot both fire it. Returns the ids this
   * caller moved on, which are the ones it may fire.
   */
  async claimMany(items: Array<{ id: string; wasDueAt: Date; next: Date | undefined }>, c: Querier = db()): Promise<Set<string>> {
    if (!items.length) return new Set()
    const { rows } = await c.query<{ id: string }>(`UPDATE schedules s SET last_run_at = now(), next_run_at = v.next, active = v.next IS NOT NULL
      FROM (SELECT unnest($1::text[]) AS id, unnest($2::timestamp[]) AS was, unnest($3::timestamp[]) AS next) v
      WHERE s.id = v.id AND s.active AND s.next_run_at = v.was RETURNING s.id`, [items.map((i) => i.id), items.map((i) => i.wasDueAt), items.map((i) => i.next ?? null)])
    return new Set(rows.map((r) => r.id))
  },
  active: (userId: string, limit = 15) =>
    orm().select().from(t.schedules).where(and(eq(t.schedules.userId, userId), eq(t.schedules.active, true), ne(t.schedules.kind, 'group'))).orderBy(sql`${t.schedules.nextRunAt} asc nulls last`).limit(limit),
  /** Every schedule still to go off (the context shows only the soonest few). */
  all: (userId: string) =>
    orm().select().from(t.schedules).where(and(eq(t.schedules.userId, userId), eq(t.schedules.active, true), ne(t.schedules.kind, 'group'))).orderBy(sql`${t.schedules.nextRunAt} asc nulls last`).limit(1000),
  /** These schedules, if they are still due at `now` and their person is active, with their time zone. */
  dueOf: (ids: string[], now: Date) =>
    ids.length
      ? orm()
          .select({ id: t.schedules.id, userId: t.schedules.userId, kind: t.schedules.kind, title: t.schedules.title, cron: t.schedules.cron, payload: t.schedules.payload, timeZone: t.users.timeZone, nextRunAt: t.schedules.nextRunAt })
          .from(t.schedules)
          .innerJoin(t.users, eq(t.users.id, t.schedules.userId))
          .where(and(inArray(t.schedules.id, ids), eq(t.schedules.active, true), sql`${t.schedules.nextRunAt} <= ${now}`, eq(t.users.status, 'active')))
          .orderBy(asc(t.schedules.nextRunAt))
      : Promise.resolve([]),
  /**
   * Takes up to `limit` due schedules, soonest first, and marks them queued in the same statement, so two copies
   * never take the same one and a pass never loads everything that is due. With `perJob`, the same statement
   * also queues a job for each `perJob` of them; without, it returns their ids for the caller to fire itself.
   * One that was queued ten minutes ago and is still due is taken again (its job was lost): firing compares
   * next_run_at, so it still goes off once.
   */
  async claimDue(now: Date, limit: number, perJob?: number): Promise<{ taken: number; queued: number; ids: string[] }> {
    const taken = `UPDATE schedules s SET queued_at = $1 WHERE s.id IN (
        SELECT d.id FROM schedules d JOIN users u ON u.id = d.user_id
        WHERE d.active AND d.next_run_at <= $1 AND u.status = 'active'
          AND (d.queued_at IS NULL OR d.queued_at < d.next_run_at OR d.queued_at < $1::timestamp - interval '10 minutes')
        ORDER BY d.next_run_at LIMIT $2 FOR UPDATE OF d SKIP LOCKED)
      RETURNING s.id, s.next_run_at`
    if (!perJob) {
      const ids = (await q<{ id: string }>(taken, [now, limit])).map((r) => r.id)
      return { taken: ids.length, queued: 0, ids }
    }
    const [r] = await q<{ taken: number; queued: number }>(`WITH taken AS (${taken}),
      queued AS (INSERT INTO jobs (id, kind, user_id, payload, priority)
        SELECT gen_random_uuid()::text, 'schedules', NULL, jsonb_build_object('ids', jsonb_agg(id ORDER BY next_run_at)), 0
        FROM (SELECT id, next_run_at, (row_number() OVER (ORDER BY next_run_at) - 1) / $3 AS g FROM taken) x GROUP BY g
        RETURNING 1)
      SELECT (SELECT count(*) FROM taken)::int AS taken, (SELECT count(*) FROM queued)::int AS queued`, [now, limit, perJob])
    if (r?.queued) jobsQueued()
    return { taken: r?.taken ?? 0, queued: r?.queued ?? 0, ids: [] }
  },
}

/** The zone the database judges a person's local time by (an unknown zone counts as UTC). `u` is their row. */
const ZONE = `(case when u.time_zone in (select name from pg_timezone_names) then u.time_zone else 'UTC' end)`
/** The first `hour`:00 in `zone` strictly after `at` (SQL expressions), as a UTC timestamp. */
const nextLocal = (at: string, zone: string, hour: number) =>
  `((date_trunc('day', (${at}::timestamptz at time zone ${zone}) - interval '${hour} hours') + interval '1 day ${hour} hours') at time zone ${zone})`

/**
 * Runs a claim and, in the same statement, queues a job of `kind` for each person it took. `claim` is SQL for
 * a CTE named `taken` with columns id, time_zone and take (true for those to act on); the job carries `at`,
 * the moment of the claim. Without `kind`, returns the people to act on instead, for the caller to act itself.
 */
async function claimPeople(claim: string, params: unknown[], o: { kind: string; at: Date; priority: number }): Promise<{ taken: number; queued: number }>
async function claimPeople(claim: string, params: unknown[]): Promise<Array<{ id: string; timeZone: string }>>
async function claimPeople(claim: string, params: unknown[], o?: { kind: string; at: Date; priority: number }) {
  if (!o) return q<{ id: string; timeZone: string }>(`WITH ${claim} SELECT id, time_zone AS "timeZone" FROM taken WHERE take`, params)
  const n = params.length
  const [r] = await q<{ taken: number; queued: number }>(`WITH ${claim},
    queued AS (INSERT INTO jobs (id, kind, user_id, payload, priority)
      SELECT gen_random_uuid()::text, $${n + 1}, id, jsonb_build_object('at', $${n + 2}::bigint), $${n + 3} FROM taken WHERE take RETURNING 1)
    SELECT (SELECT count(*) FROM taken)::int AS taken, (SELECT count(*) FROM queued)::int AS queued`, [...params, o.kind, o.at.getTime(), o.priority])
  if (r?.queued) jobsQueued()
  return r ?? { taken: 0, queued: 0 }
}

/**
 * The evening pass's claim: people whose next 20:00 has come, at most `limit`, in the order it came. Each is
 * moved on to their following 20:00 in the same statement, so two copies never take the same person and a pass
 * never reads everyone. Those for whom it is 20:00 to 20:59 now, who have written to Impulse and have not had
 * tonight's look (evening_at, twelve hours) are the ones to look at. Anyone taken late (a backlog that ran past
 * their hour) is moved on with nothing done, as before: the evening note belongs to the evening.
 */
// Served by users_next_evening. Someone who has not written this month is moved a week on with nothing queued.
const EVENING = `due AS (
      SELECT u.id, ${ZONE} AS zone,
        ${recentSql('u', '$1')} AS recent,
        extract(hour from ($1::timestamptz at time zone ${ZONE})) = 20
          AND ${recentSql('u', '$1')} AND (u.evening_at IS NULL OR u.evening_at < $1::timestamp - interval '12 hours') AS take
      FROM users u WHERE u.status = 'active' AND u.next_evening_at <= $1
      ORDER BY u.next_evening_at LIMIT $2 FOR UPDATE SKIP LOCKED),
    taken AS (UPDATE users u SET evening_at = CASE WHEN d.take THEN $1 ELSE u.evening_at END,
        next_evening_at = CASE WHEN d.recent THEN ${nextLocal('$1', 'd.zone', 20)} ELSE ${nextLocal(`($1::timestamp + ${DORMANT_WAIT})`, 'd.zone', 20)} END
      FROM due d WHERE u.id = d.id RETURNING u.id, u.time_zone, d.take)`

/** People whose evening it is and who have not had tonight's pass, taken and marked (see EVENING). */
export async function eveningUsers(now = new Date(), limit = 500) {
  return claimPeople(EVENING, [now, limit])
}

/**
 * The morning brief's overnight claim (brief/brief.ts): people whose next 03:00 has come, at most `limit`, in the order
 * it came, each moved on to their following 03:00 in the same statement, so two copies never take the same person and
 * a pass never reads everyone. Those for whom it is 02:00 to 05:59 now and who wrote this month are the ones to
 * prepare a brief for; someone taken later (a backlog) waits for tomorrow, since the brief belongs to the morning.
 * Served by users_next_brief. Someone who has not written this month is moved a week on with nothing done.
 */
const BRIEF = `due AS (
      SELECT u.id, ${ZONE} AS zone,
        ${recentSql('u', '$1')} AS recent,
        extract(hour from ($1::timestamptz at time zone ${ZONE})) BETWEEN 2 AND 5 AND ${recentSql('u', '$1')} AS take
      FROM users u WHERE u.status = 'active' AND u.next_brief_at <= $1
      ORDER BY u.next_brief_at LIMIT $2 FOR UPDATE SKIP LOCKED),
    taken AS (UPDATE users u SET next_brief_at = CASE WHEN d.recent THEN ${nextLocal('$1', 'd.zone', 3)} ELSE ${nextLocal(`($1::timestamp + ${DORMANT_WAIT})`, 'd.zone', 3)} END
      FROM due d WHERE u.id = d.id RETURNING u.id, u.time_zone, d.take)`

/**
 * The brief claim: how many were taken (moved on, whether or not their brief is due), and the people whose brief is to
 * be prepared now (see BRIEF). `taken` lets the pass tell a full batch from the last one.
 */
export async function briefClaim(now: Date, limit: number): Promise<{ taken: number; people: Array<{ id: string; timeZone: string }> }> {
  const rows = await q<{ id: string; timeZone: string; take: boolean }>(`WITH ${BRIEF} SELECT id, time_zone AS "timeZone", take FROM taken`, [now, limit])
  return { taken: rows.length, people: rows.filter((r) => r.take).map(({ id, timeZone }) => ({ id, timeZone })) }
}
/** People whose morning brief is to be prepared now, taken and moved on (see BRIEF). */
export async function briefPeople(now = new Date(), limit = 500) {
  return (await briefClaim(now, limit)).people
}

/** The evening claim, queueing an `evening` job for each person to look at. */
export async function queueEvening(now: Date, limit: number) {
  return claimPeople(EVENING, [now, limit], { kind: 'evening', at: now, priority: TIMELY })
}

/**
 * The nightly day pass's claim (memory/day.ts): people whose next 03:00 has come, at most `limit`, in the order it
 * came, each moved on to their following 03:00 in the same statement, so two copies never take the same person and a
 * pass never reads everyone. The ones to look at wrote to Impulse, or heard from it, since the start of their local
 * yesterday, and so is anyone who wrote in the last 30 days whose active days were never counted. Unlike the evening
 * note, someone taken late is still done: their day is over either way.
 */
const DAY = `due AS (
      SELECT u.id, ${ZONE} AS zone FROM users u WHERE u.status = 'active' AND u.next_day_at <= $1
      ORDER BY u.next_day_at LIMIT $2 FOR UPDATE SKIP LOCKED),
    taken AS (UPDATE users u SET next_day_at = ${nextLocal('$1', 'd.zone', 3)}
      FROM due d WHERE u.id = d.id
      RETURNING u.id, u.time_zone,
        coalesce(greatest(u.last_user_msg_at, u.last_agent_msg_at) >= ((date_trunc('day', $1::timestamptz at time zone d.zone) - interval '1 day') at time zone d.zone), false)
          OR (u.active_at IS NULL AND coalesce(u.last_user_msg_at >= $1::timestamp - interval '30 days', false)) AS take)`

/** The day claim, queueing a `day` job for each person to look at (see DAY). */
export async function queueDays(now: Date, limit: number) {
  return claimPeople(DAY, [now, limit], { kind: 'day', at: now, priority: BULK })
}

/**
 * The profile pass's claim (memory/profile.ts): people whose profile is due, at most `limit`, soonest first. Each
 * is leased forward by `leaseMs` in the same statement, so the pass does not take them again while their rewrite is
 * out; storing the rewrite clears the lease (only if it is still the one taken here).
 */
export async function queueProfiles(now: Date, limit: number, leaseMs: number) {
  return claimPeople(`taken AS (UPDATE users u SET profile_due_at = $1::timestamp + $3 * interval '1 millisecond' WHERE u.id IN (
      SELECT id FROM users WHERE status = 'active' AND profile_due_at IS NOT NULL AND profile_due_at <= $1
      ORDER BY profile_due_at LIMIT $2 FOR UPDATE SKIP LOCKED)
    RETURNING u.id, u.time_zone, true AS take)`, [now, limit, leaseMs], { kind: 'profile', at: now, priority: BULK })
}

/**
 * The check-in pass's claim. The people to consider for an unprompted message are quiet since `before` ($1),
 * not considered since `before`, and in their daytime at `now` ($2), longest-waiting first. Only people whose
 * next_initiative_at has come are read, at most `limit` ($3), so a pass never walks everyone (it used to load
 * every quiet person, and later walked past everyone at night on each pass). In the same statement each is moved
 * on: those taken are marked considered and come round again a quiet spell later. Someone at night comes round
 * at their next 09:00, and someone who has spoken since comes round a quiet spell after they last did.
 */
// Served by users_next_initiative. Someone who has not written this month is moved a week on with nothing queued.
const QUIET = `due AS (
      SELECT u.id, ${ZONE} AS zone,
        extract(hour from ($2::timestamptz at time zone ${ZONE})) between 9 and 20 AS day,
        ${recentSql('u', '$2')} AS recent,
        u.last_user_msg_at IS NOT NULL AND u.last_user_msg_at < $1 AND coalesce(u.last_agent_msg_at, u.last_user_msg_at) < $1
          AND (u.initiative_at IS NULL OR u.initiative_at < $1) AS quiet
      FROM users u WHERE u.status = 'active' AND u.next_initiative_at <= $2
      ORDER BY u.next_initiative_at LIMIT $3 FOR UPDATE SKIP LOCKED),
    taken AS (UPDATE users u SET
        initiative_at = CASE WHEN d.day AND d.quiet AND d.recent THEN $2 ELSE u.initiative_at END,
        next_initiative_at = CASE
          WHEN NOT d.recent THEN $2::timestamp + ${DORMANT_WAIT}
          WHEN NOT d.day THEN ${nextLocal('$2', 'd.zone', 9)}
          WHEN d.quiet OR u.last_user_msg_at IS NULL THEN $2::timestamp + ($2::timestamp - $1::timestamp)
          ELSE greatest(u.last_user_msg_at, u.last_agent_msg_at, u.initiative_at) + ($2::timestamp - $1::timestamp)
        END
      FROM due d WHERE u.id = d.id RETURNING u.id, u.time_zone, d.day AND d.quiet AND d.recent AS take)`

/**
 * The next people to consider for an unprompted message (see QUIET), taken and marked so two copies never take
 * the same person.
 */
export async function quietUsers(before: Date, now = new Date(), limit = 1000) {
  return claimPeople(QUIET, [before, now, limit])
}

/** The check-in claim, queueing an `initiative` job for each person to consider. */
export async function queueQuiet(before: Date, now: Date, limit: number) {
  return claimPeople(QUIET, [before, now, limit], { kind: 'initiative', at: now, priority: TIMELY })
}

/**
 * The habits pass's claim: people whose next look has come, at most `limit`, each moved on by `everyMs` and
 * queued a `habits` job in the same statement. Someone who has not written this month is moved a week on and gets
 * no job. Served by users_next_habits.
 */
export async function queueHabits(now: Date, limit: number, everyMs: number) {
  return claimPeople(`due AS (SELECT u.id, ${recentSql('u', '$1')} AS recent FROM users u WHERE u.status = 'active' AND u.next_habits_at <= $1
      ORDER BY u.next_habits_at LIMIT $2 FOR UPDATE SKIP LOCKED),
    taken AS (UPDATE users u SET next_habits_at = CASE WHEN d.recent THEN $1::timestamp + $3 * interval '1 millisecond' ELSE $1::timestamp + ${DORMANT_WAIT} END
      FROM due d WHERE u.id = d.id RETURNING u.id, u.time_zone, d.recent AS take)`, [now, limit, everyMs], { kind: 'habits', at: now, priority: BULK })
}
