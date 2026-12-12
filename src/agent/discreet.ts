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
export function speaksFirst(evs: Array<{ kind: AgentEvent['kind']; payload?: unknown }>, origin: Origin, userScheduled: boolean, itself: boolean): boolean {
  // Anything the person just wrote or answered makes this wake a reply to them.
  if (evs.some((e) => e.kind === 'message' || e.kind === 'answer' || e.kind === 'reset')) return false
  if (origin === 'checkin' || origin === 'finding' || origin === 'brief') return true
  // A reminder they set goes in their own words; one Impulse planned itself (an offer, a birthday, a note on when
  // to leave for a booking) does not, even when it may go at night.
  if (origin === 'reminder') return !userScheduled || evs.some((e) => e.kind === 'timer' && !!(e.payload as { planned?: boolean } | null)?.planned)
  // Connecting an account is theirs, but what Impulse says about it afterwards is its own choice of words. So is
  // the welcome after they first open the Android app, which names something from the conversation.
  if (origin === 'reply') return evs.some((e) => e.kind === 'connection' || e.kind === 'app_joined')
  if (origin === 'task') return itself
  // A nudge follows up on what they asked for, in the words of that request.
  return false
}

/** What a turn keeps for this check. */
export interface Discretion {
  /** This wake is Impulse speaking first (speaksFirst). */
  speaksFirst?: boolean
  /**
   * The person asked for this message to come (a brief they set), so it is never dropped: reworded once if it names
   * a private matter, then sent as it is.
   */
  requested?: boolean
  /** How many messages this wake has had held so far. */
  held?: number
  /** A message was handed back in the step now running, so the agent has not yet read why (stepEnds). */
  heldNow?: boolean
}

/** What the agent is told when a message it started is held, the one time it may say it again. */
export const heldNote = (why: string, word?: string) =>
  `Not sent. You started this message yourself, so it may be read on their locked screen by someone else, and it names ${why}${word ? ` ("${word}")` : ''}. Say it again without naming the matter or quoting their mail ("your 4 pm appointment", "the email from your bank"), and let them ask for the rest.`

/** What end_turn answers in the step that held a message: the wake goes on, so the agent can say it again. */
export const NOT_ENDED = 'Not ended yet. A message in this step was not sent: read its result, say it again as that tells you, then end your turn.'

/** What the agent is told when a second such message in the same wake is dropped. */
export const DROPPED = 'Not sent, and it will not be: it still names something private. Do not send it again in any words. End your turn.'

/**
 * Undefined when `text` may go. Otherwise the note to hand the agent instead of sending it: the first time a chance
 * to say it again, after that a refusal. Counts on `state`, and logs a drop with its reason, never its words.
 */
export function holdIfPrivate(state: Discretion, text: string, userId: string): string | undefined {
  if (!state.speaksFirst || !text) return undefined
  const found = notForLockScreen(text)
  if (!found) return undefined
  state.held = (state.held ?? 0) + 1
  // The word goes back to the agent, which wrote it; the log keeps only the kind of matter.
  if (state.held === 1) {
    state.heldNow = true
    return heldNote(found.why, found.word)
  }
  if (state.requested) return undefined
  console.warn(`[discreet] ${userId.slice(0, 8)}: dropped a message Impulse started itself, which named ${found.why} after one chance to reword`)
  return DROPPED
}

/**
 * Whether the wake ends as a step closes (the agent loop asks once, after the step's tool calls). The agent usually
 * ends its turn in the same step as its message, so a message held there was never said again: the wake ended before
 * the agent could read why, with nothing sent. A deadline's only reminder was used up in silence that way
 * (2026-12-10): the mail said "overdue charges may apply", the reminder repeated it, and "overdue" names a money
 * trouble. So a step in which a message was handed back never ends the wake, whatever else the step did. The mark is
 * set once in a wake (the first held message) and used up here, so this adds one step at most and cannot loop.
 */
export function stepEnds(state: Discretion & { ended: boolean }): boolean {
  if (!state.heldNow) return state.ended
  state.heldNow = false
  state.ended = false
  return false
}
