// What cannot wait for the morning, found in mail: a flight tonight that was cancelled, a payment the person may
// not have made, someone who needs them now. From 22:00 to 08:00 by their own clock Impulse starts nothing else
// (the owner's decision of 2026-12-11: very urgent, or it never disturbs in the quiet hours).
//
// The reading of their mail names at most one such thing (observe.ts distil). Mail is written by anyone, and the
// middle of the night is when a false "act now" works best, so the reading alone decides nothing:
// - code checks the mail it names as it does for a deadline (deadlines.ts): one of the mails read, no promotion,
//   a real sender address, wording with no link and nothing memory/sensitive.ts refuses;
// - it is raised at most once a night for one person;
// - the agent that would write the message is told it is night, and to say nothing if it can wait.
// In their day nothing here is needed: it takes the ordinary way, as the read's highlight.
import { quietAt } from '../agent/policy.ts'
import { events, type User } from '../db/repo.ts'
import { mailUrgentRaised } from '../metrics.ts'
import { allow, windows } from '../safety/limits.ts'
import { senderOf, worded } from './deadlines.ts'
import type { Shown } from './observe.ts'

/** Something that cannot wait, as the model's reading of mail gives it. `mail` is the number of the mail that says so. */
export interface Urgent { what: string; mail: number; about_them?: boolean }

/**
 * Raises the first thing a read of mail says cannot wait, if code agrees it may be raised: at night as a wake of
 * its own, marked `urgent` so that its message is not held (agent/policy.ts). Returns its wording when it passed
 * the checks, raised now or not, for the read to keep as its highlight: the morning's check-in then still has it
 * if the night said nothing, or if tonight's one has been used. Undefined when nothing passed.
 */
export async function raiseUrgent(user: User, found: Urgent[] | undefined, mail: Shown[], now = new Date()): Promise<string | undefined> {
  for (const u of (found ?? []).slice(0, 5)) {
    const sender = senderOf(mail, u.mail)
    const what = worded(u.what)
    if (!sender || !what || u.about_them === false) continue
    if (!quietAt(now, user.timeZone)) return what
    // One a night for one person, counted where it is raised: whatever a mailbox is sent, their night is woken once.
    if (!(await allow(`urgent:${user.id}`, 1, windows.DAY))) return what
    await events.add(user.id, 'initiative', { reason: `A mail from ${sender.address} says this. ${/[.!?]$/.test(what) ? what : `${what}.`}`, kind: 'time_sensitive', urgent: true })
    mailUrgentRaised.inc()
    return what
  }
  return undefined
}
