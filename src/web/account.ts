// Account changes and deletion (R14.4, R14.5). Deleting an account erases
// what Impulse holds about the person: messages, memory, vault, connections,
// pages, files and the browser profile; the row stays only as a tombstone so
// the phone number can sign up again. What they shared with a trusted contact
// (the connection both ways, what their assistants said, files sent either
// way) goes too; what the contact's own assistant was told stays the
// contact's, with the person named only as a deleted account.
import { jobsQueued } from '../db/wake.ts'
import { and, eq, inArray, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm'
import { db, orm, tx } from '../db/pool.ts'
import { changed } from '../db/changes.ts'
import * as t from '../db/schema.ts'
import { pages } from '../pages/pages.ts'
import { deleteObject, deletePrefix } from '../storage/r2.ts'
import { EXPORTS_FOLDER, IMPORTS_FOLDER, OWN_PREFIXES } from '../storage/keys.ts'
import { INSTINCT_DISTILLED } from '../import/instinct.ts'
import { events, identities, jobs, PgSandboxRegistry, TRIES, users, type UserFields } from '../db/repo.ts'
import { config } from '../config.ts'
import { currencyInfo, currencyOfCountry, formatMoney } from '../money.ts'
import { e2b, hasMachines } from '../computer/machines.ts'
import { PROFILE_WRITTEN } from '../memory/profile.ts'
import { IMPORTED_DELETED } from '../memory/forgotten.ts'
import { PATTERNS_WRITTEN } from '../memory/patterns.ts'
import { forgetCalls } from '../agent/batch.ts'
import { eraseCases } from '../improve/cases.ts'
import { BIRTHDAY } from '../schedule/list.ts'

/**
 * Removes everything Impulse kept from connected accounts and disconnects them: every note with a source (written
 * by the year-long read that was removed, until the cleanup takes them, and those brought over from an Instinct
 * export, import/run.ts), the observations noticed in new mail and
 * the calendar (those from before sources were kept too), the orders read from mail, the reminders planned for deadlines
 * their mail gave, any birthday reminders the
 * read planned, and the accounts themselves, which takes with them the copies of their mail and calendar
 * (google_mail, google_events) and their push watches (google_watches). They can be connected again at any time.
 */
export async function deleteImportedData(userId: string) {
  // Docs Impulse wrote from their mail, calendar or Drive (pages/doc.ts) hold what was read there. Their files go
  // first, while the rows still name them: the account erase finds a page's files only through its row.
  const { rows: docs } = await db().query<{ id: string }>(`SELECT id FROM pages WHERE user_id = $1 AND from_account`, [userId])
  if (config.r2.bucket) for (const { id } of docs) for (const p of [`pages/${id}.`, `pages/${id}-`, `pages/${id}/`]) await deletePrefix(p)
  // Google is told to stop pushing for these accounts first (connect/push.ts), in a few seconds at most.
  await (await import('../connect/push.ts')).stopWatchesFirst(userId)
  await tx(async (c) => {
    // Their accounts are locked first: a look at their mail already reading (connect/observe.ts distil) holds them
    // shared while it writes, so this waits for it and then removes what it wrote, and one that ends after this finds
    // no account and writes nothing.
    await c.query(`SELECT id FROM connectors WHERE user_id = $1 FOR UPDATE`, [userId])
    // The profile is written partly from what was noticed in their accounts (memory/profile.ts), so it goes too, and
    // is written afresh from what is left.
    await c.query(`DELETE FROM memory_notes WHERE user_id = $1 AND (kind = 'observation' OR kind = 'profile' OR source IS NOT NULL)`, [userId])
    // The reminders planned for deadlines their mail gave (connect/deadlines.ts) came from it too. One that has gone
    // off is also a timer event holding its wording, said or still waiting to be: those go first, so a reminder
    // that fired a moment before this is not said after it. Through the person's events by kind.
    await c.query(`DELETE FROM events WHERE user_id = $1 AND kind = 'timer' AND payload->>'scheduleId' IN (SELECT id FROM schedules WHERE user_id = $1 AND (kind = $2 OR payload->>'from' = 'mail'))`, [userId, BIRTHDAY])
    await c.query(`DELETE FROM schedules WHERE user_id = $1 AND (kind = $2 OR payload->>'from' = 'mail')`, [userId, BIRTHDAY])
    // Orders read from their mail are imported too. Those Impulse placed for them are its own record, and stay.
    await c.query(`DELETE FROM orders WHERE user_id = $1 AND source = 'mail'`, [userId])
    await c.query(`DELETE FROM pages WHERE user_id = $1 AND from_account`, [userId])
    // A morning brief is written from what was read in their accounts (brief/brief.ts).
    await c.query(`DELETE FROM briefs WHERE user_id = $1`, [userId])
    // What a task's page showed from their accounts (shared/task.ts): a suggestion that rests on it goes whole, and
    // any other task keeps its work but loses the lines read there and why it was suggested.
    await c.query(`DELETE FROM tasks WHERE user_id = $1 AND status = 'suggested' AND from_account`, [userId])
    await c.query(`DELETE FROM task_updates WHERE user_id = $1 AND source_kind = ANY($2)`, [userId, ['mail', 'calendar', 'drive']])
    await c.query(`UPDATE tasks SET why = NULL, steps = NULL, offer = NULL, from_account = false WHERE user_id = $1 AND from_account`, [userId])
    await c.query(`DELETE FROM connectors WHERE user_id = $1`, [userId])
    await c.query(`UPDATE users SET profile_due_at = now() WHERE id = $1`, [userId])
    // A profile or habits rewrite asked before this, whose answer is already back, is refused (memory/forgotten.ts).
    await c.query(`INSERT INTO events (id, user_id, kind, payload, created_at, consumed_at) VALUES (gen_random_uuid()::text, $1, $2, '{}', now(), now())`, [userId, IMPORTED_DELETED])
  })
  // Model calls still out that hold what was read (a profile rewrite, habits being learned, an Instinct export being
  // read), so none writes it back
  // later. One already in a batch is scrubbed rather than deleted, so its batch is still collected and deleted at the API.
  await forgetCalls(userId, [PROFILE_WRITTEN, PATTERNS_WRITTEN, INSTINCT_DISTILLED, 'brief_prepared'])
}

/**
 * The storage folders kept under a person's id: every file they ever sent (photos, documents, voice notes, mail
 * attachments), and every file kept for them, which is what tasks and connected accounts saved, screenshots,
 * voice replies, made images, the pictures of links they shared, files they sent a trusted contact, and their data
 * exports. An export is not among their own files (OWN_PREFIXES): it leaves only through the code check.
 */
export const PERSON_FOLDERS = [...OWN_PREFIXES, 'previews', 'shared', EXPORTS_FOLDER, IMPORTS_FOLDER]

/** When the erase is run once more after an account is deleted, to sweep late writes: an hour, and a day. */
const ERASE_AGAIN: Array<[string, number]> = [['hour', 3600_000], ['day', 86400_000]]

/** How long an erase job waits before a worker takes it: the deletion first erases in place, and the job is the retry. */
const ERASE_RETRY_MS = 10 * 60_000

/**
 * Deletes an account in two steps, so a failure part way never leaves it active but emptied. First, in one
 * transaction: the row becomes a tombstone (the number is free to sign up again), every sign-in ends, its chats stop
 * answering for it (identities, and messages still waiting under its chats), and an erase job is queued. Then the
 * erase runs here; if it fails, the job runs it again on a worker, and scripts/cleanup-deleted-accounts.ts finds any
 * deleted account that still holds something. Erasing is idempotent.
 */
export async function deleteAccount(userId: string) {
  // Worked out before the number is replaced: messages waiting under a chat are found by it (gateway/intake.ts).
  const { threadsOf } = await import('../gateway/intake.ts')
  const [person] = await orm().select({ phone: t.users.phone }).from(t.users).where(eq(t.users.id, userId))
  const threads = threadsOf(await identities.forUser(userId), person?.phone)
  let pageIds: string[] = []
  let sharedKeys: string[] = []
  const job = await tx(async (c) => {
    await c.query(`UPDATE users SET status = 'deleted', phone = 'deleted:' || id, name = NULL, email = NULL, birth_date = NULL, gender = NULL, agent_email = NULL, signup_place = NULL WHERE id = $1`, [userId])
    await c.query(`DELETE FROM sessions WHERE user_id = $1`, [userId])
    await c.query(`DELETE FROM identities WHERE user_id = $1`, [userId])
    if (threads.length) await c.query(`DELETE FROM jobs WHERE kind = 'inbound' AND done_at IS NULL AND user_id = ANY($1::text[])`, [threads])
    // Under no person: the erase deletes every job of theirs, and must not delete itself. It holds their pages' ids,
    // whose files are kept under the page's id: a run after the page rows went still finds them.
    const { rows: owned } = await c.query<{ id: string }>(`SELECT id FROM pages WHERE user_id = $1`, [userId])
    pageIds = owned.map((r) => r.id)
    // Files shared with them or by them are kept under the sender's folder, found only by the message that carried
    // them: their keys ride in the job too.
    const { rows: files } = await c.query<{ key: string }>(`SELECT file_key AS key FROM agent_messages WHERE (from_user_id = $1 OR to_user_id = $1) AND file_key IS NOT NULL`, [userId])
    sharedKeys = files.map((f) => f.key)
    const payload = { userId, pages: pageIds, shared: sharedKeys }
    const r = await c.query<{ id: string }>(`INSERT INTO jobs (id, kind, user_id, payload, run_at) VALUES (gen_random_uuid()::text, 'erase_account', NULL, $1, now() + $2 * interval '1 millisecond') RETURNING id`, [JSON.stringify(payload), ERASE_RETRY_MS])
    // The same erase, once an hour later and once a day later: a reply or task still running when the account went
    // may write after the erase, and an outage longer than the first job's tries is caught then. With nothing left,
    // each is a few indexed deletes that find nothing and a few storage listings.
    for (const [name, ms] of ERASE_AGAIN) await jobs.addOnce(`erase:${userId}:${name}`, 'erase_account', null, payload, new Date(Date.now() + ms), 0, c)
    jobsQueued(Date.now() + ERASE_RETRY_MS, c)
    return r.rows[0]!.id
  })
  // Its live Chat streams end on whichever copy holds them (web/live.ts).
  changed.ended({ userId })
  try {
    await eraseAccount(userId, { pages: pageIds, shared: sharedKeys })
    await orm().delete(t.jobs).where(and(eq(t.jobs.id, job), isNull(t.jobs.lockedAt)))
  } catch (err) {
    console.error('[delete] erase left for its job', String(err).slice(0, 200))
  }
}

/** Stored files an erase could not remove, by folder (never which: a folder is named by the person's id). */
export class EraseLeft extends Error {
  readonly left: number
  constructor(left: number) {
    super(`${left} stored folder(s) were not removed`)
    this.left = left
  }
}

/**
 * Removes a person's stored files: files shared with them, their pages' files, their browser profile and every
 * folder kept under their id.
 * Past a folder that fails it goes on with the rest. Returns how many could not be cleared.
 */
async function eraseStored(userId: string, pageIds: string[], sharedKeys: string[] = []): Promise<number> {
  if (!config.r2.bucket) return 0
  let left = 0
  // Files someone shared with them sit under the sender's folder, found only by keys (from the job, or the messages).
  for (const key of sharedKeys) await deleteObject(key).catch(() => void left++)
  const clear = (p: string) => deletePrefix(p).then(() => undefined, () => void left++)
  // A page's HTML or data (pages/<id>.html), its pictures (pages/<id>-photo-…) and what a guide keeps (pages/<id>/).
  for (const id of pageIds) for (const p of [`pages/${id}.`, `pages/${id}-`, `pages/${id}/`]) await clear(p)
  await deleteObject(`profiles/${userId}.tgz`).catch(() => void left++)
  for (const kind of PERSON_FOLDERS) await clear(`${kind}/${userId}/`)
  return left
}

/**
 * The erase_account job: a deletion whose erase failed in place, run again until it finishes. A run that fails
 * throws, so the worker tries again; after its last try the owner is told how many folders are left, never which.
 */
export async function eraseJob(payload: unknown, attempts = 1) {
  const p = (payload ?? {}) as { userId?: unknown; pages?: unknown; shared?: unknown }
  const userId = p.userId
  if (typeof userId !== 'string') return
  const [u] = await orm().select({ status: t.users.status }).from(t.users).where(eq(t.users.id, userId))
  // Only ever an account that is deleted: a job made by mistake erases nothing.
  if (u?.status !== 'deleted') return
  try {
    const strings = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [])
    await eraseAccount(userId, { pages: strings(p.pages), shared: strings(p.shared) })
  } catch (err) {
    if (err instanceof EraseLeft && attempts >= TRIES) {
      const { alertOwner } = await import('../safety/alerts.ts')
      await alertOwner('erase-left', `An account erase left ${err.left} stored folder(s) after its last try. Its rows are all gone. Run scripts/cleanup-deleted-accounts.ts once storage answers again.`)
    }
    throw err
  }
}

