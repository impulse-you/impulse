// Drops what the year-long read of a Google account stored (retired in #304: Impulse now reads nothing up front, as
// Instinct does, and looks things up when they are needed). The owner decided on 2026-12-07 that it goes for
// everyone: the notes the read wrote, the mail history from before notes carried their source, the birthday
// reminders it planned from contacts, and the profile written partly from them, which is written again from what is
// left. A read note the person has since confirmed or corrected (basis "said") is theirs, and stays. Orders, vault
// items, the copies of mail and calendar, what the regular look noticed, and everything learned in chat stay too.
// google_reads is left alone: it goes with the account.
import { q, tx } from '../db/pool.ts'
import { forgetCalls } from '../agent/batch.ts'
import { PROFILE, PROFILE_WRITTEN } from './profile.ts'
import { PATTERNS_WRITTEN } from './patterns.ts'

/** A note the read wrote: one with a Google source not since confirmed, or the old mail history with no source. */
const READ_NOTE = `((source LIKE 'google:%' AND basis IS DISTINCT FROM 'said') OR (kind = 'observation' AND subject = 'history' AND source IS NULL))`
/** A birthday reminder the read planned from contacts (birthdays.ts kept where it came from). */
const READ_BIRTHDAY = `(kind = 'birthday' AND payload ? 'source')`

export interface Dropped {
  /** Notes dropped, by kind. */
  notes: Record<string, number>
  /** Notes from the read the person has since confirmed, kept. */
  keptSaid: number
  /** Profiles dropped (0 or 1 a person), each to be written again. */
  profile: number
  birthdays: number
}

/**
 * Drops one person's read data. With `dryRun` it only counts. Running it again changes nothing: with nothing of the
 * read left, the profile is kept and not marked due again.
 */
export async function dropReadData(userId: string, o: { dryRun?: boolean } = {}): Promise<Dropped> {
  const out = await tx(async (c) => {
    // Served by memory_notes_user_id_kind_idx and schedules_user_id: one person's rows.
    const { rows: kinds } = await c.query<{ kind: string; n: number }>(`SELECT kind, count(*)::int AS n FROM memory_notes WHERE user_id = $1 AND ${READ_NOTE} GROUP BY kind ORDER BY kind`, [userId])
    const { rows: [said] } = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM memory_notes WHERE user_id = $1 AND source LIKE 'google:%' AND basis = 'said'`, [userId])
    const { rows: [planned] } = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM schedules WHERE user_id = $1 AND ${READ_BIRTHDAY}`, [userId])
    const touched = kinds.length > 0 || planned!.n > 0
    // The profile goes only for someone the read touched: no claim from it stays in front of the agent.
    const { rows: [profile] } = touched ? await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM memory_notes WHERE user_id = $1 AND kind = $2`, [userId, PROFILE]) : { rows: [{ n: 0 }] }
    if (touched && !o.dryRun) {
      await c.query(`DELETE FROM memory_notes WHERE user_id = $1 AND ${READ_NOTE}`, [userId])
      await c.query(`DELETE FROM schedules WHERE user_id = $1 AND ${READ_BIRTHDAY}`, [userId])
      if (profile!.n) {
        await c.query(`DELETE FROM memory_notes WHERE user_id = $1 AND kind = $2`, [userId, PROFILE])
        // Written again from what is left by the profile pass. Someone with nothing left to write from has the mark
        // cleared by the pass's job (memory/profile.ts profileJob), so it never comes round again.
        await c.query(`UPDATE users SET profile_due_at = now() WHERE id = $1`, [userId])
      }
    }
    return { notes: Object.fromEntries(kinds.map((k) => [k.kind, k.n])), keptSaid: said!.n, profile: profile!.n, birthdays: planned!.n }
  })
  // A profile rewrite or habits already asked for were written from the notes dropped: they must not bring them back.
  if ((out.profile || Object.keys(out.notes).length || out.birthdays) && !o.dryRun) await forgetCalls(userId, [PROFILE_WRITTEN, PATTERNS_WRITTEN])
  return out
}

/**
 * Drops the read data of everyone it touched, `batch` people at a time by id, each statement bounded: a page of
 * people, then which of them have read data, then each of those. Returns the totals.
 */
export async function dropAllReadData(o: { dryRun?: boolean; batch?: number } = {}): Promise<Dropped & { people: number }> {
  const batch = o.batch ?? 200
  const total: Dropped & { people: number } = { people: 0, notes: {}, keptSaid: 0, profile: 0, birthdays: 0 }
  let after = ''
  for (;;) {
    const page = await q<{ id: string }>(`SELECT id FROM users WHERE id > $1 ORDER BY id LIMIT $2`, [after, batch])
    if (!page.length) break
    after = page.at(-1)!.id
    const touched = await q<{ id: string }>(`SELECT id FROM unnest($1::text[]) AS p(id) WHERE EXISTS (SELECT 1 FROM memory_notes n WHERE n.user_id = p.id AND ${READ_NOTE.replace(/\b(source|basis|kind|subject)\b/g, 'n.$1')})
      OR EXISTS (SELECT 1 FROM schedules s WHERE s.user_id = p.id AND ${READ_BIRTHDAY.replace(/\b(kind|payload)\b/g, 's.$1')}) ORDER BY id`, [page.map((p) => p.id)])
    for (const { id } of touched) {
      const d = await dropReadData(id, o)
      total.people++
      total.keptSaid += d.keptSaid
      total.profile += d.profile
      total.birthdays += d.birthdays
      for (const [k, v] of Object.entries(d.notes)) total.notes[k] = (total.notes[k] ?? 0) + v
    }
  }
  return total
}
