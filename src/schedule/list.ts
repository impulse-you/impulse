// Every schedule a person has, in words: what it is, when it next goes off and how often. The agent's
// list_schedules and the data export both read it from here, so what the person reads in their export and what the
// agent tells them never disagree. Settings has no page for them, as Instinct has none: they ask Impulse.
import { schedules, type Schedule } from '../db/repo.ts'
import { describeCron } from './cron.ts'

/** What each kind of schedule is called where a person reads it. */
/** What a reminder for a deadline found in mail is called (kind `anticipate`, from mail). */
export const DEADLINE = 'Deadline'

export const SCHEDULE_KINDS: Record<string, string> = {
  reminder: 'Reminder',
  cron: 'Routine',
  watch: 'Watch',
  follow_up: 'Follow-up',
  brief: 'Brief',
  place: 'Place',
  anticipate: 'Offer',
  // Kept under a member but the group's own (groups.ts): never in their list, only in their export.
  group: 'Group chat time',
  mail: 'Waiting for an email',
  birthday: 'Birthday',
}

/**
 * A reminder the day before a close contact's birthday or anniversary. The year-long read of a Google account once
 * planned these from contacts; nothing plans new ones now. Those still kept are shown as Impulse's own, and go
 * with "Delete imported data".
 */
export const BIRTHDAY = 'birthday'

export interface ScheduleView {
  id: string
  kind: string
  /** The kind in words: "Reminder", "Routine". */
  label: string
  title: string
  /** When and how often, as a sentence: "Every weekday at 07:30. Next Mon 8 Dec at 07:30." */
  detail: string
  next: string | null
  /** Impulse planned it from their habits; nobody asked for it. */
  byImpulse: boolean
}

/** "Mon 8 Dec at 07:30" in the person's time zone. */
export function dayAndTime(d: Date, timeZone: string): string {
  try {
    const day = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' }).format(d).replace(',', '')
    const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d)
    return `${day} at ${time}`
  } catch {
    return d.toISOString()
  }
}

type Row = Pick<Schedule, 'id' | 'kind' | 'title' | 'cron' | 'nextRunAt' | 'payload'>

export function scheduleView(s: Row, timeZone: string): ScheduleView {
  const p = (s.payload ?? {}) as { on?: string; once?: boolean; mail?: { until?: number }; from?: string }
  const next = s.nextRunAt ? dayAndTime(s.nextRunAt, timeZone) : undefined
  let detail: string
  // A place has no time: it goes off when a shared location crosses it.
  if (s.kind === 'place') detail = p.once ? `The next time you ${p.on === 'leave' ? 'leave' : 'arrive'}, once, from the locations you share.` : `Each time you ${p.on === 'leave' ? 'leave' : 'arrive'}, from the locations you share.`
  // A wait for an email has no time either: Gmail is looked at for it every hour until it runs out (mailwait.ts).
  else if (s.kind === 'mail') detail = `Impulse looks for it in your Gmail every hour${p.mail?.until ? ` until ${dayAndTime(new Date(p.mail.until), timeZone)}` : ''}.`
  else if (s.cron) detail = `${describeCron(s.cron) ?? 'Repeats on a set schedule'}.${next ? ` Next ${next}.` : ''}`
  else detail = next ? `Once, ${next}.` : 'Not timed.'
  // A deadline their mail gave (connect/deadlines.ts) is planned the same way but is known from the mail, and it
  // is not an offer: said as what it is.
  const deadline = s.kind === 'anticipate' && p.from === 'mail'
  if (s.kind === 'anticipate') detail += deadline ? ' Impulse planned this from a notice in your mail.' : ' Impulse planned this from your habits.'
  if (s.kind === BIRTHDAY) detail += ' Impulse planned this and asks you first. It never sends wishes by itself.'
  return { id: s.id, kind: s.kind, label: deadline ? DEADLINE : (SCHEDULE_KINDS[s.kind] ?? 'Scheduled'), title: s.title, detail, next: s.nextRunAt?.toISOString() ?? null, byImpulse: s.kind === 'anticipate' || s.kind === BIRTHDAY }
}

/** Every schedule still to go off, soonest first, places last. */
export async function listSchedules(user: { id: string; timeZone: string }): Promise<ScheduleView[]> {
  return (await schedules.all(user.id)).map((s) => scheduleView(s, user.timeZone))
}