/**
 * Everything deleting an account erases, short of making its row a tombstone. It can be run again on an account
 * already deleted, and finds nothing more the second time (scripts/cleanup-deleted-accounts.ts does that).
 */
export async function eraseAccount(userId: string, o: { pages?: string[]; shared?: string[] } = {}) {
  // Their pages' ids, read before the rows go: a page's files are kept under its id, not the person's (pages.ts).
  // Those the deletion noted (the erase job's payload) are added, so a run after the rows went still finds them.
  const pageIds = [...new Set([...(o.pages ?? []), ...(await pages.ids(userId))])]
  // Destroy the person's sandboxes (browser, computer, forks) at E2B. One whose kill failed is still running, so
  // it keeps a row under the person, and the sweep (computer/machines.ts) kills it later: nothing protects the
  // sandboxes of a deleted account. If it all fails, every row is kept.
  const registry = new PgSandboxRegistry()
  const known = await registry.all(userId)
  const alive = hasMachines() ? await e2b().destroyAll(userId, known).catch((err) => (console.error('[delete] sandboxes', err), known)) : []
  for (const id of alive) await registry.remember(id, userId)
  const db = orm()
  const sharedKeys = [...new Set([...(o.shared ?? []), ...(await forgetBetween(userId))])]
  await db.delete(t.messages).where(eq(t.messages.userId, userId))
  await db.delete(t.topics).where(eq(t.topics.userId, userId))
  await db.delete(t.questions).where(eq(t.questions.userId, userId))
  await db.delete(t.events).where(eq(t.events.userId, userId))
  await db.delete(t.jobs).where(eq(t.jobs.userId, userId))
  await db.delete(t.runningTurns).where(eq(t.runningTurns.userId, userId))
  // Messages they sent that are still waiting to be handled are kept under their chat, not their id, and hold what
  // they wrote: those go now too, while their channels can still say which chats are theirs (gateway/intake.ts).
  const { threadsOf } = await import('../gateway/intake.ts')
  const person = await db.select({ phone: t.users.phone }).from(t.users).where(eq(t.users.id, userId))
  await jobs.eraseInbound(threadsOf(await identities.forUser(userId), person[0]?.phone))
  await db.delete(t.secureLinks).where(eq(t.secureLinks.userId, userId))
  await db.delete(t.pageViews).where(eq(t.pageViews.userId, userId))
  await db.delete(t.sandboxes).where(alive.length ? and(eq(t.sandboxes.userId, userId), notInArray(t.sandboxes.id, alive)) : eq(t.sandboxes.userId, userId))
  await db.delete(t.spend).where(eq(t.spend.userId, userId))
  await db.delete(t.spendDays).where(eq(t.spendDays.userId, userId))
  await db.delete(t.identities).where(eq(t.identities.userId, userId))
  await db.delete(t.sessions).where(eq(t.sessions.userId, userId))
  // Its live Chat streams end on whichever copy holds them (web/live.ts).
  changed.ended({ userId })
  await db.delete(t.vaultItems).where(eq(t.vaultItems.userId, userId))
  await db.delete(t.taskUpdates).where(eq(t.taskUpdates.userId, userId))
  await db.delete(t.briefs).where(eq(t.briefs.userId, userId))
  await db.delete(t.tasks).where(eq(t.tasks.userId, userId))
  await db.delete(t.openLoops).where(eq(t.openLoops.userId, userId))
  await db.delete(t.schedules).where(eq(t.schedules.userId, userId))
  await db.delete(t.pages).where(eq(t.pages.userId, userId))
  await db.delete(t.memoryNotes).where(eq(t.memoryNotes.userId, userId))
  await db.delete(t.orders).where(eq(t.orders.userId, userId))
  await (await import('../connect/push.ts')).stopWatchesFirst(userId)
  await db.delete(t.connectors).where(eq(t.connectors.userId, userId))
  // Ways in that would still answer for the tombstone: passkeys, a connect link, an invite link.
  await db.delete(t.passkeys).where(eq(t.passkeys.userId, userId))
  await db.delete(t.passkeyChallenges).where(eq(t.passkeyChallenges.userId, userId))
  await db.delete(t.pushSubscriptions).where(eq(t.pushSubscriptions.userId, userId))
  await db.delete(t.pushDevices).where(eq(t.pushDevices.userId, userId))
  // Other people's numbers, from their phone: gone with the account.
  await db.delete(t.phoneContacts).where(eq(t.phoneContacts.userId, userId))
  await db.delete(t.connectLinks).where(eq(t.connectLinks.userId, userId))
  await db.delete(t.invites).where(eq(t.invites.ownerId, userId))
  // The rest kept per person. The tombstone is updated, not deleted, so the tables that cascade from it do not.
  // Their calls, and the calls other people made to their Impulse: what was said on those is theirs as well.
  await db.delete(t.calls).where(or(eq(t.calls.userId, userId), eq(t.calls.calleeId, userId)))
  await db.delete(t.usage).where(eq(t.usage.userId, userId))
  await db.delete(t.featureAccess).where(eq(t.featureAccess.userId, userId))
  await db.delete(t.cvvHolders).where(eq(t.cvvHolders.userId, userId))
  await db.delete(t.browserLeases).where(eq(t.browserLeases.userId, userId))
  await db.delete(t.chatState).where(eq(t.chatState.userId, userId))
  await db.delete(t.chatVersions).where(eq(t.chatVersions.owner, userId))
  await db.delete(t.messageState).where(eq(t.messageState.userId, userId))
  await db.delete(t.groupMembers).where(eq(t.groupMembers.userId, userId))
  // Their timeline, browser use, exports (the files went with their folder), codes and batched model calls. The
  // copies of their mail and calendar went with their accounts; these are deleted by person as well, in case a
  // copy outlived its account.
  await db.delete(t.days).where(eq(t.days.userId, userId))
  await db.delete(t.browserSessions).where(eq(t.browserSessions.userId, userId))
  await db.delete(t.dataExports).where(eq(t.dataExports.userId, userId))
  await db.delete(t.confirmCodes).where(eq(t.confirmCodes.userId, userId))
  // A call already in a batch is scrubbed of them, so its batch is still collected and deleted at the API.
  await forgetCalls(userId)
  await db.delete(t.googleMail).where(eq(t.googleMail.userId, userId))
  await db.delete(t.googleEvents).where(eq(t.googleEvents.userId, userId))
  // What went wrong for them, kept to help improve Impulse: found by their key, since a case holds no user id.
  await eraseCases(userId)
  // Their stored files last, once no row of theirs is left to read. A folder that could not be cleared fails the
  // erase, so its job runs it again; everything above finds nothing the second time.
  const left = await eraseStored(userId, pageIds, sharedKeys)
  if (left) throw new EraseLeft(left)
}

