// How long what grows is kept on the phone, beside each table's schema in migrations.ts. Run once a day, at start.
// Notes, people, accounts and the conversation stay until the person forgets or erases them; old conversation is
// folded into the summary by the engine (summary.ts), so the window always has it in short.
import { db } from './sql'

export const KEEP_DAYS = { turns: 7, schedules: 30, questions: 90, tasks: 90 } as const

const daysAgo = (n: number, now: number) => new Date(now - n * 86_400_000).toISOString()

export async function applyRetention(now = Date.now()): Promise<void> {
  await db().run("delete from turns where status != 'running' and updated_at < ?", [daysAgo(KEEP_DAYS.turns, now)])
  await db().run('delete from schedules where done_at is not null and done_at < ?', [daysAgo(KEEP_DAYS.schedules, now)])
  await db().run('delete from questions where answered_at is not null and answered_at < ?', [daysAgo(KEEP_DAYS.questions, now)])
  await db().run("delete from tasks where status in ('done', 'failed', 'cancelled', 'dismissed') and updated_at < ?", [daysAgo(KEEP_DAYS.tasks, now)])
}
