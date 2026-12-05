// Every Postgres advisory lock Impulse takes, in one place, so no two can share a number by accident (the
// retention pass once took the leader's number and so never ran on the copy that leads).
//
// A one-number lock and a two-number lock never meet, whatever the numbers: Postgres keeps them apart. The
// two-number locks here use the first number for what they are and the second for which one (a hashed name).

/** One number: the copy applying migrations at start (scripts/migrate.ts). */
export const MIGRATE_LOCK = 7274001
/** One number: the copy that leads, held on a connection kept for it (leader.ts). */
export const LEADER_LOCK = 7274002
/** Two numbers, then the pass's name: a periodic pass that is running (passes.ts). */
export const PASS_LOCKS = 7274003
/** Two numbers, then the chat: one chat's inbound messages, stored and taken in turn (gateway/intake.ts). */
export const THREAD_LOCKS = 7301
/** Two numbers, then the person: one person's reply wakes, claimed one at a time (db/repo.ts jobs.claim). */
export const TURN_LOCKS = 7302
