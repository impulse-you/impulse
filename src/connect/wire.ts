// Connected accounts in the agent: a tool to send a connect link, and each
// connected account's tools for the main agent and for tasks.
import { addMainTools } from '../agent/turn.ts'
import { addTaskTools } from '../agent/task.ts'
import { connectedProviders, connectLink, providers } from './oauth.ts'
import { APP_TOOLS } from './apps.ts'
import { googleTools } from './google.ts'
import { emailApprovalTool } from './approval.ts'
import { cleanupTool } from './cleanup.ts'
import type { Where } from './consent.ts'
import { tasks } from '../db/repo.ts'
import type { Tool } from '../agent/claude.ts'
import { onJob, onTick } from '../worker.ts'
import { observeJob, OBSERVE_PASS_MS, queueObservations } from './observe.ts'
import { checkMailWaits, MAIL_WAITS_PASS_MS, queueMailWaits } from './mailwait.ts'
import { flushCalls } from './quota.ts'
import { route } from '../server.ts'
import { syncCalendar } from './calsync.ts'
import { gmailHook, syncMail } from './mailsync.ts'
import { CALENDAR_HOOK, calendarHook, connectorById, GMAIL_HOOK, MAIL_WAITS_NOW, queueWatchWork, SYNC_CALENDAR, SYNC_MAIL, TEND_WATCH, tendWatch, WATCHES_PASS_MS, type Kind } from './push.ts'
import { onCopyTick } from '../ticks.ts'

const connectTool = (userId: string, channel?: string): Tool => ({
  name: 'connect_account',
  description: 'Get a link for the person to connect an account: google (Gmail, Calendar, Drive, Docs, Sheets, Tasks), outlook, github, slack, notion, linear. Send it with one line on what it lets you do.',
  input_schema: { type: 'object', properties: { provider: { type: 'string', enum: ['google', 'outlook', 'github', 'slack', 'notion', 'linear'] } }, required: ['provider'], additionalProperties: false },
  async run(i) {
    const p = providers()[String(i.provider)]
    if (!p?.clientId) return `${String(i.provider)} cannot be connected yet.`
    return `Link (works once, 24 hours): ${await connectLink(userId, p.id, channel)}`
  },
})

async function accountTools(userId: string, at: Where): Promise<Tool[]> {
  const have = await connectedProviders(userId)
  // Email goes out as the person only once they said yes to it: the ask is its own tool (approval.ts).
  const mail = (['gmail', 'outlook'] as const).filter((v) => have.has(v === 'gmail' ? 'google' : v))
  return [
    ...(have.has('google') ? googleTools(userId) : []),
    ...(mail.length ? [emailApprovalTool(userId, at, [...mail])] : []),
    ...(have.has('google') ? [cleanupTool(userId, at)] : []),
    // In a fixed order, so the accounts someone has, not the order they connected them, decide the request's bytes.
    ...Object.keys(APP_TOOLS).filter((p) => have.has(p)).flatMap((p) => APP_TOOLS[p]!(userId)),
  ]
}

addMainTools((user, state) => [connectTool(user.id, state.channel)])
// Which accounts are connected differs from person to person, so their tools come after everyone's (turn.ts).
addMainTools(async (user, state) => accountTools(user.id, { origin: state.origin, channel: state.channel ?? null, ...(state.userScheduled ? { userScheduled: true } : {}), sent: () => { state.sent++ } }), { perPerson: true })
// In a task, an ask for a yes stops the run; the person's answer resumes it (agent/answers.ts).
addTaskTools(async (user, task, run) => accountTools(user.id, {
  origin: 'task',
  channel: task.channel,
  taskId: task.id,
  replyTo: task.startedBy,
  wait: async (what) => {
    await tasks.update(task.id, { status: 'waiting_on_user', waitingFor: what })
    run.stop()
  },
}))

onJob('observe', observeJob)
// The read of a Google account's past year is gone (#304: nothing is read up front, as Instinct). Jobs of its kinds
// left in the queue at the deploy, and those copies still on the old code queue while it rolls out, finish here
// doing nothing rather than failing with "no handler". These can go a release later.
for (const retired of ['google_read', 'google_read_step', 'observe_backfill']) onJob(retired, async () => {})
onTick('observations', OBSERVE_PASS_MS, () => queueObservations())
// Each copy writes the Google calls it counted into the shared rows once a minute (quota.ts).
onCopyTick('google-calls', 60_000, () => flushCalls())

// Google by push (push.ts): the two webhooks, their sync jobs, the look at awaited mail, and the watches pass.
route('POST', CALENDAR_HOOK, (req, res) => calendarHook(req, res))
route('POST', GMAIL_HOOK, (req, res, ctx) => gmailHook(req, res, ctx.raw))
onJob(SYNC_CALENDAR, async (job) => {
  await syncCalendar(String((job.payload as { connectorId?: string }).connectorId ?? ''))
})
onJob(SYNC_MAIL, async (job) => {
  await syncMail(String((job.payload as { connectorId?: string }).connectorId ?? ''))
})
onJob(MAIL_WAITS_NOW, async (job) => {
  const c = await connectorById(String((job.payload as { connectorId?: string }).connectorId ?? ''))
  if (c && !c.brokenAt) await checkMailWaits(c.userId, new Date(), { pushed: c.account })
})
onJob(TEND_WATCH, async (job) => {
  const p = job.payload as { connectorId?: string; kind?: Kind; daily?: boolean }
  if (p.connectorId && (p.kind === 'calendar' || p.kind === 'gmail')) await tendWatch(p.connectorId, p.kind, { daily: !!p.daily })
})
onTick('google-watches', WATCHES_PASS_MS, () => queueWatchWork())
// Mail Impulse is waiting on is looked for hourly; the tick only queues a look for whoever has one due.
onJob('mail_wait', async (job) => {
  if (job.userId) await checkMailWaits(job.userId)
})
onTick('mail-waits', MAIL_WAITS_PASS_MS, () => queueMailWaits())
// Every minute, a batch at a time (see HABITS_EVERY_MS in patterns.ts for the sizing).
onTick('habits', 60_000, async () => (await import('../memory/patterns.ts')).queueHabitJobs())
onJob('habits', async (job) => {
  if (job.userId) await (await import('../memory/patterns.ts')).habitsFor(job.userId)
})
