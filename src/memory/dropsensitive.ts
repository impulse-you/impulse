// Drops what was noticed in a person's connected accounts that the sensitive-data filter now refuses (sensitive.ts):
// observations written before the filter held at that door (connect/observe.ts distil), and notes an old read of an
// account left. A booking's own observation (subject "booking") came from a task they asked for, so only a number
// that identifies someone drops it. What the person said themselves is never touched. Nothing of what is dropped is
// printed or logged, only how many.
import { q } from '../db/pool.ts'
import { healthDetail, identifying } from './sensitive.ts'

export interface DroppedSensitive {
  observations: number
}

/** Whether a note noticed in an account would now be refused. */
const refused = (n: { subject: string | null; text: string }) => (n.subject === 'booking' ? !!identifying(n.text) : !!(identifying(n.text) || healthDetail(n.text)))

/** Drops one person's refused notes, or with `dryRun` only counts them. Running it again drops nothing. */
export async function dropSensitiveNotes(userId: string, o: { dryRun?: boolean } = {}): Promise<DroppedSensitive> {
  // Served by memory_notes_user_id_kind_idx: one person's observations, then their notes from an old read.
  const rows = await q<{ id: string; subject: string | null; text: string }>(`SELECT id, subject, text FROM memory_notes WHERE user_id = $1 AND (kind = 'observation' OR source LIKE 'google:%')`, [userId])
  const ids = rows.filter(refused).map((r) => r.id)
  if (ids.length && !o.dryRun) await q(`DELETE FROM memory_notes WHERE user_id = $1 AND id = ANY($2::text[])`, [userId, ids])
  return { observations: ids.length }
}

/** The same for everyone, `batch` people at a time by id. Returns how many people had any, and the total. */
export async function dropAllSensitiveNotes(o: { dryRun?: boolean; batch?: number } = {}): Promise<DroppedSensitive & { people: number }> {
  const batch = o.batch ?? 200
  const total = { people: 0, observations: 0 }
  let after = ''
  for (;;) {
    const page = await q<{ id: string }>(`SELECT id FROM users WHERE id > $1 ORDER BY id LIMIT $2`, [after, batch])
    if (!page.length) break
    after = page.at(-1)!.id
    for (const { id } of page) {
      const d = await dropSensitiveNotes(id, o)
      if (d.observations) total.people++
      total.observations += d.observations
    }
  }
  return total
}
