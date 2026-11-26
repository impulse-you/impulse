// Connected accounts in the agent: a tool to send a connect link, and each
// connected account's tools for the main agent and for tasks.
import { addMainTools } from '../agent/turn.ts'
import { addTaskTools } from '../agent/task.ts'
import { connected, connectLink, providers } from './oauth.ts'
import { googleTools } from './google.ts'
import type { Tool } from '../agent/claude.ts'
import { onJob, onTick } from '../worker.ts'
import { observeJob, queueObservations } from './observe.ts'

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
  return (await connected(userId, 'google')) ? googleTools(userId) : []
}

addMainTools(async (user, state) => [connectTool(user.id, state.channel), ...(await accountTools(user.id))])
addTaskTools(async (user) => accountTools(user.id))

onJob('observe', observeJob)
onTick('observations', 10 * 60_000, () => queueObservations())
