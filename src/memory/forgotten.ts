// Whether something asked from a person's notes was asked before a note of theirs was forgotten. Kept apart from
// forget.ts, so what stores those answers (the profile, the habits) can ask it without importing what forgetting
// changes.
import { q } from '../db/pool.ts'
import { FORGOTTEN } from '../db/repo.ts'

/**
 * Noted when the person deletes their imported data (web/account.ts deleteImportedData). It counts here as a forget
 * does, so a rewrite asked from what was deleted is refused; it is not a note of theirs forgotten, so the reply agent
 * is not told they deleted notes (that reads memory.lastForgotten, the forget alone).
 */
export const IMPORTED_DELETED = 'imported_deleted'

/**
 * Whether the person had a note forgotten, or deleted their imported data, after `at` (ms or a Date), the moment what is about to be stored was asked
 * from their notes. An answer asked before a forget may state what was forgotten, so it is not stored. Served by
 * events_user_id_kind_created_at.
 */
export async function forgottenSince(userId: string, at: number | Date): Promise<boolean> {
  const [r] = await q<{ at: Date | null }>(`SELECT max(created_at) AS at FROM events WHERE user_id = $1 AND kind = ANY($2)`, [userId, [FORGOTTEN, IMPORTED_DELETED]])
  return !!r?.at && r.at.getTime() > new Date(at).getTime()
}
