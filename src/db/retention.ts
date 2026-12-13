// Retention: rows that only grow are removed once they are past their use (the rules are listed with the schema,
// in schema.ts). One periodic pass on the leading copy does it, a bounded batch at a time: each batch is one
// statement that takes its rows with SKIP LOCKED and removes them, so it never holds a table and never waits on
// work in flight. A pass takes at most `maxBatches` per rule, so a large backlog (the first pass in production)
// is worked off over several passes instead of in one long one. The worker runs it as one of its periodic passes
// (passes.ts), so only one runs at a time across every copy, as for the others.
//
// It runs every hour rather than once a night: Impulse's people are spread over every time zone, so there is no
// quiet hour to wait for, and small regular passes are gentler on the database than one large one.
import { db } from './pool.ts'
import { TRIES } from './repo.ts'
import { deleteObject } from '../storage/r2.ts'

/** Days each kind of row is kept. */
export const RETENTION = {
  jobsDone: 7, seenEvents: 30, initiativeChecks: 90, spendCalls: 30, learning: 90,
  browserSessions: 365, exportRows: 365, closedLoops: 365, confirmCodes: 1, expired: 1, googleMail: 90, googleEventsPast: 14, batchCallsDone: 7,
  phoneContacts: 90,
  // A doc or page Impulse made unasked (a check-in, the brief) that its owner never opened: removed after 60 days
  // without a change. One they opened is kept like any page, until the account goes.
  unopenedDocs: 60,
  // A morning brief's row: what it was made from and what it held, kept a month (its docs and tasks have their own),
  // since the tool of the day is never named again within TOOL_AGAIN_DAYS and is read back from these rows.
  briefs: 30,
}
const BATCH = () => Number(process.env.IMPULSE_RETENTION_BATCH) || 5_000
const BATCHES = () => Number(process.env.IMPULSE_RETENTION_BATCHES) || 200

