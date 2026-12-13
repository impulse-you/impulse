// The database schema (Drizzle). Changes go through versioned migrations:
// edit this file, `npm run db:generate`, review the SQL in drizzle/, then
// `npm run db:migrate`. Never `drizzle-kit push`.
//
// Timestamps are `timestamp(3)` holding UTC (see pool.ts). Ids are random
// UUIDs made by the app.
//
// Growing tables. Each has a retention rule (src/db/retention.ts removes what is past it, a bounded batch at a
// time) or is the person's own data, kept until they erase it:
// - jobs: removed 7 days after they are done, or a week after they were made once out of tries.
// - running_turns: a row per reply running now, removed when it ends; any left a day stale are removed.
// - seen_events: removed after 30 days (a provider retries a webhook for hours, never weeks).
// - events: the record of a check-in considered and not sent (initiative_check) is removed after 90 days. The
//   rest is what the person said and what was done for them, and is theirs.
// - spend: rolled up into spend_days, one row per person per day, after 30 whole days.
// - messages and memory_notes: the person's, never removed by age.
// - orders: the person's record of what they bought and booked, one row per order, never removed by age. Erased
//   with the account, and the rows read from their mail with "Delete imported data".
// - learning_cases and task_outcomes: removed after 90 days. Retired and rejected lessons: 90 days after.
// - page_data: at most one row of 64 KB per page, removed with its page (the foreign key cascades), and so with
//   the account. Pages do not expire, so neither does what was entered on them.
// - days: the person's timeline, one row per local day, theirs and never removed by age. Erased with the account.
// - browser_sessions: removed a year after they started.
// - exports: the zip is removed 7 days after it was ready (expires_at), the row a year after it was made.
// - confirm_codes: one per person and purpose, removed when used or a day after it was sent.
// - google_mail: removed 90 days after the mail's date. google_events: removed once ended more than 14 days ago.
//   Both go with their account's connector (disconnecting it, "Delete imported data", erasing the account).
// - google_watches: at most two per connected account, removed with it. Needs no retention of its own. Its daily_at
//   and renew_tried_at are the passes' own markers (connect/push.ts).
// - users.last_used_at: when the person last used Impulse in any way, one value per person, erased with them.
// - batch_calls: removed 7 days after they are done.
// - sessions, secure_links and passkey_challenges: removed a day after they expire. A lapsed sign-in's record for
//   the export is its sign_in event, which stays; its notifications (push_subscriptions) go with it.
// - limits: a counter is removed a day after its window closed.
// - connect_links: one live link per person, kept however old; a revoked one (made again) is removed a day later.
// - open_loops: one still open is kept until it closes; a closed one is removed a year after it closed (only the
//   export reads it then, as the person's decisions).
//
// Partition plan, for when an index on messages, events or spend no longer fits in memory (tens of millions of
// rows each): partition each by range on created_at, one partition a month, with the same indexes declared on
// the parent. Most hot reads bound created_at or read a person's latest rows through (user_id, created_at), and
// those prune to the newest partitions; retention then drops a whole old partition of spend or of check-in events
// instead of deleting rows. Not every read of messages does, though, and these must change before messages can be
// partitioned: a message found by its id (the primary key, which on a partitioned table must also hold created_at;
// repo.ts messages.mergeMeta and keepAudio), and a message found by its provider's id
// (messages_provider_id_idx: byProviderId, byProviderIdFor, the delivery and failure updates, a group's duplicate
// check, ack and glance). Each would read every partition. Each needs the message's time carried beside its id, or
// a small lookup table from id to time. Move to it with a new partitioned table filled in batches behind the old
// one, then a rename in one short transaction.
import { randomUUID } from 'node:crypto'
import { customType, pgTable, varchar, timestamp, text, integer, smallint, bigint, foreignKey, index, jsonb, unique, uniqueIndex, date, boolean, doublePrecision, primaryKey } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" })

