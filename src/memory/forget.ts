// What follows when a person has a note forgotten (update_memory with forget, the only way a note is forgotten).
// Things were made from it and must not go on saying it: the profile, which is read on every reply, and any rewrite
// of the profile or of their habits that was asked while the note was there, whether its model call is still out or
// its answer has already come back.
import { tx } from '../db/pool.ts'
import { memory, type MemoryNote } from '../db/repo.ts'
import { forgetCalls } from '../agent/batch.ts'
import { PATTERNS_WRITTEN } from './patterns.ts'
import { PROFILE, PROFILE_WRITTEN } from './profile.ts'

/**
 * Forgets one of the person's notes, in one step: the note, the profile written partly from it, and the mark that
 * has the profile written again from what is left all go in one transaction, so a failure part way leaves the note
 * there to forget again. Then the calls still out are scrubbed; if that fails, the answer it would have brought is
 * still never stored (forgottenSince). Undefined when the note is not theirs.
 */
export async function forgetNote(userId: string, id: string): Promise<MemoryNote | undefined> {
  const gone = await tx(async (c) => {
    const note = await memory.forget(userId, id, c)
    if (!note) return undefined
    await c.query(`DELETE FROM memory_notes WHERE user_id = $1 AND kind = $2`, [userId, PROFILE])
    await c.query(`UPDATE users SET profile_due_at = now() WHERE id = $1`, [userId])
    return note
  })
  if (gone) await forgetCalls(userId, [PROFILE_WRITTEN, PATTERNS_WRITTEN]).catch((err) => console.error('[forget] calls not scrubbed, their answers are refused instead:', String(err).slice(0, 160)))
  return gone
}

export { forgottenSince } from './forgotten.ts'
