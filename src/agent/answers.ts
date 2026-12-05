// What happens when the person answers a question the agent asked. A task
// waiting on that answer (a purchase approval) is resumed directly, in code,
// so an approval never depends on the main agent remembering to pass it on.
import { jobs, questions, tasks } from '../db/repo.ts'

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

export async function applyAnswer(questionId: string, yes: boolean): Promise<{ resumed: boolean; kind?: string }> {
  const qn = await questions.byId(questionId)
  if (!qn || qn.answer !== null) return { resumed: false }
  await questions.answer(questionId, yes)
  if (!qn.taskId) return { resumed: false, kind: qn.kind }
  const task = await tasks.byId(qn.taskId)
  if (!task || task.status !== 'waiting_on_user') return { resumed: false, kind: qn.kind }
  await tasks.update(task.id, { status: 'running', waitingFor: null })
  await jobs.add('task_run', task.userId, { taskId: task.id, resume: resumeLine(qn.kind, qn.id, qn.text, yes) })
  return { resumed: true, kind: qn.kind }
}
