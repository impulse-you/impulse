// Whether something asked from a person's notes was asked before a note of theirs was forgotten. Kept apart from
// forget.ts, so what stores those answers (the profile, the habits) can ask it without importing what forgetting
// changes.
import { memory } from '../db/repo.ts'

/**
 * Whether the person had a note forgotten after `at` (ms or a Date), the moment what is about to be stored was asked
 * from their notes. An answer asked before a forget may state what was forgotten, so it is not stored. Served by
 * events_user_id_kind_created_at.
 */
export async function forgottenSince(userId: string, at: number | Date): Promise<boolean> {
  const last = await memory.lastForgotten(userId)
  return !!last && last.getTime() > new Date(at).getTime()
}
