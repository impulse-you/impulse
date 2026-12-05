// What a task run leaves for learning, for someone who helps improve Impulse: how the task ended and which lessons it
// saw (task_outcomes, which retires a lesson that makes tasks worse), and a case when it failed (cases.ts). Read
// afresh when the run ends, so a person who turned the setting off while it ran leaves nothing.
import { q } from '../db/pool.ts'
import { tasks, users } from '../db/repo.ts'
import { keepCase, taskKind } from './cases.ts'

export interface RunSeen {
  /** The website the run last opened, if any. */
  site?: string
  /** The lessons it was shown. */
  lessons: Set<string>
  /** Values it typed from the vault, removed from any case. */
  secrets: Iterable<string>
}

/** The last lines the task wrote in its notes: what it did. Lines in brackets are the app's own. */
const lastNotes = (notes: string | null) => (notes ?? '').split('\n').filter((l) => l.trim() && !l.startsWith('[')).slice(-2).join(' ')

export async function afterRun(userId: string, taskId: string, run: RunSeen): Promise<void> {
  const [user, task] = await Promise.all([users.byId(userId), tasks.byId(taskId)])
  if (!user?.trainingOptIn || !task) return
  const failed = task.status === 'failed' ? true : task.status === 'done' ? false : null
  const kind = taskKind(task.title)
  await q(
    `INSERT INTO task_outcomes (task_id, site, task_kind, lessons, failed, ended_at) VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::boolean IS NULL THEN NULL ELSE now() END)
     ON CONFLICT (task_id) DO UPDATE SET site = coalesce(excluded.site, task_outcomes.site), failed = excluded.failed, ended_at = excluded.ended_at,
       lessons = ARRAY(SELECT DISTINCT unnest(task_outcomes.lessons || excluded.lessons))`,
    [taskId, run.site || null, kind, [...run.lessons], failed],
  )
  if (failed) await keepCase(userId, { kind: 'task_failed', site: run.site, taskKind: kind, asked: `${kind} task${run.site ? ` on ${run.site}` : ''}`, did: lastNotes(task.notes), wrong: task.result ?? '', outcome: 'failed' }, run.secrets)
}
