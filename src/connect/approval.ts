// The ask before an email goes out as the person: the email itself is shown to them, from the very fields that
// will be sent, and their yes is recorded for exactly that email (consent.ts). gmail_send and outlook_send then
// send it, once.
import type { Tool } from '../agent/claude.ts'
import { accountsOf, currentAccount } from './oauth.ts'
import { draftEmail, findDraft, readMail } from './google.ts'
import { askYes, emailAsk, emailOf, hashOf, sameWords, type Email, type Where } from './consent.ts'

export function emailApprovalTool(userId: string, at: Where, via: Array<Email['via']>): Tool {
  const sends = via.map((v) => `${v}_send`).join(' or ')
  return {
    name: 'request_email_approval',
    description: `Show the person an email you would send as them, from their ${via.join(' or ')}, and ask for their yes. Nothing is sent. It shows them who it goes to, the subject and the words, so do not write the email out in a message yourself. Once they say yes (👍 on it, or in words, which you record with record_answer), send it with ${sends} and the approval id. Any change to the email needs a new yes. For a Gmail draft give draft_id; otherwise to, subject and body, and reply_to_id (the email's id) to answer an email in its own thread.`,
    input_schema: {
      type: 'object',
      properties: {
        via: { type: 'string', enum: via },
        account: { type: 'string', description: 'Which connected Google account it goes from (its email). Leave out for the main one.' },
        to: { type: 'string' }, cc: { type: 'string' }, bcc: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' },
        reply_to_id: { type: 'string' }, draft_id: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(i) {
      const v = (i.via ?? via[0]) as Email['via']
      if (!via.includes(v)) return `Their ${v} is not connected.`
      if (v === 'outlook' && (i.draft_id || i.reply_to_id)) return 'From Outlook only a new email can be sent: give to, subject and body.'
      // The mailbox it goes from is part of what they say yes to: "the main one" is named, in case that changes.
      const accounts = v === 'gmail' ? await accountsOf(userId, 'google') : []
      const named = String(i.account ?? '').trim().toLowerCase()
      if (named && !accounts.includes(named)) return `Not shown: ${named} is not one of their connected Google accounts (${accounts.join(', ')}).`
      const account = v === 'gmail' ? named || accounts[0] || '' : ''
      let email: Email
      let thread: string | undefined
      try {
        email = await currentAccount.run(account || undefined, async () => {
          if (v === 'gmail' && i.draft_id) return draftEmail(userId, String(i.draft_id), account)
          if (!i.to || !i.subject || !i.body) throw new Error('Give to, subject and body, or a draft_id.')
          const orig = v === 'gmail' && i.reply_to_id ? await readMail(userId, String(i.reply_to_id)) : undefined
          if (orig) thread = orig.subject
          const e = emailOf({ via: v, account, to: i.to, cc: i.cc, bcc: i.bcc, subject: i.subject, body: i.body, thread: orig?.threadId, inReplyTo: orig?.messageId })
          // "Send that draft" often comes a message after the draft was made, when its id is no longer at hand.
          // The same email already in Drafts is sent from there, so no copy is left behind.
          const found = v === 'gmail' && !orig && e.to.length === 1 ? await findDraft(userId, e.to[0]!, e.subject).catch(() => undefined) : undefined
          const draft = found ? await draftEmail(userId, found, account).catch(() => undefined) : undefined
          return draft && sameWords(draft, e) ? draft : e
        })
      } catch (err) {
        return `Not shown: ${String((err as Error)?.message ?? err).slice(0, 300)}`
      }
      if (!email.to.length) return 'Not shown: give at least one address to send it to.'
      const summary = `the email to ${email.to.join(', ')}, "${email.subject}"`
      const r = await askYes(userId, { text: emailAsk(email, thread), kind: 'email', summary, meta: { email, hash: hashOf(email) } }, at)
      if ('blocked' in r) return `Not shown to them (${r.blocked}), so nothing can be sent.`
      if (at.taskId) return `Shown to them for a yes (approval ${r.id}). Nothing is sent yet. Stop now: you are resumed with their answer.`
      return `Shown to them for a yes (approval ${r.id}). Nothing is sent yet. Once they say yes, send it with ${v}_send and approval_id ${r.id}. Don't write the email out again. End your turn now.`
    },
  }
}
