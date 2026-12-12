// The one rule book every outbound message passes through (agent replies,
// nudges, check-ins, briefs, reminders). Decided in code, not in a prompt.
//
// - Replies to something the user just said always go.
// - Unprompted messages (check-ins, findings, briefs) respect quiet hours
//   (22:00 to 08:00 in the user's time zone). There is no back-off for check-ins that went
//   unanswered (the owner's decision of 2026-12-11): most need no answer, so not replying is not ignoring, and
//   the product being matched has no such pause. A matter that does wait on them is followed up once and then
//   let go by its own rules (worker.ts sendNudges and letGo).
// - Nor is there a share of the day (the same decision): a count does not know what matters, and held a deadline
//   behind lighter things. MOST_CHECKINS_A_DAY is a ceiling against a fault, not a throttle.
// - The one exception is what cannot wait for the morning (`urgent`): a wake that code marked so, from a mail
//   that says something is lost by then (connect/urgent.ts). The owner's decision of 2026-12-11: very urgent, or
//   Impulse never disturbs in the quiet hours. What the person asked for themselves (a reply, their own reminder,
//   the outcome of their work) is not Impulse starting anything, and is not held.
// - WhatsApp allows free-form messages only within 24 hours of the user's last
//   message; beyond it a message needs an approved template (blocked today).
// - Linq: no links in the first message of a new chat.

/**
 * When an email is worth messaging the person about without being asked. The same bar Instinct states to its
 * users: a real person who needs a reply or action from them soon, or money or a deadline due soon. Everything
 * else in an inbox stays quiet, kept as an observation for when they ask.
 */
export const MAIL_WORTH_RAISING = 'Mail is worth raising unasked only when a real person wrote to them and needs a reply or an action by a date soon (a customer waiting on an answer, a colleague or friend asking something), or a bill, payment or deadline is due within a few days, or a notice, automated or not, says something of theirs (a domain, an account, a service, a subscription, a policy, a document) will be suspended, cancelled, closed, charged a penalty or lost unless they act by a date. Never raise other automated mail on your own: security alerts, sign-in codes, password resets, new-device notices, shipping and delivery updates, newsletters, promotions, cold outreach and recruiter mail, or likely phishing. Those stay as notes, for when they ask. Never raise again something you already told them about that they did not take up, unless it has a deadline that is now today or tomorrow: then once the day before and once on the day itself, never twice on one day, and never after.'

/**
 * What makes a mail likely phishing, wherever one is judged: the reading of their mail (connect/observe.ts), and the
 * agent when they ask whether a mail is real. The reading used to be told it is "a sender that is not the service it
 * claims to be", which is true of every company that sends through a platform it uses. An employer's sign-in code,
 * sent from its hiring platform's address, was noted as phishing on that alone, and the person was warned off a code
 * they had just asked for (2026-12-11).
 */
export const LIKELY_PHISHING = "A mail is likely phishing only when it asks them for something that could hurt them (a password, a code, card or bank details, a payment, a file to open, details to enter at a link) and its sender's address imitates the service it names or is plainly not a company's (a misspelt or look-alike name, a free mail address). A sender on another company's address is no sign of it by itself: companies send through the platforms they use for hiring, billing, support and mail. A mail that only gives them a code, or only tells them something (an application received or turned down, a receipt), asks for nothing and is never phishing."

/** Added to a task the assistant started by itself, ahead of a deadline. The task worker and the monitor read it. */
/** How something the person added to work already under way is written into that task's notes. */
export const ADDED = '[the person added]'
/** The changes recorded in a task's notes, oldest first. */
export const addedIn = (notes: string | null | undefined): string[] => (notes ?? '').split('\n').filter((l) => l.startsWith(ADDED)).map((l) => l.slice(ADDED.length).trim())

export const ON_ITS_OWN = '[Started by the assistant on its own, ahead of a deadline. The person has not asked for this yet.]'

/**
 * What the task worker is told on such a task, and only on such a task. It used to be in the worker's
 * standing instructions, where it made ordinary tasks stop and ask about things the person had already said.
 */
