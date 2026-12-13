// The tasks list and a task's page (shared/task.ts), for the web and the Android app: what is under way, what Impulse
// suggests, and what was done. A suggestion starts only by the person's Start, here or "start" in their chat
// (tools.ts start_suggested), and starting it reads and drafts only: what spends, sends or books still asks.
import { route, json, body, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { schedules, tasks, users, type User } from '../db/repo.ts'
import { taskLink, taskRows, taskView } from '../agent/taskview.ts'
import { nextRun } from '../schedule/cron.ts'
import { sendToUser } from '../agent/outbox.ts'

function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

route('GET', '/api/tasks', async (_req, res, ctx) => {
  json(res, 200, { items: await taskRows(me(ctx).id) })
})

route('GET', '/api/tasks/:id', async (_req, res, ctx) => {
  const v = await taskView(me(ctx).id, ctx.params.id!)
  if (!v) return json(res, 404, { error: 'This task isn’t here.' })
  json(res, 200, v)
})

// A choice card (agent/choice.ts): what it asks and what was picked, and the pick itself, once.
route('GET', '/api/questions/:id', async (_req, res, ctx) => {
  const { choiceView } = await import('../agent/choice.ts')
  const v = await choiceView(me(ctx).id, ctx.params.id!)
  if (!v) return json(res, 404, { error: 'This question isn’t here.' })
  json(res, 200, v)
})
route('POST', '/api/questions/:id', async (_req, res, ctx) => {
  const u = me(ctx)
  const { answerChoice, choiceView } = await import('../agent/choice.ts')
  const v = await choiceView(u.id, ctx.params.id!)
  if (!v) return json(res, 404, { error: 'This question isn’t here.' })
  const { pick } = body<{ pick?: unknown }>(ctx)
  const n = pick === null ? null : typeof pick === 'number' && Number.isInteger(pick) && pick >= 0 && pick < v.options.length ? pick : undefined
  if (n === undefined) return json(res, 400, { error: 'Pick one of the options.' })
  if (!(await answerChoice(u.id, v.id, n))) return json(res, 409, { error: 'It was already answered.' })
  json(res, 200, await choiceView(u.id, v.id))
})

/** The morning hour a "Remind me" goes off, in their own zone: the next one to come. */
export const REMIND_AT = '0 9 * * *'

route('POST', '/api/tasks/:id', async (_req, res, ctx) => {
  const u = me(ctx)
  const t = await tasks.byId(ctx.params.id!)
  if (!t || t.userId !== u.id) return json(res, 404, { error: 'This task isn’t here.' })
  const { action } = body<{ action?: unknown }>(ctx)
  if (action === 'start') {
    if (!(await tasks.startSuggested(u.id, t.id))) return json(res, 409, { error: 'It has already started, or it was put away.' })
    // As Instinct says it in the chat, so the person sees the work begin where they talk to Impulse.
    await sendToUser((await users.byId(u.id))!, { kind: 'text', text: `I've started on "${t.title}", and I'll report back here.` }, { origin: 'reply', taskId: t.id }).catch((err) => console.warn('[tasks] could not say it started', String(err).slice(0, 160)))
  } else if (action === 'hide' || action === 'done') {
    if (!(await tasks.settle(u.id, t.id, action === 'hide' ? 'dismissed' : 'done'))) return json(res, 409, { error: 'It can’t be changed that way now.' })
    // Hidden means put away: a link to it sent in a message stops opening it.
    if (action === 'hide') await (await import('../pages/views.ts')).revokeTaskViews(t.id)
  } else if (action === 'remind') {
    const at = nextRun(REMIND_AT, u.timeZone)
    if (!at) return json(res, 400, { error: 'No time to remind you at.' })
    await schedules.add({ userId: u.id, kind: 'reminder', title: `Remind me about "${t.title}"`, cron: null, nextRunAt: at, instructions: `They asked to be reminded about the task "${t.title}" (${t.id}). Remind them in one short line, with its link (${taskLink(t.id)}), and say what it needs from them.` })
  } else {
    return json(res, 400, { error: 'Say what to do with it.' })
  }
  json(res, 200, await taskView(u.id, t.id))
})
