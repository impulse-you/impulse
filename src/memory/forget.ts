// What follows when a person has a note forgotten (update_memory with forget, the only way a note is forgotten).
// The note itself is gone already (db/repo.ts memory.forget). Two things were made from it and must not go on
// saying it: the profile, which is read on every reply, and any rewrite of the profile or of their habits that is
// still out with the model, asked while the note was there.
import { q } from '../db/pool.ts'
import { forgetCalls } from '../agent/batch.ts'
import { PATTERNS_WRITTEN } from './patterns.ts'
import { markProfileDue, PROFILE, PROFILE_WRITTEN } from './profile.ts'

/**
 * The profile goes at once and is marked due, so it is written again from what is left; until then the agent works
 * from the notes themselves, as it does for someone new. Calls still out are scrubbed, so a late answer cannot
 * bring the forgotten thing back (agent/batch.ts forgetCalls). Safe to run again: with nothing there it changes nothing.
 */
export async function afterForget(userId: string): Promise<void> {
  await q(`DELETE FROM memory_notes WHERE user_id = $1 AND kind = $2`, [userId, PROFILE])
  await forgetCalls(userId, [PROFILE_WRITTEN, PATTERNS_WRITTEN])
  await markProfileDue(userId)
}