export const ON_ITS_OWN_RULES = 'Do only this job, with what is already on file. If anything it needs is missing or unclear, if it would cost money, or if there is a choice only they can make, stop and ask_person instead of guessing. In your report say exactly what you filled in and submitted, and where they can see or change it.'

export type Origin = 'reply' | 'task' | 'nudge' | 'reminder' | 'brief' | 'checkin' | 'finding'

export interface PolicyInput {
  origin: Origin
  channel: string
  now: Date
  timeZone: string
  lastUserMsgAt: Date | null
  /** Unprompted messages already sent today (user's local day). */
  unpromptedToday: number
  /** Whether a link appears in the text. */
  hasLink: boolean
  /** True when this is the first message into a new Linq chat. */
  firstInChat?: boolean
  /** Reminders and briefs the user asked for may go at night if scheduled then. */
  userScheduled?: boolean
  /** It cannot wait for their morning: set only in code (turn.ts originOf), never by a model or by what anyone wrote. */
  urgent?: boolean
}

/**
 * The quiet hours, by the person's own clock: from 22:00 until 08:00. Said once here, for the send below, for the
 * reminders held until morning (db/repo.ts AWAKE), for what cannot wait (connect/urgent.ts) and for the owner's
 * alerts (safety/alerts.ts). The check-in pass keeps a shorter day of its own (09:00 to 20:59, worker.ts), and a
 * planned offer an earlier evening (memory/patterns.ts nextMorning): both lie inside these hours' day.
 */
export const QUIET_FROM = 22
export const QUIET_UNTIL = 8
export const quietAt = (now: Date, timeZone: string): boolean => {
  const h = localHour(now, timeZone)
  return h >= QUIET_FROM || h < QUIET_UNTIL
}

/** `no_channel` is never decided here: sendToUser gives it when the person has no app it can reach them on. */
export type PolicyResult = { ok: true } | { ok: false; reason: 'quiet_hours' | 'daily_cap' | 'whatsapp_window' | 'link_in_first_message' | 'no_channel' }

/**
 * The most check-ins Impulse starts with one person in a day, by their own day. A ceiling against a fault (a pass
 * that keeps choosing the same person, a model that finds everything worth saying), not a share to be used up: an
 * ordinary day has at most four (one each quiet spell of the day and one in the evening), and the product being
 * matched sent five in a day. It is the same at every pace, since a pace chooses which kinds are raised and never
 * how many: someone who asked for only what is urgent is told every urgent thing. Reaching it is told to the
 * people who run Impulse (worker.ts), because it should not happen.
 */
export const MOST_CHECKINS_A_DAY = 8

export function localHour(now: Date, timeZone: string): number {
  try {
    return Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(now))
  } catch {
    return now.getUTCHours()
  }
}

export function localDay(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  } catch {
    return now.toISOString().slice(0, 10)
  }
}

export function mayDeliver(p: PolicyInput): PolicyResult {
  if (p.channel === 'imessage' && p.firstInChat && p.hasLink) return { ok: false, reason: 'link_in_first_message' }
  const unprompted = p.origin === 'checkin' || p.origin === 'finding' || p.origin === 'brief'
  if (p.channel === 'whatsapp') {
    const sinceUser = p.lastUserMsgAt ? p.now.getTime() - p.lastUserMsgAt.getTime() : Infinity
    if (sinceUser > 24 * 3600_000) return { ok: false, reason: 'whatsapp_window' }
  }
  if (!unprompted) return { ok: true }
  // What cannot wait is held by nothing of Impulse's own: not the night, and not the day's ceiling.
  if (p.urgent) return { ok: true }
  if (!p.userScheduled && quietAt(p.now, p.timeZone)) return { ok: false, reason: 'quiet_hours' }
  if (p.origin !== 'brief' && p.unpromptedToday >= MOST_CHECKINS_A_DAY) return { ok: false, reason: 'daily_cap' }
  return { ok: true }
}