/** Each rule: one statement that removes up to $1 rows past their age and says how many it took. */
const RULES = {
  // Served by jobs_done_at_run_at_idx. A job not done is never removed, however old.
  jobs: `DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE done_at < now() - interval '${RETENTION.jobsDone} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // A job that used up its tries is never taken again and never marked done (the person was told, see worker.ts
  // gaveUp), so it would sit among the open jobs every claim walks. Removed a week after it was made, like a done
  // one. Served by jobs_open_run_at, which holds only jobs not done.
  deadJobs: `DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE done_at IS NULL AND locked_at IS NULL AND attempts >= CASE WHEN kind = 'task_run' THEN 1 ELSE ${TRIES} END
      AND created_at < now() - interval '${RETENTION.jobsDone} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // A reply's row is removed when it ends (repo.ts); one left behind (a copy on older code ended the reply, or the
  // person's account was deleted mid-reply) no longer counts once stale, and goes after a day. The table holds a row
  // per reply running now, so this reads it whole.
  staleTurns: `DELETE FROM running_turns WHERE user_id IN (SELECT user_id FROM running_turns WHERE heartbeat_at < now() - interval '1 day' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by seen_events_seen_at.
  seenEvents: `DELETE FROM seen_events WHERE id IN (SELECT id FROM seen_events WHERE seen_at < now() - interval '${RETENTION.seenEvents} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by events_initiative_check_created_at. Only the record of a check-in that was considered; nothing reads
  // these back past a few days (lastInitiative takes the latest).
  initiativeChecks: `DELETE FROM events WHERE id IN (SELECT id FROM events WHERE kind = 'initiative_check' AND created_at < now() - interval '${RETENTION.initiativeChecks} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by learning_cases_created_at. What went wrong is learned from within days; 90 is ample to count people.
  learningCases: `DELETE FROM learning_cases WHERE id IN (SELECT id FROM learning_cases WHERE created_at < now() - interval '${RETENTION.learning} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by task_outcomes_created_at. A lesson's baseline is counted when it starts (improve/lessons.ts).
  taskOutcomes: `DELETE FROM task_outcomes WHERE task_id IN (SELECT task_id FROM task_outcomes WHERE created_at < now() - interval '${RETENTION.learning} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // A small table (a few lessons a site): lessons retired or rejected long ago.
  oldLessons: `DELETE FROM lessons WHERE id IN (SELECT id FROM lessons WHERE status <> 'active' AND coalesce(retired_at, created_at) < now() - interval '${RETENTION.learning} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by spend_created_at_idx. Whole UTC days only, and the removal and the roll-up are one statement, so a
  // reader sees each call either in spend or in spend_days, never in both and never in neither.
  spendRolledUp: `WITH gone AS (
      DELETE FROM spend WHERE id IN (SELECT id FROM spend WHERE created_at < date_trunc('day', now() - interval '${RETENTION.spendCalls} days') LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING user_id, created_at, usd),
    kept AS (
      INSERT INTO spend_days AS d (user_id, day, usd, calls)
      SELECT user_id, created_at::date, sum(usd), count(*)::int FROM gone GROUP BY user_id, created_at::date
      ON CONFLICT (user_id, day) DO UPDATE SET usd = d.usd + excluded.usd, calls = d.calls + excluded.calls)
    SELECT count(*)::int AS n FROM gone`,
  // Served by browser_sessions_started.
  browserSessions: `DELETE FROM browser_sessions WHERE id IN (SELECT id FROM browser_sessions WHERE started_at < now() - interval '${RETENTION.browserSessions} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by exports_created. Only rows whose file is gone (expired, failed): a file still kept is removed first,
  // by removeExportFiles below, which marks its row expired.
  exportRows: `DELETE FROM exports WHERE id IN (SELECT id FROM exports WHERE created_at < now() - interval '${RETENTION.exportRows} days' AND status <> 'ready' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by confirm_codes_sent_at. A code is good for minutes; one never used goes the next day.
  confirmCodes: `DELETE FROM confirm_codes WHERE (user_id, purpose) IN (SELECT user_id, purpose FROM confirm_codes WHERE sent_at < now() - interval '${RETENTION.confirmCodes} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by google_mail_at. By the mail's date: what came lately is what the copies are for.
  googleMail: `DELETE FROM google_mail WHERE (connector_id, message_id) IN (SELECT connector_id, message_id FROM google_mail WHERE at < now() - interval '${RETENTION.googleMail} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by google_events_ends. Only the past side of the calendar's window: a sync by token never sends an
  // unchanged event again, so one further ahead is kept until it passes (schema.ts google_events).
  googleEvents: `DELETE FROM google_events WHERE (connector_id, event_id) IN (SELECT connector_id, event_id FROM google_events WHERE ends < now() - interval '${RETENTION.googleEventsPast} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by batch_calls_done. A call not done is never removed, however old: its result is still owed.
  batchCalls: `DELETE FROM batch_calls WHERE id IN (SELECT id FROM batch_calls WHERE done_at < now() - interval '${RETENTION.batchCallsDone} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // What expires is removed a day after it does; nothing reads it after that. Served by sessions_expires_at. A
  // lapsed sign-in's record for the export is the sign_in event (web/auth.ts), which stays; its notifications
  // (push_subscriptions, and a phone's row in push_devices) go with it, by their foreign key.
  sessions: `DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE expires_at < now() - interval '${RETENTION.expired} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // A phone's contacts not sent by a sync for ninety days: the app is gone from the phone, or the account is quiet,
  // and other people's numbers are not kept for someone who no longer uses them. Served by phone_contacts_synced_at.
  phoneContacts: `DELETE FROM phone_contacts WHERE (user_id, phone) IN (SELECT user_id, phone FROM phone_contacts WHERE synced_at < now() - interval '${RETENTION.phoneContacts} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by secure_links_expires_at. An expired link answers as a missing one does (server.ts /api/links).
  // Morning briefs past their two weeks (brief/brief.ts). Served by briefs_created_at.
  briefs: `DELETE FROM briefs WHERE id IN (SELECT id FROM briefs WHERE created_at < now() - interval '${RETENTION.briefs} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Read-only links to a page or task, a day after they stop opening it (pages/views.ts). Served by page_views_expires_at.
  pageViews: `DELETE FROM page_views WHERE token_hash IN (SELECT token_hash FROM page_views WHERE expires_at < now() - interval '${RETENTION.expired} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  secureLinks: `DELETE FROM secure_links WHERE id IN (SELECT id FROM secure_links WHERE expires_at < now() - interval '${RETENTION.expired} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by passkey_challenges_expires_at. Each new challenge also clears those long past (web/passkeys.ts); this
  // takes the rest when none is made.
  passkeyChallenges: `DELETE FROM passkey_challenges WHERE key IN (SELECT key FROM passkey_challenges WHERE expires_at < now() - interval '${RETENTION.expired} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by limits_reset_at. A counter whose window has closed counts again from nothing, so its row is not needed.
  limits: `DELETE FROM limits WHERE key IN (SELECT key FROM limits WHERE reset_at < now() - interval '${RETENTION.expired} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by connect_links_revoked, which holds only revoked links. Making a link again revokes the old one, and a
  // revoked link answers as an unknown one (people/people.ts linkOwner), so nothing reads it after that. The live
  // link is kept however old: it is the one the person shares.
  connectLinks: `DELETE FROM connect_links WHERE token IN (SELECT token FROM connect_links WHERE revoked_at < now() - interval '${RETENTION.expired} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
  // Served by open_loops_closed, which holds only closed loops. Every reader but the export takes only open ones
  // (repo.ts loops); the export lists the closed ones as the person's decisions, so they are kept a year, like
  // their other history of what Impulse did. One still open is never removed: Impulse is still waiting on it.
  closedLoops: `DELETE FROM open_loops WHERE id IN (SELECT id FROM open_loops WHERE closed_at < now() - interval '${RETENTION.closedLoops} days' LIMIT $1 FOR UPDATE SKIP LOCKED)`,
} as const

export type PassResult = Record<keyof typeof RULES | 'exportFiles' | 'unopenedDocs', number>

/**
 * Removes the pages Impulse made unasked that nobody opened in RETENTION.unopenedDocs days, up to `batch` of them:
 * their stored files first (what it wrote and its picture), then the row, so a file that fails to go keeps its row
 * for the next pass. Served by pages_unasked_unopened. Only the leading copy runs the pass.
 */
async function removeUnopenedDocs(batch: number, removeFile: (key: string) => Promise<void>): Promise<number> {
  const { rows } = await db().query<{ id: string; r2_key: string; image_key: string | null }>(
    `SELECT id, r2_key, image_key FROM pages WHERE made_unasked AND opened_at IS NULL AND updated_at < now() - interval '${RETENTION.unopenedDocs} days' ORDER BY updated_at LIMIT $1`,
    [batch],
  )
  let removed = 0
  for (const r of rows) {
    try {
      await removeFile(r.r2_key)
      if (r.image_key) await removeFile(r.image_key)
    } catch (err) {
      console.error('[retention] unopened doc', r.id, String(err).slice(0, 200))
      continue
    }
    // Opened in the very moment its file went: the row stays, and the link says the page is no longer here.
    const d = await db().query(`DELETE FROM pages WHERE id = $1 AND opened_at IS NULL`, [r.id])
    removed += d.rowCount ?? 0
  }
  return removed
}

/**
 * Removes the zip of each export past its expires_at, then marks its row expired, up to `batch` of them. The file
 * goes first, so a removal that fails leaves the row ready and the next pass tries again. Served by
 * exports_ready_expires. Only the leading copy runs the pass, so two never take the same export.
 */
async function removeExportFiles(batch: number, removeFile: (key: string) => Promise<void>): Promise<number> {
  const { rows } = await db().query<{ id: string; r2_key: string | null }>(`SELECT id, r2_key FROM exports WHERE status = 'ready' AND expires_at < now() ORDER BY expires_at LIMIT $1`, [batch])
  let removed = 0
  for (const r of rows) {
    try {
      if (r.r2_key) await removeFile(r.r2_key)
    } catch (err) {
      console.error('[retention] export file', r.id, String(err).slice(0, 200))
      continue
    }
    await db().query(`UPDATE exports SET status = 'expired' WHERE id = $1 AND status = 'ready'`, [r.id])
    removed++
  }
  return removed
}

/** One pass of every rule. */
export async function retentionPass(o: { batch?: number; maxBatches?: number; removeFile?: (key: string) => Promise<void> } = {}): Promise<PassResult> {
  const batch = o.batch ?? BATCH()
  const maxBatches = o.maxBatches ?? BATCHES()
  const out: PassResult = {
    jobs: 0, deadJobs: 0, staleTurns: 0, seenEvents: 0, initiativeChecks: 0, learningCases: 0, taskOutcomes: 0, oldLessons: 0, spendRolledUp: 0,
    browserSessions: 0, exportRows: 0, confirmCodes: 0, googleMail: 0, googleEvents: 0, batchCalls: 0, exportFiles: 0, unopenedDocs: 0,
    sessions: 0, pageViews: 0, briefs: 0, secureLinks: 0, passkeyChallenges: 0, limits: 0, connectLinks: 0, closedLoops: 0, phoneContacts: 0,
  }
  // Export files first, so a row whose file has just gone is not left for a pass a year away.
  for (let i = 0; i < maxBatches; i++) {
    const took = await removeExportFiles(batch, o.removeFile ?? deleteObject)
    out.exportFiles += took
    if (took < batch) break
  }
  for (let i = 0; i < maxBatches; i++) {
    const took = await removeUnopenedDocs(batch, o.removeFile ?? deleteObject)
    out.unopenedDocs += took
    if (took < batch) break
  }
  for (const [rule, statement] of Object.entries(RULES) as Array<[keyof typeof RULES, string]>) {
    for (let i = 0; i < maxBatches; i++) {
      const r = await db().query<{ n: number }>(statement, [batch])
      // The roll-up says how many calls it took; a delete, how many rows it removed.
      const took = rule === 'spendRolledUp' ? Number(r.rows[0]?.n ?? 0) : r.rowCount ?? 0
      out[rule] += took
      if (took < batch) break
    }
  }
  return out
}

/**
 * How many hours the oldest row a rule should have removed is past its age (0 when nothing is): the capacity
 * watch (capacity.ts) reads it and warns the people who run Impulse when the clean-up falls behind. Each part is
 * one read of the start of an index.
 */
export async function backlogHours(): Promise<number> {
  const c = await db().connect()
  try {
    const { rows } = await c.query<{ h: number | null }>(`SELECT greatest(
        (SELECT extract(epoch FROM now() - interval '${RETENTION.jobsDone} days' - min(done_at)) FROM jobs WHERE done_at IS NOT NULL),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.seenEvents} days' - min(seen_at)) FROM seen_events),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.initiativeChecks} days' - min(created_at)) FROM events WHERE kind = 'initiative_check'),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.learning} days' - min(created_at)) FROM learning_cases),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.learning} days' - min(created_at)) FROM task_outcomes),
        (SELECT extract(epoch FROM date_trunc('day', now() - interval '${RETENTION.spendCalls} days') - min(created_at)) FROM spend),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.browserSessions} days' - min(started_at)) FROM browser_sessions),
        (SELECT extract(epoch FROM now() - min(expires_at)) FROM exports WHERE status = 'ready'),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.confirmCodes} days' - min(sent_at)) FROM confirm_codes),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.googleMail} days' - min(at)) FROM google_mail),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.googleEventsPast} days' - min(ends)) FROM google_events),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.batchCallsDone} days' - min(done_at)) FROM batch_calls),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.expired} days' - min(expires_at)) FROM sessions),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.expired} days' - min(expires_at)) FROM secure_links),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.expired} days' - min(expires_at)) FROM passkey_challenges),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.expired} days' - min(reset_at)) FROM limits),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.expired} days' - min(revoked_at)) FROM connect_links WHERE revoked_at IS NOT NULL),
        (SELECT extract(epoch FROM now() - interval '${RETENTION.closedLoops} days' - min(closed_at)) FROM open_loops WHERE closed_at IS NOT NULL)
      ) / 3600 AS h`)
    return Math.max(0, Number(rows[0]?.h ?? 0))
  } finally {
    c.release()
  }
}

/** The retention pass as the worker runs it: a line in the log for what it removed, and the owner told if it fails. */
export async function retentionTick(pass: () => Promise<PassResult> = retentionPass): Promise<void> {
  try {
    const r = await pass()
    if (Object.values(r).some((n) => n > 0)) console.log(`[retention] removed ${r.jobs} done jobs, ${r.deadJobs} jobs out of tries, ${r.staleTurns} stale reply rows, ${r.seenEvents} webhook ids, ${r.initiativeChecks} check-in records, ${r.learningCases} learning cases, ${r.taskOutcomes} task outcomes, ${r.oldLessons} old lessons, ${r.browserSessions} browser sessions, ${r.exportFiles} export files, ${r.exportRows} export rows, ${r.confirmCodes} confirm codes, ${r.googleMail} mail copies, ${r.googleEvents} past calendar events, ${r.batchCalls} batched calls, ${r.sessions} lapsed sign-ins, ${r.secureLinks} secure links, ${r.passkeyChallenges} passkey challenges, ${r.limits} limit windows, ${r.connectLinks} revoked connect links, ${r.closedLoops} closed loops; rolled up ${r.spendRolledUp} model calls`)
  } catch (err) {
    console.error('[retention]', err)
    const { alertOwner } = await import('../safety/alerts.ts')
    await alertOwner('retention:error', `the hourly clean-up of old rows failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`)
  }
}
