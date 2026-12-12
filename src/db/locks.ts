// Every Postgres advisory lock Impulse takes, in one place, so no two can share a number by accident (the
// retention pass once took the leader's number and so never ran on the copy that leads).
//
// A one-number lock and a two-number lock never meet, whatever the numbers: Postgres keeps them apart. The
// two-number locks here use the first number for what they are and the second for which one (a hashed name).

/** One number: the copy applying migrations at start (migrateUnderLock in migrations.ts). */
export const MIGRATE_LOCK = 7274001
/** One number, in tests only: the run that is making or remaking the scenarios' database (tests/scenarios/ready.ts). */
export const SCENARIO_DB_LOCK = 7274000
/** One number: the copy that leads, held on a connection kept for it (leader.ts). */
export const LEADER_LOCK = 7274002
/** Two numbers, then the pass's name: a periodic pass that is running (passes.ts). */
export const PASS_LOCKS = 7274003
/** Two numbers, then the chat: one chat's inbound messages, stored and taken in turn (gateway/intake.ts). */
export const THREAD_LOCKS = 7301
// 7302 was the person's reply lock, replaced by running_turns (db/repo.ts CLAIM). Not to be used again: a copy
// still on the older code may hold it during a deploy.
// 7303 was a read step replacing its own notes, gone with the read of a year of an account (#304). Not to be used
// again: a copy still on the older code may hold it during a deploy.
/** Two numbers, then the person: their planned follow-ups, looked up and written as one (schedule/plan.ts). */
export const PLAN_LOCKS = 7304
