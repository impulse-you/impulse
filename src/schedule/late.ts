// A set time that fires late (a backlog, a copy that was down, a group out of turns for the day) must not be
// spoken of as on time: "your train leaves now" an hour after it left is worse than saying sorry.

/** How late a set time may come and still be treated as on time. */
export const LATE_AFTER_MS = 5 * 60_000

const span = (ms: number) => {
  const m = Math.round(ms / 60_000)
  if (m < 90) return `${m} minutes`
  const h = Math.round(m / 60)
  return h < 36 ? `${h} hours` : `${Math.round(h / 24)} days`
}

/**
 * A line for the agent when a set time was due at `dueAt` and is only being acted on at `now`: empty when it is
 * on time (or the due time is not known), otherwise how late it is and that it should say so.
 */
export function lateLine(dueAt: string | Date | undefined | null, now = new Date()): string {
  const due = dueAt ? new Date(dueAt).getTime() : NaN
  if (!Number.isFinite(due) || now.getTime() - due <= LATE_AFTER_MS) return ''
  return ` This comes late: it was due ${span(now.getTime() - due)} ago. If you tell them about it, say so in a few words ("Sorry, this is late"), and if the moment has passed, say what can still be done.`
}
