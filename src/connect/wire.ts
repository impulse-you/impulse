// Connected accounts in the agent: a tool to send a connect link, and each
// connected account's tools for the main agent and for tasks.
import { addMainTools } from '../agent/turn.ts'
import { addTaskTools } from '../agent/task.ts'
import { connectedProviders, connectLink, providers } from './oauth.ts'
import { APP_TOOLS } from './apps.ts'
import { googleTools } from './google.ts'
import type { Tool } from '../agent/claude.ts'
import { onJob, onTick } from '../worker.ts'
import { backfill, observeJob, queueObservations } from './observe.ts'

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

async function accountTools(userId: string): Promise<Tool[]> {
  const have = await connectedProviders(userId)
  return [...(have.has('google') ? googleTools(userId) : []), ...[...have].flatMap((p) => APP_TOOLS[p]?.(userId) ?? [])]
}

addMainTools(async (user, state) => [connectTool(user.id, state.channel), ...(await accountTools(user.id))])
addTaskTools(async (user) => accountTools(user.id))

onJob('observe', observeJob)
onJob('observe_backfill', async (job) => {
  if (job.userId) await backfill(job.userId, (job.payload as { account?: string }).account)
})
onTick('observations', 10 * 60_000, () => queueObservations())
onTick('habits', 30 * 60_000, async () => (await import('../memory/patterns.ts')).habitTick())