/** How someone who deleted their account is named in what other people keep. */
const GONE = 'Deleted account'

/**
 * Trusted people (R10). A connection and a message between two assistants are shared rows, so both directions
 * go: the other person's row would otherwise point at a number that is free to sign up again, and a pending
 * request would reach whoever takes it. A file sent either way is sealed for the pair, so it goes as well: its key
 * is returned, to be removed with their other stored files.
 * What the other person's assistant was told is their own record and stays, without this person's id or number.
 */
async function forgetBetween(userId: string): Promise<string[]> {
  const db = orm()
  const said = or(eq(t.agentMessages.fromUserId, userId), eq(t.agentMessages.toUserId, userId))
  const linked = or(eq(t.connections.fromUserId, userId), eq(t.connections.toUserId, userId))
  const messages = await db.select({ from: t.agentMessages.fromUserId, to: t.agentMessages.toUserId, fileKey: t.agentMessages.fileKey }).from(t.agentMessages).where(said)
  const connections = await db.select({ id: t.connections.id, from: t.connections.fromUserId, to: t.connections.toUserId }).from(t.connections).where(linked)
  const others = [...new Set([...messages, ...connections].flatMap((r) => [r.from, r.to]))].filter((id): id is string => !!id && id !== userId)
  if (others.length) {
    const theirs = inArray(t.events.userId, others)
    const p = t.events.payload
    const requests = connections.length ? and(eq(t.events.kind, 'connection_request'), inArray(sql`${p}->>'connectionId'`, connections.map((c) => c.id))) : sql`false`
    // Nothing from this person is left waiting for the other's assistant: a message, a request or an accept from
    // someone who is gone is marked handled, so it is never acted on. This is done first, while their id is
    // still there to find it by.
    await db.update(t.events).set({ consumedAt: new Date() }).where(and(theirs, isNull(t.events.consumedAt), or(sql`${p}->>'fromUserId' = ${userId}`, sql`${p}->>'byUserId' = ${userId}`, requests)))
    await db.update(t.events).set({ payload: sql`(${p} - 'fromUserId' - 'fromPhone') || ${JSON.stringify({ fromName: GONE })}::jsonb` }).where(and(theirs, or(sql`${p}->>'fromUserId' = ${userId}`, requests)))
    await db.update(t.events).set({ payload: sql`(${p} - 'byUserId') || ${JSON.stringify({ byName: GONE })}::jsonb` }).where(and(theirs, sql`${p}->>'byUserId' = ${userId}`))
  }
  await db.delete(t.agentMessages).where(said)
  await db.delete(t.connections).where(linked)
  // A file sent either way, removed with the rest of their stored files once no row is left (eraseStored).
  return messages.flatMap((m) => (m.fileKey ? [m.fileKey] : []))
}

