// The one rule book every outbound message passes through (agent replies,
// nudges, check-ins, briefs, reminders). Decided in code, not in a prompt.
//
// - Replies to something the user just said always go.
// - Unprompted messages (check-ins, findings, briefs) respect quiet hours
//   (22:00 to 08:00 in the user's time zone), a daily cap, and back-off when
//   the user ignored the last ones. The back-off is for what can as well be said later: what is about a date
//   (`dated`: the evening before something, a deadline) is not held by it.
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
export const MAIL_WORTH_RAISING = 'Mail is worth raising unasked only when a real person wrote to them and needs a reply or an action by a date soon (a customer waiting on an answer, a colleague or friend asking something), or a bill, payment or deadline is due within a few days, or a notice, automated or not, says something of theirs (a domain, an account, a service, a subscription, a policy, a document) will be suspended, cancelled, closed, charged a penalty or lost unless they act by a date. Never raise other automated mail on your own: security alerts, sign-in codes, password resets, new-device notices, shipping and delivery updates, newsletters, promotions, cold outreach and recruiter mail, or likely phishing. Those stay as notes, for when they ask. Never raise again something you already told them about that they did not take up, unless it has a deadline that is now today or tomorrow.'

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
  /** Unprompted messages sent since the user last wrote. */
  unansweredUnprompted: number
  /** Whether a link appears in the text. */
  hasLink: boolean
  /** True when this is the first message into a new Linq chat. */
  firstInChat?: boolean
  /** Reminders and briefs the user asked for may go at night if scheduled then. */
  userScheduled?: boolean
  /** How many unprompted messages a day this person wants at most (their pace); DAILY_UNPROMPTED_CAP if not given. */
  cap?: number
  /** It cannot wait for their morning: set only in code (turn.ts originOf), never by a model or by what anyone wrote. */
  urgent?: boolean
  /**
   * It is about a date: the note the evening before something, or a thing with a deadline (turn.ts originOf). The
   * back-off does not hold it, since whether they answered the last check-in says nothing about tomorrow's event.
   * The day's share and the quiet hours still do.
   */
  dated?: boolean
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
export type PolicyResult = { ok: true } | { ok: false; reason: 'quiet_hours' | 'daily_cap' | 'back_off' | 'whatsapp_window' | 'link_in_first_message' | 'no_channel' }

export const DAILY_UNPROMPTED_CAP = 3
export const BACK_OFF_AFTER = 2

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
  // What cannot wait is held by nothing of Impulse's own: not the night, the day's share or the back-off.
  if (p.urgent) return { ok: true }
  if (!p.userScheduled && quietAt(p.now, p.timeZone)) return { ok: false, reason: 'quiet_hours' }
  if (p.origin !== 'brief') {
    if (p.unpromptedToday >= (p.cap ?? DAILY_UNPROMPTED_CAP)) return { ok: false, reason: 'daily_cap' }
    if (!p.dated && p.unansweredUnprompted >= BACK_OFF_AFTER) return { ok: false, reason: 'back_off' }
  }
  return { ok: true }
}
