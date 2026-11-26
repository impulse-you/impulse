// What happens when the person answers a question the agent asked. A task
// waiting on that answer (a purchase approval) is resumed directly, in code,
// so an approval never depends on the main agent remembering to pass it on.
import { jobs, questions, tasks } from '../db/repo.ts'

export async function applyAnswer(questionId: string, yes: boolean): Promise<{ resumed: boolean }> {
  const qn = await questions.byId(questionId)
  if (!qn || qn.answer !== null) return { resumed: false }
  await questions.answer(questionId, yes)
  if (!qn.taskId) return { resumed: false }
  const task = await tasks.byId(qn.taskId)
  if (!task || task.status !== 'waiting_on_user') return { resumed: false }
  await tasks.update(task.id, { status: 'running', waiting_for: null })
  const resume = qn.kind === 'purchase'
    ? yes
      ? `The person APPROVED the purchase (${qn.text}). Approval id: ${qn.id}. Complete it with place_order.`
      : `The person DECLINED the purchase (${qn.text}). Do not buy it; finish and say so, or ask what they want instead.`
    : `The person answered ${yes ? 'yes' : 'no'} to: ${qn.text}`
  await jobs.add('task_run', task.userId, { taskId: task.id, resume })
  return { resumed: true }
}