export async function updateAccount(userId: string, f: { name?: string; trainingOptIn?: boolean; connectionsOn?: boolean; timeZone?: string; autopayLimit?: number }) {
  const set: UserFields = {}
  if (f.name !== undefined) {
    if (!f.name.trim()) throw new Error('Name cannot be empty.')
    set.name = f.name.trim()
  }
  if (f.trainingOptIn !== undefined) set.trainingOptIn = !!f.trainingOptIn
  if (f.connectionsOn !== undefined) set.connectionsOn = !!f.connectionsOn
  if (f.timeZone) set.timeZone = f.timeZone
  if (f.autopayLimit !== undefined) {
    const n = Math.floor(Number(f.autopayLimit))
    if (n === 0) set.autopayLimit = 0
    else {
      // In the currency of their country, stamped here and never taken from the request, with a cap that fits it.
      const code = currencyOfCountry((await users.byId(userId))?.country)
      if (!code) throw new Error('Spending without asking is not offered in your currency yet.')
      const { max } = currencyInfo(code)
      if (!(n > 0 && n <= max)) throw new Error(`Enter a limit between 0 and ${formatMoney(max, code)}.`)
      set.autopayLimit = n
      set.autopayCurrency = code
    }
  }
  if (!Object.keys(set).length) return
  // Each privacy setting that really changes is kept as a consent, with its new value, so the person's export can
  // show the history of their choices and not only where they stand now.
  const was = set.trainingOptIn !== undefined || set.connectionsOn !== undefined ? await users.byId(userId) : undefined
  await users.update(userId, set)
  for (const setting of CONSENTS) {
    const value = set[setting]
    if (was && value !== undefined && value !== was[setting]) await events.note(userId, 'consent', { setting, value })
  }
}

/** The settings whose changes are kept as consents (the export's account.md shows their history). */
export const CONSENTS = ['trainingOptIn', 'connectionsOn'] as const