export const sessions = pgTable("sessions", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	expiresAt: timestamp("expires_at", { precision: 3, mode: 'date' }).notNull(),
	// How the person signed in and from where, for the sign-ins and devices of their data export. Kept as long as
	// the session is (signing out removes it). Null for sessions from before these were kept.
	/** "code" (a code sent to their phone), "passkey", or "app" (a page the Android app opened, see parentId). */
	method: text(),
	/** The address the sign-in came from (http.ts clientAddress). */
	network: text(),
	/** The browser's user agent, as sent. */
	agent: text(),
	/** Country and city from the edge's headers, only when the request came through the edge (fromEdge). */
	country: text(),
	city: text(),
	/**
	 * The app's own session, for a page the Android app opened signed in (web/applink.ts). Such a session lasts an
	 * hour, is never renewed, and ends when the app's does: signing out of the app deletes this row with it.
	 */
	parentId: text("parent_id"),
}, (table) => [
	// A person's sessions: their sign-ins and devices in the export, and every session ended when the account goes.
	index("sessions_user_id").on(table.userId).concurrently(),
	// The pages an app's session opened, found when that session is deleted (the cascade below asks on every
	// deleted session, so without this each sign-out would read the whole table).
	index("sessions_parent_id").on(table.parentId).where(sql`parent_id IS NOT NULL`).concurrently(),
	foreignKey({
			columns: [table.parentId],
			foreignColumns: [table.id],
			name: "sessions_parent_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
	// For the retention pass, which removes a sign-in a day after it lapsed.
	index("sessions_expires_at").on(table.expiresAt).concurrently(),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "sessions_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

export const jobs = pgTable("jobs", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	kind: text().notNull(),
	userId: text("user_id"),
	payload: jsonb().notNull(),
	runAt: timestamp("run_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	attempts: integer().default(0).notNull(),
	lockedAt: timestamp("locked_at", { precision: 3, mode: 'date' }),
	lockedBy: text("locked_by"),
	doneAt: timestamp("done_at", { precision: 3, mode: 'date' }),
	error: text(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	heartbeatAt: timestamp("heartbeat_at", { precision: 3, mode: 'date' }),
	/** 0 for anything a person is waiting on (a reply, a task, a reminder they set); 1 for Impulse's own follow-ups and check-ins, which may wait. */
	priority: integer().default(0).notNull(),
}, (table) => [
	index("jobs_done_at_run_at_idx").on(table.doneAt, table.runAt),
	// Jobs not yet done, in order, and by person: claiming the next job checks whether that person already has
	// one running. Without these, each claim scanned every waiting job once per waiting job (580 ms at 3,000).
	index("jobs_open_run_at").on(table.priority, table.runAt).where(sql`done_at IS NULL`),
	index("jobs_open_user").on(table.userId, table.kind).where(sql`done_at IS NULL`),
	// The claim's two walks (repo.ts CLAIM). Jobs nobody holds, in order: a running job is not in it, so a claim
	// never steps over the jobs being run now (at 100,000 running it took 580 ms through jobs_open_run_at). And held
	// jobs by heartbeat, so the claim finds one whose worker died by reading only those that are stale.
	index("jobs_free").on(table.priority, table.runAt).where(sql`done_at IS NULL AND locked_at IS NULL`).concurrently(),
	index("jobs_held_heartbeat").on(table.heartbeatAt).where(sql`done_at IS NULL AND locked_at IS NOT NULL`).concurrently(),
]);

/**
 * The reply being answered now for each person (repo.ts jobs.claim): one row per person, so claiming a reply checks
 * and takes the person's one turn by their key, in the claim's own statement, however many jobs are running. A row
 * counts only while its heartbeat is fresh, beaten with the job's own; one whose worker died is taken over by the
 * person's next claim. Retention: the row goes when its job ends, is handed back or fails (the fenced transitions in
 * repo.ts), and the retention pass removes any left a day stale, so it holds at most the replies running now.
 */
export const runningTurns = pgTable("running_turns", {
	userId: text("user_id").primaryKey().notNull(),
	jobId: text("job_id").notNull(),
	holder: text().notNull(),
	heartbeatAt: timestamp("heartbeat_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	index("running_turns_job_id").on(table.jobId),
]);

export const signInCodes = pgTable("sign_in_codes", {
	phone: text().primaryKey().notNull(),
	codeHash: text("code_hash").notNull(),
	attempts: integer().default(0).notNull(),
	sentAt: timestamp("sent_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	expiresAt: timestamp("expires_at", { precision: 3, mode: 'date' }).notNull(),
	via: text().notNull(),
});

export const passkeys = pgTable("passkeys", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	publicKey: bytea("public_key").notNull(),
	counter: integer().default(0).notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	index("passkeys_user_id_idx").on(table.userId),
]);

/**
 * A thread in a person's own chat with Impulse, in the Impulse app (issue #374): a message, and everything sent in
 * reply to it there. Impulse names one once it has a few messages, and named ones are listed as conversations.
 * How many messages it has and when it was last used are read from messages (messages_topic_id_created_at), not
 * kept here, so no row is written for every message. Kept as the person's messages are, until their account is
 * deleted (web/account.ts), and it follows messages in any partitioning.
 */
export const topics = pgTable("topics", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	/** The message the thread was started on (messages.id). */
	rootId: text("root_id").notNull(),
	/** A short name Impulse gives it, once it has a few messages. */
	name: text(),
	/** When Impulse was asked to name it: it is asked once. */
	nameAskedAt: timestamp("name_asked_at", { precision: 3, mode: 'date' }),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	// A person's threads (the conversations list, the erase). One per message replied to.
	index("topics_user_id_created_at").on(table.userId, table.createdAt),
	uniqueIndex("topics_root_id").on(table.rootId),
]);

export const messages = pgTable("messages", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id"),
	groupId: text("group_id"),
	channel: text().notNull(),
	direction: text().notNull(),
	providerId: text("provider_id"),
	replyTo: text("reply_to"),
	kind: text().notNull(),
	body: text(),
	meta: jsonb(),
	taskId: text("task_id"),
	// The thread a message belongs to in the person's own chat with Impulse, in the Impulse app (topics.id). The first
	// message of a thread carries it too, from the moment someone replies in a thread on it.
	topicId: text("topic_id"),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	index("messages_group_id_created_at_idx").on(table.groupId, table.createdAt),
	index("messages_provider_id_idx").on(table.providerId),
	index("messages_user_id_created_at_idx").on(table.userId, table.createdAt),
	// A person's latest message on one app and in one direction: when their last WhatsApp message came (every send
	// there, and every app open on a shared Messages line), its provider id (WhatsApp's typing), and whether anything
	// was ever sent to them on iMessage (every send there). Without it, someone who never wrote on that app had
	// every message read. One index serves all three, at one entry per message.
	index("messages_user_channel_direction").on(table.userId, table.channel, table.direction, table.createdAt).concurrently(),
	// Reactions on a page of the Chat screen: without it, opening Chat read every message the person ever had.
	index("messages_user_reactions").on(table.userId, table.createdAt).where(sql`kind = 'reaction'`),
	// The last place a person shared (every turn): without it, someone who never shared one had every message read.
	index("messages_user_location").on(table.userId, table.createdAt).where(sql`kind = 'location' AND direction = 'in'`),
	// The last notice of a kind sent to a person (messages.lastNoticeAt: a task's progress line, the line saying a
	// reply failed): without it, someone never sent one had every message read. Holds only notices.
	index("messages_user_notice").on(table.userId, table.createdAt).where(sql`meta->>'notice' IS NOT NULL`).concurrently(),
	// A thread's messages in order (its view, its count, when it was last used). Only messages in a thread are in it.
	index("messages_topic_id_created_at").on(table.topicId, table.createdAt).where(sql`topic_id IS NOT NULL`).concurrently(),
]);

export const seenEvents = pgTable("seen_events", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	seenAt: timestamp("seen_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	// For the retention pass, which removes them by age.
	index("seen_events_seen_at").on(table.seenAt),
]);

export const tasks = pgTable("tasks", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	title: text().notNull(),
	status: text().default('running').notNull(),
	startedBy: text("started_by"),
	channel: text(),
	notes: text(),
	result: text(),
	waitingFor: text("waiting_for"),
	nudgedAt: timestamp("nudged_at", { precision: 3, mode: 'date' }),
	// When the task itself last wrote a progress note (what the person added does not count).
	progressAt: timestamp("progress_at", { precision: 3, mode: 'date' }),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	updatedAt: timestamp("updated_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull().$onUpdate(() => new Date()),
	instructions: text(),
	/** Runs every step on the most careful model (config.models.main). On unless the task was started as fast (find, read, fill a cart). */
	careful: boolean().default(true).notNull(),
	// A task Impulse suggested (status 'suggested') or one it shows on its page (shared/task.ts): why it matters, when
	// Impulse noticed it, the steps it suggests ([{ text, done }]), what it will do once started, and the doc it made.
	why: text(),
	noticedAt: timestamp("noticed_at", { precision: 3, mode: 'date' }),
	steps: jsonb(),
	offer: text(),
	docPageId: text("doc_page_id"),
	// What it rests on was read from a connected account: "Delete imported data" removes a suggestion of this kind.
	fromAccount: boolean("from_account").default(false).notNull(),
}, (table) => [
	index("tasks_user_id_status_idx").on(table.userId, table.status),
	index("tasks_waiting_since").on(table.updatedAt).where(sql`status = 'waiting_on_user'`),
	// The sweep for running tasks nothing runs (worker.ts sweepStranded): few run at once, so it stays small.
	index("tasks_running").on(table.updatedAt).where(sql`status = 'running'`).concurrently(),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "tasks_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

export const users = pgTable("users", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	phone: text().notNull(),
	name: text(),
	email: text(),
	birthDate: date("birth_date"),
	gender: text(),
	country: text(),
	timeZone: text("time_zone").default('UTC').notNull(),
	language: text(),
	status: text().default('waitlist').notNull(),
	homeChannel: text("home_channel"),
	/** The app they asked Impulse to always message them on first ("always use WhatsApp"); null = the one they use most. */
	channelChoice: text("channel_choice"),
	agentEmail: text("agent_email"),
	trainingOptIn: boolean("training_opt_in").default(true).notNull(),
	connectionsOn: boolean("connections_on").default(true).notNull(),
	invitesLeft: integer("invites_left").default(10).notNull(),
	/** Spend without asking (R6.13): the per-purchase limit, in the person's currency, for prepaid balances they top up (0 = always ask). */
	autopayLimit: integer("autopay_limit").default(0).notNull(),
	/** The currency of that limit (ISO code), taken from their country when they set it. Null for a limit set before currencies were kept: src/money.ts limitCurrency reads it as rupees in India and dollars elsewhere. */
	autopayCurrency: text("autopay_currency"),
	invitedBy: text("invited_by"),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	/** The first time Impulse was installed on one of their phones (opened as the app for the first time). For the admin dashboard only: it changes nothing the person sees. */
	appInstalledAt: timestamp("app_installed_at", { precision: 3, mode: 'date' }),
	/** When they first opened the Android app signed in (issue #348). Set once: it is what makes the welcome there happen once, and what says cards can be drawn for them. */
	nativeAppAt: timestamp("native_app_at", { precision: 3, mode: 'date' }),
	/** When the Chat screen last asked for news (it does every few seconds while it is on screen); null once it was put away. Seen in the last 10 s means a message can simply appear there, with no notification. */
	appSeenAt: timestamp("app_seen_at", { precision: 3, mode: 'date' }),
	lastUserMsgAt: timestamp("last_user_msg_at", { precision: 3, mode: 'date' }),
	/** When the person last used Impulse in any way (a message, a call, a group message). Null until they do. */
	lastUsedAt: timestamp("last_used_at", { precision: 3, mode: 'date' }),
	lastAgentMsgAt: timestamp("last_agent_msg_at", { precision: 3, mode: 'date' }),
	/** When it was last considered whether to message them unprompted (the check-in loop takes the longest-waiting first). */
	initiativeAt: timestamp("initiative_at", { precision: 3, mode: 'date' }),
	/** When the evening pass (the night-before note, the Thursday weekend check-in) last looked at them. */
	eveningAt: timestamp("evening_at", { precision: 3, mode: 'date' }),
	/**
	 * The earliest the check-in pass could find them due (quiet, not considered lately, in their daytime): it
	 * looks only at people whose moment has come, never at everyone. A hint, not the rule: the pass checks the
	 * rule itself when it takes them, and anything that makes them due later (writing to Impulse) only makes it
	 * early. Never null, so the pass reads it as a plain range of the index. 'epoch' (1970) is "look now".
	 */
	nextInitiativeAt: timestamp("next_initiative_at", { precision: 3, mode: 'date' }).default(sql`'epoch'`).notNull(),
	/** When the evening pass next looks at them: their next 20:00, once it has looked once. */
	nextEveningAt: timestamp("next_evening_at", { precision: 3, mode: 'date' }).default(sql`'epoch'`).notNull(),
	/** When the habits pass next looks at them (learning habits daily, planning offers every 6 hours). */
	nextHabitsAt: timestamp("next_habits_at", { precision: 3, mode: 'date' }).default(sql`'epoch'`).notNull(),
	/** How much they want to hear unasked, when they have said: { pace: 'more' | 'less' | 'urgent', off: [...] } (see agent/pace.ts). */
	proactive: jsonb(),
	/** When the morning brief is next prepared for them (brief/brief.ts): their next local 03:00, once it has been once. */
	nextBriefAt: timestamp("next_brief_at", { precision: 3, mode: 'date' }).default(sql`'epoch'`).notNull(),
	/** When the nightly day pass (memory/day.ts) next looks at them: their next local night, once it has looked once. */
	nextDayAt: timestamp("next_day_at", { precision: 3, mode: 'date' }).default(sql`'epoch'`).notNull(),
	/**
	 * On how many distinct local days of the last 30 they wrote to Impulse, as of `activeAt` (refreshed by the
	 * nightly day job). Read with last_user_msg_at, so a stale count never keeps a quiet person counted as active.
	 */
	activeDays: smallint("active_days").default(0).notNull(),
	activeAt: timestamp("active_at", { precision: 3, mode: 'date' }),
	/** Set when what Impulse has learned means their profile ("about you") should be written again; cleared when it is. */
	profileDueAt: timestamp("profile_due_at", { precision: 3, mode: 'date' }),
	/** "City, region, country" from the edge's headers when they signed up, for their data export. */
	signupPlace: text("signup_place"),
}, (table) => [
	// The check-in and evening passes take people in the order they fall due.
	index("users_next_initiative").on(table.nextInitiativeAt).where(sql`status = 'active'`),
	index("users_next_evening").on(table.nextEveningAt).where(sql`status = 'active'`),
	index("users_next_habits").on(table.nextHabitsAt).where(sql`status = 'active'`),
	// The nightly day pass takes people in the order they fall due, as the evening pass does.
	index("users_next_day").on(table.nextDayAt).where(sql`status = 'active'`).concurrently(),
	// The morning brief's overnight pass takes people in the order their 03:00 comes (brief/brief.ts).
	index("users_next_brief").on(table.nextBriefAt).where(sql`status = 'active'`).concurrently(),
	// The people whose profile is due to be written again, oldest first. Holds only those, so a pass finding none
	// reads nothing.
	index("users_profile_due").on(table.profileDueAt).where(sql`profile_due_at IS NOT NULL AND status = 'active'`).concurrently(),
	uniqueIndex("users_agent_email_key").on(table.agentEmail),
	uniqueIndex("users_phone_key").on(table.phone),
]);

export const questions = pgTable("questions", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	taskId: text("task_id"),
	messageId: text("message_id").notNull(),
	threadKey: text("thread_key").notNull(),
	text: text().notNull(),
	kind: text().default('confirm').notNull(),
	meta: jsonb(),
	answer: boolean(),
	answeredAt: timestamp("answered_at", { precision: 3, mode: 'date' }),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	index("questions_thread_key_message_id_idx").on(table.threadKey, table.messageId),
	// A person's open questions, read every turn, and the one a reply answers, on every message that quotes one.
	index("questions_user_id_created_at").on(table.userId, table.createdAt),
	index("questions_user_id_message_id").on(table.userId, table.messageId),
]);

export const connectors = pgTable("connectors", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	provider: text().notNull(),
	account: text().default("").notNull(),
	scopes: text().array().default(sql`ARRAY[]::text[]`),
	sealed: bytea("sealed").notNull(),
	indexedAt: timestamp("indexed_at", { precision: 3, mode: 'date' }),
	// When the provider stopped letting Impulse in (a refresh refused with invalid_grant). Set once, cleared when the
	// person connects the account again. Nothing reads or waits on a broken account until then.
	brokenAt: timestamp("broken_at", { precision: 3, mode: 'date' }),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	/** Retired (#304): the read of a Google account's past year is gone, and nothing reads or writes this any more. It stays so copies on older code keep working through the deploy; a later cleanup drops it. */
	readGen: integer("read_gen").default(0).notNull(),
	/** Retired (#304): the read of a Google account's past year is gone, and nothing reads or writes this any more. It stays so copies on older code keep working through the deploy; a later cleanup drops it. */
	readRetryAt: timestamp("read_retry_at", { precision: 3, mode: 'date' }),
}, (table) => [
	// One row per account: a person may connect several Google accounts (personal and work). "" when the provider names none.
	uniqueIndex("connectors_user_provider_account_key").on(table.userId, table.provider, table.account),
	// The observations pass takes Google accounts in the order they were last read, never-read first: one range
	// of this index, so a pass that finds nothing due reads nothing.
	index("connectors_google_read").on(sql`coalesce(${table.indexedAt}, '-infinity'::timestamp)`).where(sql`provider = 'google'`),
	// Retired (#304) with read_gen: nothing reads it any more. It stays so copies on older code keep working through
	// the deploy; a later cleanup drops it.
	index("connectors_google_first_read").on(table.readGen).where(sql`provider = 'google' AND broken_at IS NULL`).concurrently(),
	// A Gmail push names only the mailbox's address: the accounts it is (more than one person may connect a mailbox).
	index("connectors_google_account").on(table.account).where(sql`provider = 'google'`).concurrently(),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "connectors_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

export const secureLinks = pgTable("secure_links", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	purpose: text().notNull(),
	meta: jsonb(),
	channel: text(),
	taskId: text("task_id"),
	usedAt: timestamp("used_at", { precision: 3, mode: 'date' }),
	expiresAt: timestamp("expires_at", { precision: 3, mode: 'date' }).notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	// A person's links (a trusted contact's connect link, the erase).
	index("secure_links_user_id").on(table.userId).concurrently(),
	// For the retention pass, which removes them a day after they expire.
	index("secure_links_expires_at").on(table.expiresAt).concurrently(),
]);

/**
 * A read-only link to one of a person's own pages or tasks, for a message on WhatsApp, SMS, iMessage, Telegram or
 * mail, where a tap would otherwise meet a sign-in (pages/views.ts). Only a hash of the token is kept. It opens that
 * one thing, many times, for VIEW_DAYS, and never signs a browser in. "Only me" on the page's Share screen removes
 * its links. Retention: removed a day after it expires (db/retention.ts).
 */
export const pageViews = pgTable("page_views", {
	tokenHash: text("token_hash").primaryKey().notNull(),
	userId: text("user_id").notNull(),
	pageId: text("page_id"),
	taskId: text("task_id"),
	expiresAt: timestamp("expires_at", { precision: 3, mode: 'date' }).notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.pageId],
			foreignColumns: [pages.id],
			name: "page_views_page_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
	// "Only me" removes a page's links; the account erase removes a person's.
	index("page_views_page_id").on(table.pageId).where(sql`page_id IS NOT NULL`),
	index("page_views_task_id").on(table.taskId).where(sql`task_id IS NOT NULL`),
	index("page_views_user_id").on(table.userId),
	index("page_views_expires_at").on(table.expiresAt),
]);

/**
 * A task's decisions and updates, as its page shows them (shared/task.ts): each with where it came from and when
 * ("Namecheap asked to verify domain contacts by Dec 10 · Gmail, Dec 9"). Written when Impulse suggests a task and as
 * its work goes on (task.ts postProgress). Removed with its task (the account erase), and those read from an account
 * by "Delete imported data". Retention: none beyond its task's.
 */
export const taskUpdates = pgTable("task_updates", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	taskId: text("task_id").notNull(),
	userId: text("user_id").notNull(),
	text: text().notNull(),
	sourceLabel: text("source_label"),
	sourceKind: text("source_kind"),
	at: timestamp({ precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.taskId],
			foreignColumns: [tasks.id],
			name: "task_updates_task_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
	// A task's page reads its updates in order; a person's are removed by "Delete imported data".
	index("task_updates_task_at").on(table.taskId, table.at),
	index("task_updates_user_id").on(table.userId),
]);

/**
 * A person's morning brief for one local day (brief/brief.ts): prepared overnight at the batch price from what is
 * already known (the calendar's copy, deadlines, what was noticed in mail, open and suggested tasks, docs), made into
 * docs and suggested tasks, then sent once in their morning. `state` runs asked, making, ready, then sent or skipped.
 * One row a person a day, so a job run twice makes one brief. Retention: removed after RETENTION.briefs days.
 */
export const briefs = pgTable("briefs", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	// Their local date, YYYY-MM-DD.
	day: text().notNull(),
	state: text().default('asked').notNull(),
	// What it was prepared from, hashed: when nothing changed since yesterday it is not asked again.
	inputsHash: text("inputs_hash").notNull(),
	// The items made: [{ kind: 'doc' | 'task', id, title, why, suggestion, onceStarted, scheduleId? }].
	items: jsonb(),
	// Their 08:00 that day, the first moment after the quiet hours: the morning pass takes it from then.
	sendAt: timestamp("send_at", { precision: 3, mode: 'date' }).notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	sentAt: timestamp("sent_at", { precision: 3, mode: 'date' }),
}, (table) => [
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "briefs_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
	uniqueIndex("briefs_user_day").on(table.userId, table.day),
	// The morning pass takes the briefs whose morning has come, in that order: never one still waiting for its 08:00.
	index("briefs_ready").on(table.sendAt).where(sql`state = 'ready'`),
	// The retention sweep.
	index("briefs_created_at").on(table.createdAt),
	// The watch for briefs whose answer never came: only those still asked or being made, so it reads nothing when
	// none is stuck.
	index("briefs_unfinished").on(table.createdAt).where(sql`state IN ('asked', 'making')`).concurrently(),
]);

export const vaultItems = pgTable("vault_items", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	section: text().notNull(),
	label: text().notNull(),
	hint: text(),
	sites: text().array().default(sql`ARRAY[]::text[]`),
	/** Which fields hold a value (names only, never values), so tasks know what they can fill. */
	filled: text().array().default(sql`ARRAY[]::text[]`),
	sealed: bytea("sealed").notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	index("vault_items_user_id_section_idx").on(table.userId, table.section),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "vault_items_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

export const invites = pgTable("invites", {
	code: text().primaryKey().notNull(),
	kind: text().default('user').notNull(),
	ownerId: text("owner_id"),
	capacity: integer().default(1).notNull(),
	used: integer().default(0).notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	// A person's invite links: their own link in Settings, the links and join counts in their export, the erase.
	index("invites_owner_id").on(table.ownerId).concurrently(),
]);

export const connections = pgTable("connections", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	fromUserId: text("from_user_id").notNull(),
	toUserId: text("to_user_id"),
	toPhone: text("to_phone"),
	status: text().default('pending').notNull(),
	grantText: text("grant_text"),
	grant: jsonb(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	updatedAt: timestamp("updated_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull().$onUpdate(() => new Date()),
}, (table) => [
	index("connections_from_user_id_idx").on(table.fromUserId),
	index("connections_to_user_id_idx").on(table.toUserId),
]);

export const connectLinks = pgTable("connect_links", {
	token: text().primaryKey().notNull(),
	userId: text("user_id").notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	revokedAt: timestamp("revoked_at", { precision: 3, mode: 'date' }),
}, (table) => [
	// A person's connect link (made or revoked from Settings, the erase).
	index("connect_links_user_id").on(table.userId).concurrently(),
	// For the retention pass, which removes a revoked link a day later. Holds only revoked links.
	index("connect_links_revoked").on(table.revokedAt).where(sql`revoked_at IS NOT NULL`).concurrently(),
]);

export const agentMessages = pgTable("agent_messages", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	fromUserId: text("from_user_id").notNull(),
	toUserId: text("to_user_id").notNull(),
	body: text().notNull(),
	fileKey: text("file_key"),
	inReplyTo: text("in_reply_to"),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	index("agent_messages_to_user_id_created_at_idx").on(table.toUserId, table.createdAt),
	// What a person's assistant sent others, in order: the export's peers file, and the erase of both directions.
	index("agent_messages_from_user_id_created_at").on(table.fromUserId, table.createdAt).concurrently(),
]);

export const groups = pgTable("groups", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	channel: text().notNull(),
	externalId: text("external_id").notNull(),
	name: text(),
	/** What the group agent keeps about this chat (plans, decisions, who's in). */
	notes: text(),
	/** The chat's picture, one emoji the group's Impulse picked for the plan (as Instinct gives its group a photo). */
	picture: text(),
	/** When someone last joined: personal agents' replies asked for before then wait for their owner's yes again (R11.6). */
	lastJoinAt: timestamp("last_join_at", { precision: 3, mode: 'date' }),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	uniqueIndex("groups_channel_external_id_key").on(table.channel, table.externalId),
]);

export const pages = pgTable("pages", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	title: text().notNull(),
	isPublic: boolean("is_public").default(false).notNull(),
	r2Key: text("r2_key").notNull(),
	// One sentence about the page, shown on the card a chat app draws for its link.
	summary: text(),
	// The picture at the top of the page (a small JPEG in storage), also shown on that card.
	imageKey: text("image_key"),
	// Who it was made for, as the page shows it: a first name, or a group's name.
	madeFor: text("made_for"),
	// "page" is HTML the agent wrote; "guide" is a hotel guide, kept as data and drawn by its own renderer; "doc" is a
	// document of sourced lines (shared/doc.ts), also kept as data, so every line says how it is known.
	kind: text().default('page').notNull(),
	// Made in a wake where Impulse spoke first (a check-in, the morning brief): always private, its link carries no
	// title, and if it is never opened it is removed after RETENTION.unopenedDocs days (db/retention.ts).
	madeUnasked: boolean("made_unasked").default(false).notNull(),
	// When its owner first opened it (signed in, or through a view link). A doc made unasked that was opened is kept.
	openedAt: timestamp("opened_at", { precision: 3, mode: 'date' }),
	// Read from a connected account (mail, calendar, Drive): "Delete imported data" removes it.
	fromAccount: boolean("from_account").default(false).notNull(),
	// The calendar event a doc was made for (its Google event id), so "this event already has a doc" and "this event
	// moved" are one indexed read, never a guess from titles.
	sourceRef: text("source_ref"),
	// A guide is public by link until its check-in day; from then on only its owner may open it.
	publicUntil: timestamp("public_until", { precision: 3, mode: 'date' }),
	// Its owner locked what is entered on it: anyone with the link can still read it, only the owner can change it.
	dataLocked: boolean("data_locked").default(false).notNull(),
	version: integer().default(1).notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	updatedAt: timestamp("updated_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull().$onUpdate(() => new Date()),
}, (table) => [
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "pages_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
	index("pages_user_id").on(table.userId),
	index("pages_user_id_source_ref").on(table.userId, table.sourceRef).where(sql`source_ref IS NOT NULL`).concurrently(),
	// Counting the docs made unasked today for one person, and finding those never opened for the retention sweep.
	index("pages_unasked_created").on(table.userId, table.createdAt).where(sql`made_unasked`).concurrently(),
	// The retention sweep's docs made unasked and never opened, oldest first (db/retention.ts unopenedDocs).
	index("pages_unasked_unopened").on(table.updatedAt).where(sql`made_unasked AND opened_at IS NULL`).concurrently(),
]);

/**
 * What people entered on a page (src/pages/store.ts): one JSON object of keys, merged key by key, so two people
 * ticking at once never undo each other. `version` counts every change, so a page asking whether anything is new
 * costs one read of this row by its key.
 */
export const pageData = pgTable("page_data", {
	pageId: text("page_id").primaryKey().notNull(),
	data: jsonb().notNull(),
	version: integer().default(1).notNull(),
	updatedAt: timestamp("updated_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.pageId],
			foreignColumns: [pages.id],
			name: "page_data_page_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

export const memoryNotes = pgTable("memory_notes", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	kind: text().notNull(),
	subject: text(),
	text: text().notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	updatedAt: timestamp("updated_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull().$onUpdate(() => new Date()),
	/**
	 * Where a note came from when Impulse read it from a connected account: "google:<step>:<account>" (the read of a Google account's past year, retired in #304; older notes still carry it).
	 * Null for what the person said or Impulse learned in chat. "Delete imported data" removes every note that has
	 * one, and the export names it.
	 */
	source: text(),
	/**
	 * How Impulse came to know it: "said" (the person said it), "inferred" (Impulse worked it out) or "unconfirmed"
	 * (read from an account, but not clearly about the person, so to be checked before it is relied on). Null for
	 * notes from before it was kept. Read from an account is told by `source`, not here.
	 */
	basis: text(),
}, (table) => [
	// Also serves a person's notes by source (a step replacing its own, "Delete imported data"): user_id leads it.
	index("memory_notes_user_id_kind_idx").on(table.userId, table.kind),
	// Where the person lives (memory.home, every turn).
	index("memory_notes_user_id_subject").on(table.userId, sql`lower(${table.subject})`),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "memory_notes_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

export const schedules = pgTable("schedules", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	kind: text().notNull(),
	title: text().notNull(),
	cron: text(),
	nextRunAt: timestamp("next_run_at", { precision: 3, mode: 'date' }),
	payload: jsonb(),
	active: boolean().default(true).notNull(),
	lastRunAt: timestamp("last_run_at", { precision: 3, mode: 'date' }),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	/**
	 * When the schedules pass last queued it to fire. A schedule is queued once for each time it falls due: until
	 * its job moves next_run_at on, queued_at is at or after next_run_at and the pass leaves it alone.
	 */
	queuedAt: timestamp("queued_at", { precision: 3, mode: 'date' }),
	/** For a mail wait (kind "mail"): when its thread or sender is next looked at (connect/mailwait.ts). */
	nextCheckAt: timestamp("next_check_at", { precision: 3, mode: 'date' }).default(sql`'epoch'`).notNull(),
}, (table) => [
	// Serves the schedules pass: what is due, soonest first.
	index("schedules_active_next_run_at_idx").on(table.active, table.nextRunAt),
	// A person's own schedules, listed every turn.
	index("schedules_user_id").on(table.userId),
	// Serves the mail-waits pass: open waits in the order they are due a look.
	index("schedules_mail_next_check").on(table.nextCheckAt).where(sql`kind = 'mail' AND active`),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "schedules_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

export const sandboxes = pgTable("sandboxes", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	token: text(),
	userId: text("user_id"),
	kind: text(),
	primary: boolean().default(false).notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	index("sandboxes_user_id_kind_primary_idx").on(table.userId, table.kind, table.primary),
]);

// Calls are kept as the conversation is: until the person deletes their account, which removes every call they
// made or that was made to their Impulse (web/account.ts).
export const calls = pgTable("calls", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id"),
	// Whose Impulse answered, when the caller rang a trusted person's Impulse and not their own (voice/contact.ts).
	// The call stays the caller's (user_id): their minutes, their one call at a time. Nothing reads a call by this
	// column unless it was written to, so what a caller said is never taken for the owner's own words.
	calleeId: text("callee_id"),
	taskId: text("task_id"),
	medium: text().notNull(),
	direction: text().notNull(),
	peer: text().notNull(),
	purpose: text(),
	status: text().default('started').notNull(),
	summary: text(),
	startedAt: timestamp("started_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	endedAt: timestamp("ended_at", { precision: 3, mode: 'date' }),
}, (table) => [
	// A person's calls today and lately (minutes used, recent calls in the context), every turn.
	index("calls_user_id_started_at").on(table.userId, table.startedAt),
	// Live calls by their last heartbeat, for the sweep that closes calls whose copy died (voice/calls.ts
	// closeStaleCalls). Only calls going on now are in it, so it stays small however many calls there have been.
	index("calls_live").on(sql`coalesce(${table.endedAt}, ${table.startedAt})`).where(sql`status IN ('connected', 'connecting')`).concurrently(),
	// The calls other people made to someone's Impulse, by time: their chat, their export and their erase. Only
	// those calls are in it.
	index("calls_callee_id_started_at").on(table.calleeId, table.startedAt).where(sql`callee_id IS NOT NULL`).concurrently(),
]);

export const identities = pgTable("identities", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	channel: text().notNull(),
	externalId: text("external_id").notNull(),
	bsuid: text(),
	agentAddr: text("agent_addr"),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	uniqueIndex("identities_channel_bsuid_key").on(table.channel, table.bsuid),
	uniqueIndex("identities_channel_external_id_key").on(table.channel, table.externalId),
	index("identities_user_id_idx").on(table.userId),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "identities_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

export const events = pgTable("events", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	kind: text().notNull(),
	payload: jsonb().notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	consumedAt: timestamp("consumed_at", { precision: 3, mode: 'date' }),
}, (table) => [
	index("events_user_id_consumed_at_idx").on(table.userId, table.consumedAt),
	// A person's events of a kind, latest first: links from the last two days (every turn), the last forgotten
	// note, the last check-in considered.
	index("events_user_id_kind_created_at").on(table.userId, table.kind, table.createdAt),
	// For the retention pass, which removes these by age.
	index("events_initiative_check_created_at").on(table.createdAt).where(sql`kind = 'initiative_check'`),
]);

export const spend = pgTable("spend", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id"),
	model: text().notNull(),
	purpose: text().notNull(),
	inputTokens: integer("input_tokens").notNull(),
	outputTokens: integer("output_tokens").notNull(),
	cacheRead: integer("cache_read").default(0).notNull(),
	cacheWrite: integer("cache_write").default(0).notNull(),
	usd: doublePrecision().notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	index("spend_created_at_idx").on(table.createdAt),
	// A person's spend today (their allowance, every turn; pictures made today).
	index("spend_user_id_created_at").on(table.userId, table.createdAt),
]);

/**
 * Spend older than 30 whole days, rolled up (src/db/retention.ts): one row per person per UTC day, and one for
 * spend tied to no one. Every reader of spend over a span that can reach that far back adds these rows.
 */
export const spendDays = pgTable("spend_days", {
	userId: text("user_id"),
	day: date({ mode: 'string' }).notNull(),
	usd: doublePrecision().notNull(),
	calls: integer().notNull(),
}, (table) => [
	unique("spend_days_user_id_day").on(table.userId, table.day).nullsNotDistinct(),
	index("spend_days_day").on(table.day),
]);

export const usage = pgTable("usage", {
	userId: text("user_id").notNull(),
	day: text().notNull(),
	units: integer().default(0).notNull(),
}, (table) => [
	primaryKey({ columns: [table.userId, table.day], name: "usage_pkey"}),
]);

export const groupMembers = pgTable("group_members", {
	groupId: text("group_id").notNull(),
	externalId: text("external_id").notNull(),
	userId: text("user_id"),
	trusted: boolean().default(false).notNull(),
	/** They said no to this group reaching their Impulse (asked once, or turned off in Connections): it is not asked again. */
	declined: boolean().default(false).notNull(),
	joinedAt: timestamp("joined_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	primaryKey({ columns: [table.groupId, table.externalId], name: "group_members_pkey"}),
	// The groups a person is in: the unread count on every app notification, a live stream connecting, the chat list.
	index("group_members_user_id").on(table.userId).concurrently(),
]);

/** Early access to new features (R1.9): a person joins by asking the agent; a feature is opened per person. */
export const featureAccess = pgTable("feature_access", {
	userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
	feature: text().notNull(),
	/** waitlisted | enabled */
	status: text().default('waitlisted').notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	primaryKey({ columns: [table.userId, table.feature] }),
]);

/** Counters for abuse limits: how many times a thing happened in the current window (see src/safety/limits.ts). */
export const limits = pgTable("limits", {
	key: text().primaryKey().notNull(),
	count: integer().default(0).notNull(),
	resetAt: timestamp("reset_at", { precision: 3, mode: 'date' }).notNull(),
}, (table) => [
	// For the retention pass, which removes a counter a day after its window closed.
	index("limits_reset_at").on(table.resetAt).concurrently(),
]);

// ---- Running as more than one copy -----------------------------------------
// What a single process could keep in its own memory has to be shared once there are several copies of the app.

/** Each running copy of the app: when it last said it was alive, and how busy it is. Read by the autoscaler. */
export const replicas = pgTable("replicas", {
	id: text().primaryKey().notNull(),
	startedAt: timestamp("started_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	heartbeatAt: timestamp("heartbeat_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	/** Jobs it is running now, and how many it can run at once. */
	running: integer().default(0).notNull(),
	capacity: integer().default(0).notNull(),
	/** Phone calls it is carrying now. */
	calls: integer().default(0).notNull(),
	/** True once it has been asked to stop and is finishing its work. */
	draining: boolean().default(false).notNull(),
});

/** Who is using a person's own browser right now. One task at a time: a second holder would be frozen when the first lets go. */
export const browserLeases = pgTable("browser_leases", {
	userId: text("user_id").primaryKey().notNull(),
	holder: text().notNull(),
	heartbeatAt: timestamp("heartbeat_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
});

/** A passkey challenge waiting for its answer. Removed when used, so it works once. */
export const passkeyChallenges = pgTable("passkey_challenges", {
	key: text().primaryKey().notNull(),
	challenge: text().notNull(),
	userId: text("user_id"),
	expiresAt: timestamp("expires_at", { precision: 3, mode: 'date' }).notNull(),
}, (table) => [
	// Clearing those long past, as each new one is made (web/passkeys.ts) and by the retention pass.
	index("passkey_challenges_expires_at").on(table.expiresAt).concurrently(),
]);

/**
 * Which copy holds a card's security code in its memory, and until when. Never the code itself: it is not
 * stored anywhere. The task that pays is given to that copy.
 */
export const cvvHolders = pgTable("cvv_holders", {
	userId: text("user_id").notNull(),
	cardId: text("card_id").notNull(),
	replica: text().notNull(),
	until: timestamp({ precision: 3, mode: 'date' }).notNull(),
}, (table) => [
	primaryKey({ columns: [table.userId, table.cardId] }),
]);

/**
 * How many copies of the app the autoscaler has asked for, and why. One line. It is in the database, not in
 * a copy's memory, because every change of the count replaces all the copies, the one deciding included.
 */
export const scaling = pgTable("scaling", {
	id: text().primaryKey().notNull(),
	/** The number of copies last asked for. */
	target: integer().notNull(),
	/** When it was last changed, and the reason given. */
	changedAt: timestamp("changed_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	reason: text(),
	/** Since when fewer copies would have been enough, if they would; cleared when load comes back. */
	lowSince: timestamp("low_since", { precision: 3, mode: 'date' }),
});

/**
 * Something Impulse is waiting on a person for, outside a running task: it asked for an address, a choice, a
 * code, and cannot go on until it has it. Kept so that it can come back to it as a good assistant would: one
 * reminder if they say nothing for a while, and a short note letting it go if they still say nothing two days on.
 * A message from the person closes every open one; if Impulse is still waiting after answering, it says so again.
 */
export const openLoops = pgTable("open_loops", {
	id: text().primaryKey().notNull(),
	userId: text("user_id").notNull(),
	/** What it is about, in a few words ("the Balaji wafers order on Blinkit"). */
	about: text().notNull(),
	/** What the person has to send for it to go on ("the delivery address and how to pay"). */
	need: text().notNull(),
	/** The person's message this started from, to thread the reminder under. */
	replyTo: text("reply_to"),
	channel: text(),
	openedAt: timestamp("opened_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	nudgedAt: timestamp("nudged_at", { precision: 3, mode: 'date' }),
	closedAt: timestamp("closed_at", { precision: 3, mode: 'date' }),
	/** How it ended: answered (they wrote), let_go (two days of silence), replaced (asked again about the same thing). */
	outcome: text(),
}, (table) => [
	index("open_loops_user_open").on(table.userId).where(sql`${table.closedAt} is null`),
	index("open_loops_open_since").on(table.openedAt).where(sql`${table.closedAt} is null`),
	// All of a person's loops, closed ones included: the export's decisions and the account's erase.
	index("open_loops_user_id").on(table.userId).concurrently(),
	// For the retention pass, which removes a loop a year after it closed. Holds only closed loops.
	index("open_loops_closed").on(table.closedAt).where(sql`${table.closedAt} is not null`).concurrently(),
]);

/** The last reading of each limit Impulse depends on (capacity.ts): one line per limit, shown on the dashboard. */
export const capacity = pgTable("capacity", {
	name: text().primaryKey().notNull(),
	/** ok, warn (70% or more), critical (90% or more), or unknown (could not be read). */
	level: text().notNull(),
	used: doublePrecision(),
	limit: doublePrecision(),
	unit: text(),
	note: text(),
	readAt: timestamp("read_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
});

/**
 * Where to send a person's notifications from the Impulse app (issue #172): one row per device that turned
 * them on. Tied to the session that made it, so signing out on that device ends its notifications (and with
 * them any preview on its lock screen); deleting the account removes them all.
 */
export const pushSubscriptions = pgTable("push_subscriptions", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
	sessionId: text("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	endpoint: text().notNull(),
	p256dh: text().notNull(),
	auth: text().notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	uniqueIndex("push_subscriptions_endpoint_key").on(table.endpoint),
	index("push_subscriptions_user_id_idx").on(table.userId),
]);

/**
 * The contacts on a person's phone, once they connect them in the Android app (issue #348, people/phonebook.ts): a
 * name and a number each, and nothing else. They are the person's own and never shown to anyone else.
 * Retention: a sync replaces the set, rows not refreshed for 90 days are removed (db/retention.ts), disconnecting
 * deletes them all, and they go with the account.
 */
export const phoneContacts = pgTable("phone_contacts", {
	userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
	/** A whole international number (E.164). */
	phone: text().notNull(),
	name: text().notNull(),
	/** When a sync last sent this contact. */
	syncedAt: timestamp("synced_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	// One row for one number of one person's: a sync writes over it. Also finds a person's rows by number.
	primaryKey({ columns: [table.userId, table.phone], name: "phone_contacts_pkey" }),
	// A person's contacts by name, a page at a time (the list to invite).
	index("phone_contacts_user_name").on(table.userId, table.name, table.phone),
	// For the retention pass, which removes what was not refreshed.
	index("phone_contacts_synced_at").on(table.syncedAt),
]);

/**
 * A phone with the Android app that turned notifications on (issue #348): its Firebase token, one row per phone.
 * Tied to the session that made it, as a browser's subscription is, so signing out of the app ends its
 * notifications, and deleting the account removes them all. A token Firebase says is gone has its row removed
 * (web/push.ts), so the table holds only phones that can be reached: that is its retention.
 */
export const pushDevices = pgTable("push_devices", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
	sessionId: text("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	token: text().notNull(),
	/** "android". Kept so another kind of phone can sit beside it. */
	platform: text().notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	// One row for one phone: registering again, or as someone else, takes the row over.
	uniqueIndex("push_devices_token_key").on(table.token),
	// A person's phones, read for every message that alerts them.
	index("push_devices_user_id_idx").on(table.userId),
	// The phones a session registered, found when it is deleted (the cascade asks on every sign-out).
	index("push_devices_session_id_idx").on(table.sessionId),
]);

/**
 * How one person keeps one chat in the Impulse app (issue #197): how far they have read it, and whether it is
 * pinned, muted, archived or marked unread. `thread` is `impulse` for their chat with Impulse, or a group's id.
 */
export const chatState = pgTable("chat_state", {
	userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
	thread: text().notNull(),
	readAt: timestamp("read_at", { precision: 3, mode: 'date' }),
	pinnedAt: timestamp("pinned_at", { precision: 3, mode: 'date' }),
	muted: boolean().default(false).notNull(),
	archived: boolean().default(false).notNull(),
	markedUnread: boolean("marked_unread").default(false).notNull(),
}, (table) => [
	primaryKey({ columns: [table.userId, table.thread], name: "chat_state_pkey" }),
]);

/**
 * What one person has done to one message in the app: starred it, or deleted it from their own view. Kept
 * apart from the message, which is one row for everyone in a group: one member's star is not another's.
 */
export const messageState = pgTable("message_state", {
	userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
	messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
	starredAt: timestamp("starred_at", { precision: 3, mode: 'date' }),
	hidden: boolean().default(false).notNull(),
}, (table) => [
	primaryKey({ columns: [table.userId, table.messageId], name: "message_state_pkey" }),
	index("message_state_starred_idx").on(table.userId, table.starredAt),
]);

/**
 * How many times each chat has changed, as a person or a group sees it (db/changes.ts counts each change here as it
 * tells the screens). A chat asked for with nothing new costs one read of this, not the chat itself (web/chat.ts).
 * `owner` is a person's id with `thread` naming their chat (`impulse`, or a group's id for their own view of it,
 * such as stars), or a group's id with `thread` empty for what every member sees. Retention: one row per person and
 * chat, deleted with the person's account (web/account.ts). The count wraps, which only means one full answer.
 */
export const chatVersions = pgTable("chat_versions", {
	owner: text().notNull(),
	thread: text().notNull(),
	v: integer().default(0).notNull(),
}, (table) => [
	primaryKey({ columns: [table.owner, table.thread], name: "chat_versions_pkey" }),
]);

/**
 * What the person bought or booked (src/orders/ledger.ts): one row per order, from a task that placed it with their
 * yes (source "task") or from a confirmation email (source "mail"). It is what "my usual" is read from, and what
 * return windows and promised refunds are followed up from. Every field the source did not show is left empty.
 */
export const orders = pgTable("orders", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	/** What was bought, as the seller names it ("Amul butter", "Lakend, family room for 4"). */
	item: text().notNull(),
	/** The size, pack or room ("1 kg", "UK 9", "Deluxe double"). */
	variant: text(),
	quantity: integer(),
	seller: text(),
	/** The total as it was shown ("₹560 incl. delivery"), and read as a number and an ISO currency. */
	total: text(),
	amount: doublePrecision(),
	currency: text(),
	orderedAt: timestamp("ordered_at", { precision: 3, mode: 'date' }).notNull(),
	/** The seller's order or booking number. */
	reference: text(),
	returnBy: date("return_by"),
	cancelBy: date("cancel_by"),
	/** placed, delivered, cancelled, returned, refund_promised or refunded. */
	status: text().default('placed').notNull(),
	/** For a refund the seller promised: how much, and the day it said it would arrive by. */
	refund: text(),
	refundBy: date("refund_by"),
	source: text().notNull(),
	taskId: text("task_id"),
	/** The person's yes this order was placed with (a purchase question), for a task's order. */
	approvalId: text("approval_id"),
	/** When Impulse offered a reminder before the return or cancel window closes. */
	offeredAt: timestamp("offered_at", { precision: 3, mode: 'date' }),
	/** When Impulse raised a promised refund that had not arrived by its day. */
	chasedAt: timestamp("chased_at", { precision: 3, mode: 'date' }),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	updatedAt: timestamp("updated_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull().$onUpdate(() => new Date()),
}, (table) => [
	// A person's orders, newest first: "the usual", past_orders, the refunds check and the export all read this way.
	index("orders_user_id_ordered_at").on(table.userId, table.orderedAt),
	// One row for each yes, however often the task's finish runs.
	uniqueIndex("orders_approval_id").on(table.approvalId).where(sql`${table.approvalId} is not null`),
	// One row for each of a seller's order numbers, however many emails speak of it.
	uniqueIndex("orders_user_seller_reference").on(table.userId, sql`lower(${table.seller})`, table.reference).where(sql`${table.reference} is not null`),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "orders_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

/**
 * What went wrong, kept so Impulse can learn from it (src/improve/cases.ts), only for people who leave "Help improve
 * Impulse" on. A case holds no user id and nothing personal: `person` is a salted hash, used to count distinct
 * people and to erase someone's cases when they delete their account. Retention: removed after 90 days
 * (db/retention.ts).
 */
export const learningCases = pgTable("learning_cases", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	person: text().notNull(),
	/** task_failed, gave_up or correction. */
	kind: text().notNull(),
	site: text(),
	taskKind: text("task_kind"),
	/** What was asked, what Impulse did and what went wrong, with everything personal removed. */
	summary: text().notNull(),
	outcome: text().notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	/** When the lessons pass took it. Null while it waits. */
	learnedAt: timestamp("learned_at", { precision: 3, mode: 'date' }),
}, (table) => [
	// The lessons pass: what it has not taken yet, oldest first. Empty almost always, so "nothing new" is one read.
	index("learning_cases_waiting").on(table.createdAt).where(sql`learned_at IS NULL`),
	// A group's recent cases (site and task kind), read when its lessons are worked out.
	index("learning_cases_group").on(table.site, table.taskKind, table.createdAt),
	// Retention, by age.
	index("learning_cases_created_at").on(table.createdAt),
	// Erasing one person's cases.
	index("learning_cases_person").on(table.person),
]);

/**
 * Short lessons learned from many people's cases (src/improve/lessons.ts). Few by design: at most about five active
 * per site and ten general ones. Retention: retired and rejected lessons are removed 90 days after (db/retention.ts).
 */
export const lessons = pgTable("lessons", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	/** The website it is about, or null for a general lesson. */
	site: text(),
	taskKind: text("task_kind"),
	text: text().notNull(),
	/** active, retired or rejected. */
	status: text().notNull(),
	/** How many distinct people's cases back it. */
	support: integer().notNull(),
	/** Who retired or rejected it (auto, owner, safety), and why. */
	retiredBy: text("retired_by"),
	reason: text(),
	/** Similar tasks in the 30 days before it was active, and how many of them failed. */
	beforeTasks: integer("before_tasks").default(0).notNull(),
	beforeFailed: integer("before_failed").default(0).notNull(),
	/** Tasks that saw it since, and how many of them failed, as last counted. */
	seenTasks: integer("seen_tasks").default(0).notNull(),
	seenFailed: integer("seen_failed").default(0).notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	activatedAt: timestamp("activated_at", { precision: 3, mode: 'date' }),
	retiredAt: timestamp("retired_at", { precision: 3, mode: 'date' }),
	/** When the owner was told of it (the daily note). */
	announcedAt: timestamp("announced_at", { precision: 3, mode: 'date' }),
	checkedAt: timestamp("checked_at", { precision: 3, mode: 'date' }),
}, (table) => [
	index("lessons_status_site").on(table.status, table.site),
]);

/**
 * How each task of someone who helps improve Impulse ended, and which lessons it saw, so a lesson that makes tasks
 * worse is retired (src/improve/lessons.ts). No person is named: a row goes with its task, and so with an erased
 * account. Retention: removed after 90 days (db/retention.ts).
 */
export const taskOutcomes = pgTable("task_outcomes", {
	taskId: text("task_id").primaryKey().notNull(),
	site: text(),
	taskKind: text("task_kind").notNull(),
	lessons: text().array().default(sql`'{}'::text[]`).notNull(),
	/** Null while the task has not ended. */
	failed: boolean(),
	endedAt: timestamp("ended_at", { precision: 3, mode: 'date' }),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	// Tasks that saw a lesson.
	index("task_outcomes_lessons").using("gin", table.lessons),
	// Similar tasks before a lesson: on its site, or any for a general one.
	index("task_outcomes_site_ended").on(table.site, table.endedAt),
	index("task_outcomes_ended").on(table.endedAt),
	// Whether any task that saw a lesson ended lately: the lessons pass's cheap look.
	index("task_outcomes_used").on(table.endedAt).where(sql`cardinality(lessons) > 0`),
	index("task_outcomes_created_at").on(table.createdAt),
	foreignKey({
			columns: [table.taskId],
			foreignColumns: [tasks.id],
			name: "task_outcomes_task_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

/**
 * Retired (#304): the read of a Google account's past year is gone, and nothing reads or writes this table any more.
 * It stays so copies on older code keep working through the deploy; a later cleanup drops it. It held which version
 * of each step of that read had run, one row per account and step, and goes with the account.
 */
export const googleReads = pgTable("google_reads", {
	connectorId: text("connector_id").notNull(),
	step: text().notNull(),
	version: integer().notNull(),
	/** When it last ran, or found it could not (a scope not granted). */
	doneAt: timestamp("done_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	/** Set when the step could not run (a scope not granted): it counts as read. */
	skipped: text(),
}, (table) => [
	primaryKey({ columns: [table.connectorId, table.step], name: "google_reads_pkey" }),
	foreignKey({
			columns: [table.connectorId],
			foreignColumns: [connectors.id],
			name: "google_reads_connector_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

/**
 * The person's day, as Instinct keeps a timeline: short bullets with times and channels, one row per local day,
 * written once by the nightly day job (memory/day.ts). The last few go into their context; the export holds them
 * all. The person's own, kept until they erase the account.
 * Read by: a person's latest days and every day in order, both through the primary key.
 */
export const days = pgTable("days", {
	userId: text("user_id").notNull(),
	/** The day in the person's own time zone. */
	day: date().notNull(),
	text: text().notNull(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	primaryKey({ columns: [table.userId, table.day], name: "days_pkey" }),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "days_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

/**
 * Each time a task used the person's own browser, for the activity of their data export (browser_leases holds
 * only who uses it now). Written when the browser is taken and when it is let go; one left open by a copy that
 * stopped keeps a null end. Retention: removed a year after it started (db/retention.ts).
 */
export const browserSessions = pgTable("browser_sessions", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	taskId: text("task_id"),
	title: text(),
	startedAt: timestamp("started_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	endedAt: timestamp("ended_at", { precision: 3, mode: 'date' }),
}, (table) => [
	// A person's sessions in order (the export), and their latest open one (closing it when the browser is let go).
	index("browser_sessions_user_started").on(table.userId, table.startedAt),
	// For the retention pass, which removes them by age.
	index("browser_sessions_started").on(table.startedAt),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "browser_sessions_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

/**
 * The person's data exports (src/export/), newest first on /settings/export. status is "preparing", "ready",
 * "failed" or "expired". The zip is kept under exports/<userId>/ until expires_at (7 days after it was ready):
 * the retention pass then removes the file and marks the row expired. The row is removed a year after it was made.
 */
export const dataExports = pgTable("exports", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id").notNull(),
	status: text().default('preparing').notNull(),
	/** The zip's key in storage, once it is built. */
	r2Key: text("r2_key"),
	/** In bytes. An export may be up to 2 GB, past what an integer holds. */
	size: bigint({ mode: 'number' }),
	/** Why it failed, for the people who run Impulse. Never shown as it is. */
	error: text(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	readyAt: timestamp("ready_at", { precision: 3, mode: 'date' }),
	expiresAt: timestamp("expires_at", { precision: 3, mode: 'date' }),
	/** When it was last downloaded, with the browser and the place, shown in the export history as Instinct does. */
	downloadedAt: timestamp("downloaded_at", { precision: 3, mode: 'date' }),
	downloadAgent: text("download_agent"),
	downloadPlace: text("download_place"),
}, (table) => [
	// A person's exports, newest first (the page, and the export history).
	index("exports_user_created").on(table.userId, table.createdAt),
	// Files past their time, for the retention pass. Holds only exports whose file is still kept.
	index("exports_ready_expires").on(table.expiresAt).where(sql`status = 'ready'`),
	// For the retention pass, which removes rows by age.
	index("exports_created").on(table.createdAt),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "exports_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

/**
 * A code sent to a signed-in person to confirm a step (downloading their export), one per person and purpose,
 * kept apart from sign_in_codes so signing in is untouched. Removed when used, and by the retention pass a day
 * after it was sent.
 */
export const confirmCodes = pgTable("confirm_codes", {
	userId: text("user_id").notNull(),
	purpose: text().notNull(),
	codeHash: text("code_hash").notNull(),
	attempts: integer().default(0).notNull(),
	sentAt: timestamp("sent_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	expiresAt: timestamp("expires_at", { precision: 3, mode: 'date' }).notNull(),
	/** The channel it went by ("whatsapp", "sms"), so a code that did not arrive is sent again another way. */
	via: text().notNull(),
}, (table) => [
	primaryKey({ columns: [table.userId, table.purpose], name: "confirm_codes_pkey" }),
	// For the retention pass, which removes them by age.
	index("confirm_codes_sent_at").on(table.sentAt),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "confirm_codes_user_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

/**
 * Copies of the headers of recent mail in a connected Google account, written by every read of its mail
 * (connect/mailsync.ts), so new mail is read once rather than a week of it every few hours. Only the date, the
 * sender and the subject are kept; the subject passes hideBankCodes first. `snippet` is always null: it is never
 * stored. Under the account's connector, so disconnecting it removes them, as does "Delete imported data".
 * Retention: removed 90 days after the mail's date (db/retention.ts).
 */
export const googleMail = pgTable("google_mail", {
	connectorId: text("connector_id").notNull(),
	userId: text("user_id").notNull(),
	/** The Google account's address, as on the connector. */
	account: text().notNull(),
	messageId: text("message_id").notNull(),
	threadId: text("thread_id").notNull(),
	/** The mail's date. */
	at: timestamp({ precision: 3, mode: 'date' }).notNull(),
	sender: text().notNull(),
	/** "" when the mail has none. */
	subject: text().notNull(),
	/** Never written (always null): kept only because the schema of #304 is frozen. */
	snippet: text(),
	labels: text().array().default(sql`'{}'::text[]`).notNull(),
}, (table) => [
	// One copy per message per account: a sync that sees it again changes nothing. Also counts an account's mail.
	primaryKey({ columns: [table.connectorId, table.messageId], name: "google_mail_pkey" }),
	// A person's mail by date (the export's index, what came lately).
	index("google_mail_user_at").on(table.userId, table.at),
	// For the retention pass, which removes them by age.
	index("google_mail_at").on(table.at),
	foreignKey({
			columns: [table.connectorId],
			foreignColumns: [connectors.id],
			name: "google_mail_connector_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

/**
 * The calendar of a connected Google account, from 14 days back to 30 ahead, kept current by Calendar push
 * (connect/). What reads the calendar on its own reads this while the account's watch is live. All-day events
 * hold their dates as midnight UTC. Under the account's connector, so disconnecting it removes them, as does
 * "Delete imported data". Retention: an event is removed once it ended more than 14 days ago (db/retention.ts).
 * Only the past side is trimmed: a sync by token never sends an unchanged event again, so an event further ahead
 * is kept until it passes.
 */
export const googleEvents = pgTable("google_events", {
	connectorId: text("connector_id").notNull(),
	userId: text("user_id").notNull(),
	account: text().notNull(),
	eventId: text("event_id").notNull(),
	starts: timestamp({ precision: 3, mode: 'date' }).notNull(),
	ends: timestamp({ precision: 3, mode: 'date' }).notNull(),
	allDay: boolean("all_day").default(false).notNull(),
	title: text().notNull(),
	location: text(),
	/**
	 * Google's status: "confirmed" or "tentative". A cancelled event is deleted, not stored: a sync by token sends
	 * one with little more than its id. A missing title is stored as "".
	 */
	status: text().notNull(),
	/** When Google last changed it. */
	updated: timestamp({ precision: 3, mode: 'date' }).notNull(),
}, (table) => [
	// One row per event per account; also counts an account's events.
	primaryKey({ columns: [table.connectorId, table.eventId], name: "google_events_pkey" }),
	// A person's events in a time range (what is coming up, the evening check, the digest).
	index("google_events_user_starts").on(table.userId, table.starts),
	// For the retention pass, which removes them once past.
	index("google_events_ends").on(table.ends),
	foreignKey({
			columns: [table.connectorId],
			foreignColumns: [connectors.id],
			name: "google_events_connector_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

/**
 * A push watch on a connected Google account (connect/): its Calendar channel (kind "calendar") or its Gmail watch
 * (kind "gmail"), with where its sync has reached (`cursor`: Calendar's sync token, Gmail's history id). A row may
 * hold a cursor with no live watch. Removed with the account's connector. One row per account and kind at most.
 */
export const googleWatches = pgTable("google_watches", {
	connectorId: text("connector_id").notNull(),
	kind: text().notNull(),
	/** The Calendar channel's id, which each notification names. Null for Gmail, which names the mailbox. */
	channelId: text("channel_id"),
	/** Google's id for what the Calendar channel watches, needed to stop it. */
	resourceId: text("resource_id"),
	/** The secret Calendar sends back with each notification, checked before anything is stored. */
	token: text(),
	cursor: text(),
	/** When Google ends the watch unless it is renewed. Null when none is live. */
	expiresAt: timestamp("expires_at", { precision: 3, mode: 'date' }),
	/** When the account was last read in full and the read succeeded. Only a successful full sync writes it. */
	checkedAt: timestamp("checked_at", { precision: 3, mode: 'date' }),
	/** When the daily pass last took this watch for its daily turn: the pass's own marker, apart from checked_at. */
	dailyAt: timestamp("daily_at", { precision: 3, mode: 'date' }),
	/** When the renewal pass last took this watch: a renewal not done is tried again an hour later, not every minute. */
	renewTriedAt: timestamp("renew_tried_at", { precision: 3, mode: 'date' }),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
	primaryKey({ columns: [table.connectorId, table.kind], name: "google_watches_pkey" }),
	// A Calendar notification names its channel.
	uniqueIndex("google_watches_channel").on(table.channelId),
	// The renewal pass: watches that end soonest.
	index("google_watches_expires").on(table.expiresAt),
	// What the daily pass claimed by before it had daily_at. Copies on older code still claim by it during the deploy;
	// a later cleanup can drop it.
	index("google_watches_checked").on(sql`coalesce(${table.checkedAt}, '-infinity'::timestamp)`),
	// The daily pass: watches whose daily turn came longest ago (never first).
	index("google_watches_daily").on(sql`coalesce(${table.dailyAt}, '-infinity'::timestamp)`),
	foreignKey({
			columns: [table.connectorId],
			foreignColumns: [connectors.id],
			name: "google_watches_connector_id_fkey"
		}).onUpdate("cascade").onDelete("cascade"),
]);

/**
 * Model calls sent through the Message Batches API at half price (agent/claude.ts decideLater), with the job
 * that takes each result. state is "waiting" (not sent yet), "sent" (in batch `batch_id`) or "done" (the result
 * or error stored and the `then` job queued, once). Retention: removed 7 days after it was done (db/retention.ts).
 */
export const batchCalls = pgTable("batch_calls", {
	id: text().primaryKey().notNull().$defaultFn(() => randomUUID()),
	userId: text("user_id"),
	purpose: text().notNull(),
	/** What decide would send: { model, system, input, schema }. */
	request: jsonb().notNull(),
	/** The job kind that takes the result, and what it is given beside it. */
	thenKind: text("then_kind").notNull(),
	thenPayload: jsonb("then_payload").notNull(),
	state: text().default('waiting').notNull(),
	batchId: text("batch_id"),
	result: jsonb(),
	error: text(),
	createdAt: timestamp("created_at", { precision: 3, mode: 'date' }).default(sql`CURRENT_TIMESTAMP`).notNull(),
	sentAt: timestamp("sent_at", { precision: 3, mode: 'date' }),
	doneAt: timestamp("done_at", { precision: 3, mode: 'date' }),
}, (table) => [
	// The calls not done, by state and age: those waiting to be sent, oldest first (and the oldest's age for the
	// gauge), and those sent, to collect their batches. Holds only calls not done.
	index("batch_calls_open").on(table.state, table.createdAt).where(sql`done_at IS NULL`),
	// For the retention pass, which removes them after they are done.
	index("batch_calls_done").on(table.doneAt),
	// A person's calls, removed with the account.
	index("batch_calls_user").on(table.userId),
]);
