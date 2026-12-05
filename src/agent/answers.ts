// What happens when the person answers a question the agent asked. A task
// waiting on that answer (a purchase approval) is resumed directly, in code,
// so an approval never depends on the main agent remembering to pass it on.
import { tx } from '../db/pool.ts'

/** What a resumed task is told, by the kind of question answered. */
function resumeLine(kind: string, id: string, text: string, yes: boolean): string {
  if (kind === 'purchase') {
    return yes
      ? `The person APPROVED the purchase (${text}). Approval id: ${id}. Complete it with place_order.`
      : `The person DECLINED the purchase (${text}). Do not buy it; finish and say so, or ask what they want instead.`
  }
  if (kind === 'email') {
    return yes
      ? `The person APPROVED sending ${text}. Send it now with gmail_send (or outlook_send, for Outlook) and approval_id ${id}. It sends exactly what they saw.`
      : `The person said NO to sending ${text}. Do not send it; finish and say so, or ask what they want changed.`
  }
  if (kind === 'mail_cleanup') {
    return yes
      ? `The person APPROVED ${text}. Run it now with gmail_cleanup action run and approval_id ${id}.`
      : `The person said NO to ${text}. Change nothing; finish and say so, or ask what they want instead.`
  }
  return `The person answered ${yes ? 'yes' : 'no'} to: ${text}`
}

/**
 * Answers a question, once. The answer, the task it resumes and that task's job are written together, in one
 * transaction that first claims the question (only while unanswered), so the same yes taken twice (two copies at
 * once, or a job run again after it stopped) resumes the task once. `by`: the provider id of the message that
 * answered it, kept on the question, so a second try of that message knows it was the answer (gateway/inbound.ts).
 */
export async function applyAnswer(questionId: string, yes: boolean, by?: string): Promise<{ resumed: boolean; kind?: string }> {
  return tx(async (c) => {
    const { rows: [qn] } = await c.query<{ id: string; task_id: string | null; kind: string; text: string }>(
      `UPDATE questions SET answer = $2, answered_at = now(), meta = CASE WHEN $3::text IS NULL THEN meta ELSE coalesce(meta, '{}'::jsonb) || jsonb_build_object('answeredBy', $3::text) END
       WHERE id = $1 AND answer IS NULL RETURNING id, task_id, kind, text`, [questionId, yes, by ?? null])
    if (!qn) return { resumed: false }
    if (!qn.task_id) return { resumed: false, kind: qn.kind }
    const { rows: [task] } = await c.query<{ user_id: string }>(
      `UPDATE tasks SET status = 'running', waiting_for = NULL, updated_at = now() WHERE id = $1 AND status = 'waiting_on_user' RETURNING user_id`, [qn.task_id])
    if (!task) return { resumed: false, kind: qn.kind }
    await c.query(`INSERT INTO jobs (id, kind, user_id, payload, run_at, priority) VALUES (gen_random_uuid(), 'task_run', $1, $2, now(), 0)`,
      [task.user_id, JSON.stringify({ taskId: qn.task_id, resume: resumeLine(qn.kind, qn.id, qn.text, yes) })])
    return { resumed: true, kind: qn.kind }
  })
}
