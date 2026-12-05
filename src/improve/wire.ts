// Learning from what went wrong (lessons.ts), wired into the worker: the pass looks hourly and works at most once a
// day, and the jobs it queues ask the model for lessons on any copy, behind replies.
import { onJob, onTick } from '../worker.ts'
import { alertOwner } from '../safety/alerts.ts'

onTick('lessons', 60 * 60_000, async () => {
  try {
    const { lessonsPass } = await import('./lessons.ts')
    const r = await lessonsPass()
    if (r.queued + r.retired + r.announced > 0) console.log(`[lessons] queued ${r.queued} groups, checked ${r.checked} lessons, retired ${r.retired}, told the owner of ${r.announced}`)
  } catch (err) {
    console.error('[lessons]', err)
    await alertOwner('lessons:error', `the daily lessons pass failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`)
  }
})

onJob('learn_lessons', async (job) => {
  const p = (job.payload ?? {}) as { site?: string | null; taskKind?: string | null }
  const { learnGroup } = await import('./lessons.ts')
  await learnGroup(p.site ?? null, p.taskKind ?? null)
})
