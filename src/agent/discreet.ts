// Discretion in what Impulse starts itself. A check-in, the evening note, a planned offer or the news after an
// account is connected can light up a locked screen in front of anyone, so it never names a medical, legal,
// intimate or money matter: "your 4 pm appointment", not "Therapy at 4". The prompt says so; this holds it in code.
//
// Only what Impulse starts is held. A reply to something the person asked, the outcome of work they asked for, a
// follow-up on their own request and a reminder they set in their own words are theirs, and always go. A message
// that is held is handed back to the agent once, to be said again without naming the matter. A second one in the
// same wake is dropped and logged without its words, so the two can never loop.
import type { AgentEvent } from '../db/repo.ts'
import { notForLockScreen } from '../memory/sensitive.ts'
import type { Origin } from './policy.ts'

/**
 * Whether what this wake sends is Impulse speaking first, not answering. `itself` is true when every task the wake
 * reports on was one Impulse began on its own, ahead of a deadline.
 */
export function speaksFirst(evs: Pick<AgentEvent, 'kind'>[], origin: Origin, userScheduled: boolean, itself: boolean): boolean {
  // Anything the person just wrote or answered makes this wake a reply to them.
  if (evs.some((e) => e.kind === 'message' || e.kind === 'answer' || e.kind === 'reset')) return false
  if (origin === 'checkin' || origin === 'finding' || origin === 'brief') return true
  // A reminder they set goes in their own words; one Impulse planned itself (an offer, a birthday) does not.
  if (origin === 'reminder') return !userScheduled
  // Connecting an account is theirs, but what Impulse says about it afterwards is its own choice of words.
  if (origin === 'reply') return evs.some((e) => e.kind === 'connection')
  if (origin === 'task') return itself
  // A nudge follows up on what they asked for, in the words of that request.
  return false
}

/** What a turn keeps for this check. */
export interface Discretion {
  /** This wake is Impulse speaking first (speaksFirst). */
  speaksFirst?: boolean
  /** How many messages this wake has had held so far. */
  held?: number
}

/** What the agent is told when a message it started is held, the one time it may say it again. */
export const heldNote = (why: string) =>
  `Not sent. You started this message yourself, so it may be read on their locked screen by someone else, and it names ${why}. Say it again without naming the matter or quoting their mail ("your 4 pm appointment", "the email from your bank"), and let them ask for the rest.`

/** What the agent is told when a second such message in the same wake is dropped. */
export const DROPPED = 'Not sent, and it will not be: it still names something private. Do not send it again in any words. End your turn.'

/**
 * Undefined when `text` may go. Otherwise the note to hand the agent instead of sending it: the first time a chance
 * to say it again, after that a refusal. Counts on `state`, and logs a drop with its reason, never its words.
 */
export function holdIfPrivate(state: Discretion, text: string, userId: string): string | undefined {
  if (!state.speaksFirst || !text) return undefined
  const why = notForLockScreen(text)
  if (!why) return undefined
  state.held = (state.held ?? 0) + 1
  if (state.held === 1) return heldNote(why)
  console.warn(`[discreet] ${userId.slice(0, 8)}: dropped a message Impulse started itself, which named ${why} after one chance to reword`)
  return DROPPED
}
