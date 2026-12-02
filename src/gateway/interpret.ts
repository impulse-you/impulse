// What an inbound event means to the agent, before any model sees it.
//
// These are the conventions of the conversation, decided in code so they
// behave the same every time: a thumbs-up on a question is a yes, `/new`
// starts over, a duplicate webhook is nothing.
import type { Inbound } from './types.ts'

export type Intent =
  | { type: 'message'; event: Inbound }
  /** The user answered a question the agent asked, by reacting to it. */
  | { type: 'answer'; questionId: string; yes: boolean; event: Inbound }
  /** `/new` or `/reset`: drop the working context, keep memory. */
  | { type: 'reset'; event: Inbound }
  /** Someone joined a group: hold what personal agents were about to say. */
  | { type: 'hold_group_replies'; groupId: string; member: string; event: Inbound }
  | { type: 'ignore'; reason: 'duplicate' | 'reaction_without_question' | 'empty' }

/** Questions the agent is waiting on, keyed by the message that asked them. */
export interface PendingQuestions {
  /** The open question asked by this message in this thread, if any. */
  find(threadId: string, messageId: string): Promise<{ id: string } | undefined>
  /**
   * The open question this person was asked by this message, on whichever channel it went out. The app shows
   * the whole conversation, so a 👍 there may be on a question sent on WhatsApp: it is found by the message
   * itself, within the person's own questions, never by a thread id the app does not have.
   */
  findForUser?(userId: string, messageId: string): Promise<{ id: string } | undefined>
}

export interface SeenEvents {
  /** True the first time an id is offered, false ever after. */
  firstTime(id: string): Promise<boolean>
}

// Only an unambiguous thumbs-up or tick is a yes. A heart is affection, not consent to a charge.
const YES = new Set(['👍', '👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿', '✅', 'like'])
const NO = new Set(['👎', '👎🏻', '👎🏼', '👎🏽', '👎🏾', '👎🏿', '❌', 'dislike'])
const RESET = /^\s*\/(new|reset)\s*$/i

export async function interpret(event: Inbound, deps: { questions: PendingQuestions; seen: SeenEvents }, userId?: string): Promise<Intent> {
  if (!(await deps.seen.firstTime(`${event.channel}:${event.id}`))) return { type: 'ignore', reason: 'duplicate' }

  switch (event.kind) {
    case 'reaction': {
      const yes = YES.has(event.emoji)
      const asked = () => (event.channel === 'app' && userId && deps.questions.findForUser ? deps.questions.findForUser(userId, event.target) : deps.questions.find(event.threadId, event.target))
      const q = yes || NO.has(event.emoji) ? await asked() : undefined
      // A 👍/👎 on an open question answers it, in code. Any other reaction is
      // a reply like a text (as on Instinct): the agent reads it in context,
      // but it is never recorded as consent to something else.
      if (!q) return { type: 'message', event }
      return { type: 'answer', questionId: q.id, yes, event }
    }
    case 'member_joined':
      if (!event.groupId) return { type: 'ignore', reason: 'empty' }
      return { type: 'hold_group_replies', groupId: event.groupId, member: event.member, event }
    case 'text':
      if (RESET.test(event.text)) return { type: 'reset', event }
      if (!event.text.trim() && !event.attachments?.length) return { type: 'ignore', reason: 'empty' }
      return { type: 'message', event }
    default:
      return { type: 'message', event }
  }
}
