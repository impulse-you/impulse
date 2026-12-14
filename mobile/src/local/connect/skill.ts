// Questions about the person's own accounts: their mail ("anything from Sam this week?") and GitHub ("what's waiting
// for me?"). Read when asked, never ahead; answered from what was read. An account not connected yet is offered with
// its card.
import { askJson } from '../model/ask'
import { addSkill, talk, type SkillFn } from '../engine/skills'
import { hasGmail, searchMail } from './google'
import { connected } from './accounts'
import { onMyPlate } from './github'

const ACCOUNTS_SCHEMA = {
  type: 'object',
  properties: { service: { type: 'string', enum: ['mail', 'github'] }, search: { type: 'string', maxLength: 150 } },
  required: ['service'],
  additionalProperties: false,
}
const ACCOUNTS_RULE = 'They asked about their own email or their GitHub. Say which, and for email the Gmail search that finds it (from:, subject:, newer_than:7d, is:unread and plain words), as short as works. Answer in JSON.'

const accountsSkill: SkillFn = async (t) => {
  const r = await askJson<{ service: 'mail' | 'github'; search?: string }>(t.model, { system: ACCOUNTS_RULE, prompt: `They wrote: ${t.text}`, schema: ACCOUNTS_SCHEMA, maxTokens: 80, lane: 'chat' })
  if (r.service === 'mail') {
    if (!(await hasGmail())) return [{ text: "I can't see your email yet. Connect Google and I'll look.", card: { kind: 'connect', provider: 'google', name: 'Google' } }]
    const found = await searchMail(r.search?.trim() || 'newer_than:7d', 6)
    const lines = found.map((m) => `From ${m.from}, ${m.date}. ${m.subject}. ${m.snippet}`)
    return talk(t, 'Answer what they asked about their email from the messages below, briefly: who, what and anything they need to do. If none match, say so.', lines.join('\n') || 'No messages matched.')
  }
  if (!(await connected('github')).length) return [{ text: "I can't see your GitHub yet. Connect it and I'll look.", card: { kind: 'connect', provider: 'github', name: 'GitHub' } }]
  const lines = await onMyPlate()
  return talk(t, 'Answer what they asked about their GitHub from the items below, briefly, the most pressing first.', lines.join('\n') || 'Nothing waiting on GitHub.')
}

addSkill('accounts', accountsSkill)
