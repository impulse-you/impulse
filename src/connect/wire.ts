// Connected accounts in the agent: a tool to send a connect link, and each
// connected account's tools for the main agent and for tasks.
import { addMainTools } from '../agent/turn.ts'
import { addTaskTools } from '../agent/task.ts'
import { connectedProviders, connectLink, currentAccount, providers } from './oauth.ts'
import { APP_TOOLS } from './apps.ts'
import { googleTools } from './google.ts'
import { emailApprovalTool } from './approval.ts'
import { cleanupTool } from './cleanup.ts'
import type { Where } from './consent.ts'
import { tasks } from '../db/repo.ts'
import type { Tool } from '../agent/claude.ts'
import { onJob, onTick } from '../worker.ts'
import { backfill, observeJob, OBSERVE_PASS_MS, queueObservations } from './observe.ts'
import { checkMailWaits, MAIL_WAITS_PASS_MS, queueMailWaits } from './mailwait.ts'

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
onJob('observe_backfill', async (job) => {
  if (!job.userId) return
  const account = (job.payload as { account?: string }).account
  await backfill(job.userId, account)
  // Their travel profile from the same year of mail. A failure here must not run the year's read again, so it
  // is only logged: the profile is still filled from what they say and type.
  const { travellerFromMail } = await import('../vault/traveller.ts')
  await currentAccount.run(account, () => travellerFromMail(job.userId!)).catch((e) => console.error('[traveller] mail', String(e).slice(0, 160)))
})
onTick('observations', OBSERVE_PASS_MS, () => queueObservations())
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
