// What is ahead of a person and what Impulse already made for it, as one short block: the calendar for the next
// hours (each event with its id, so a doc made for it can name it), and the docs made this week with their links.
// The check-in's decision (worker.ts), every wake's context (context.ts) and the morning brief read the same lines,
// so what one of them knows the others know too.
import type { User } from '../db/repo.ts'
import { pages } from '../pages/pages.ts'
import { pageLink } from '../web/hosts.ts'
import type { CalEvent } from '../connect/calsync.ts'

/**
 * The calendar from now to `hours` ahead, from the copy Google pushes to: these lines are read on every wake and check,
 * so they never ask Google itself (connect/calsync.ts copyOnly). Empty with no live copy.
 */
export async function eventsAhead(user: Pick<User, 'id' | 'timeZone'>, now: Date, hours: number, max = 20): Promise<CalEvent[]> {
  const { connected } = await import('../connect/oauth.ts')
  if (!(await connected(user.id, 'google').catch(() => false))) return []
  const { upcomingEvents } = await import('../connect/calsync.ts')
  return upcomingEvents(user.id, now, new Date(now.getTime() + hours * 3600_000), { max, timeZone: user.timeZone, now, copyOnly: true }).catch(() => [])
}

export const eventLine = (e: CalEvent) => `- ${e.start}: ${e.title}${e.location ? ` @ ${e.location}` : ''}${e.repeats ? ' (repeats)' : ''}${e.id ? ` [event ${e.id}]` : ''}`

/** The two parts as lines: what is on the calendar ahead, and the docs already made with what each is for. */
export async function todayLines(user: Pick<User, 'id' | 'timeZone'>, now: Date, hours = 36): Promise<{ calendar: string[]; docs: string[]; events: CalEvent[] }> {
  const [events, docs] = await Promise.all([eventsAhead(user, now, hours), pages.recentDocs(user.id).catch(() => [])])
  return {
    events,
    calendar: events.map(eventLine),
    docs: docs.map((d) => `- "${d.title}" ${pageLink({ id: d.id, title: d.title, madeUnasked: d.madeUnasked })}${d.sourceRef ? ` (for event ${d.sourceRef})` : ''}`),
  }
}
