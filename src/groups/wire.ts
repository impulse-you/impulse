// Group chats in the app: the group-turn job, the personal agent's answer
// tool, and the per-group trust switch on the Connections page.
import { onJob } from '../worker.ts'
import { addMainTools } from '../agent/turn.ts'
import { route, json } from '../server.ts'
import { AuthError } from '../web/auth.ts'
import { answerGroup, declineGroup, dueInGroup, groupsOf, groupTurn, setGroupTrust, type GroupDue } from './groups.ts'
import { noticeGrantUse } from '../people/people.ts'

onJob('group_turn', async (job) => {
  const p = job.payload as { groupId: string; due?: GroupDue }
  await groupTurn(String(p.groupId), p.due)
})

// A set time that waited for the group's day to reopen asks for its turn again, within the new day's turns.
onJob('group_due_wait', async (job) => {
  const p = job.payload as { groupId: string; due: GroupDue }
  await dueInGroup(String(p.groupId), p.due)
})

addMainTools((user) => [
  {
    name: 'answer_group_request',
    description: 'Answer a group chat\'s request to this person (from a group_request), after the person said what to share. Only what they agreed to.',
    input_schema: { type: 'object', properties: { group_id: { type: 'string' }, asked_at: { type: 'string' }, answer: { type: 'string' }, shares: { type: 'string', description: 'What of theirs this shares, if anything.' } }, required: ['group_id', 'asked_at', 'answer'], additionalProperties: false },
    async run(i) {
      await answerGroup(user, String(i.group_id), String(i.asked_at), String(i.answer))
      if (i.shares) await noticeGrantUse(user, 'the group', String(i.shares))
      return 'Answered in the group.'
    },
  },
  {
    name: 'trust_group',
    description: 'The person answered whether a group chat may reach their Impulse (asked the first time a group_request comes from it). allow true lets it; false says no, and the group is told to ask them there instead.',
    input_schema: { type: 'object', properties: { group_id: { type: 'string' }, allow: { type: 'boolean' } }, required: ['group_id', 'allow'], additionalProperties: false },
    async run(i) {
      if (i.allow) {
        await setGroupTrust(user.id, String(i.group_id), true)
        return 'This group can reach their Impulse now (they can turn it off under Connections). Answer its request next.'
      }
      await declineGroup(user, String(i.group_id))
      return 'The group was told to ask them in the chat instead.'
    },
  },
])

route('GET', '/api/groups', async (_req, res, ctx) => {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  json(res, 200, { groups: await groupsOf(ctx.user.id) })
})

route('POST', '/api/groups/:id/trust', async (_req, res, ctx) => {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  await setGroupTrust(ctx.user.id, ctx.params.id!, !!JSON.parse(ctx.raw || '{}').trusted)
  json(res, 200, { ok: true })
})
