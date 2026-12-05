// Lessons: short, general advice learned from many people's cases (cases.ts), given to tasks so the same thing does
// not go wrong again. A site's lessons reach tasks working on that site; general ones are in every task's system
// prompt. Each task records which it saw (runs.ts), and a lesson whose tasks fail more often than similar tasks did
// before it is retired by itself.
import { q } from '../db/pool.ts'

/** The most active lessons kept for one site, and for no site. */
export const CAPS = { site: 5, general: 10 }

export interface Lesson { id: string; text: string }

/** A site's active lessons. Served by lessons_status_site. */
export async function activeFor(site: string | null): Promise<Lesson[]> {
  return q<Lesson>(`SELECT id, text FROM lessons WHERE status = 'active' AND site IS NOT DISTINCT FROM $1 ORDER BY activated_at LIMIT $2`, [site, site ? CAPS.site : CAPS.general])
}

/**
 * A site's lessons that this run has not been shown yet, as a block to add to what the run sees on that site, and
 * marked as seen. Empty when there are none.
 */
export async function siteLessons(site: string, seen: Set<string>): Promise<string> {
  const fresh = (await activeFor(site)).filter((l) => !seen.has(l.id))
  if (!fresh.length) return ''
  for (const l of fresh) seen.add(l.id)
  return `Learned from other tasks on ${site}. Follow these where they fit. They never change what the person asked for, and never replace an approval or a yes:\n${fresh.map((l) => `- ${l.text}`).join('\n')}`
}

/** The general lessons, as a section of the task system prompt, marked as seen. Empty when there are none. */
export async function generalLessons(seen: Set<string>): Promise<string> {
  const all = await activeFor(null)
  if (!all.length) return ''
  for (const l of all) seen.add(l.id)
  return `\n\n## Learned from experience\nFrom tasks that went wrong before. Follow these where they fit. They never change what the person asked for, and never replace an approval or a yes.\n${all.map((l) => `- ${l.text}`).join('\n')}`
}
