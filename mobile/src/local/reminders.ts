// Keeping reminders with the phone. Nothing on this phone runs at a reminder's time: the phone's own notifications do,
// so each reminder is handed to them ahead of time. A one-off is handed over once. A repeating one is handed its next
// few times, and topped up whenever Impulse is opened, so it keeps firing for days with the app closed. Phones hold a
// limited number of pending notifications (64 on an iPhone), so all reminders together keep under MOST.
import { nextRun } from '@shared/cron'
import { cancelNotify, notifyAt } from '@/lib/notify'
import { profile, schedules, type Schedule } from './db/repo'

/** The next times a repeating reminder is handed to the phone. */
export const AHEAD = 8
/** The most notifications reminders hold at once, leaving room for the brief and tasks. */
export const MOST = 48

/** The times a reminder is handed over for, from `from` on: its next one, and for a repeating one the few after. */
export function timesFor(s: Pick<Schedule, 'cron' | 'nextAt'>, timeZone: string, room: number): Date[] {
  if (!s.nextAt || room <= 0) return []
  const out = [new Date(s.nextAt)]
  while (s.cron && out.length < Math.min(AHEAD, room)) {
    const n = nextRun(s.cron, timeZone, out[out.length - 1]!)
    if (!n) break
    out.push(n)
  }
  return out
}

/**
 * Moves each reminder past its time on (a one-off is done, a repeating one takes its next time), then hands each to
 * the phone afresh. Safe to call as often as wanted: what a reminder held is cancelled before it is handed over again.
 */
export async function armReminders(now = new Date()): Promise<void> {
  const timeZone = (await profile.get())?.timeZone ?? 'UTC'
  let room = MOST
  for (const s of await schedules.active()) {
    let nextAt = s.nextAt
    if (nextAt && new Date(nextAt) <= now) {
      nextAt = s.cron ? (nextRun(s.cron, timeZone, now)?.toISOString() ?? null) : null
      await schedules.moveOn(s.id, nextAt)
      if (!nextAt) {
        await cancelNotify(s.notification)
        continue
      }
    }
    await cancelNotify(s.notification)
    const ids: string[] = []
    for (const at of timesFor({ cron: s.cron, nextAt }, timeZone, room)) {
      const id = await notifyAt({ body: s.words, at, theirs: true })
      if (id) ids.push(id)
    }
    room -= ids.length
    await schedules.setNotification(s.id, ids.join(',') || null)
  }
}
