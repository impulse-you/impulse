// Times as people say them ("tomorrow at 7", "every weekday at 9am", "in 20 minutes"), read by code with chrono-node
// (MIT), never by the model: the model only copies the words, so a reminder can never be set for a time it imagined.
import { casual } from 'chrono-node'

export type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly'

/** The next time the words name, after `now`, or undefined when they name none. */
export function timeOf(words: string, now: Date): Date | undefined {
  const r = casual.parse(words, now, { forwardDate: true })[0]
  if (!r) return undefined
  const d = r.start.date()
  // A time alone ("at 7") with no day is the next 7, today or tomorrow.
  if (d.getTime() <= now.getTime() && !r.start.isCertain('day')) return new Date(d.getTime() + 86_400_000)
  return d.getTime() > now.getTime() ? d : undefined
}

/** A repeating time as cron (shared/cron.ts) from its first time. */
export function cronOf(first: Date, repeat: Repeat): string | undefined {
  const m = first.getMinutes()
  const h = first.getHours()
  if (repeat === 'daily') return `${m} ${h} * * *`
  if (repeat === 'weekdays') return `${m} ${h} * * 1-5`
  if (repeat === 'weekly') return `${m} ${h} * * ${first.getDay()}`
  if (repeat === 'monthly') return `${m} ${h} ${first.getDate()} * *`
  return undefined
}

/** How a time is said back: "today at 7 pm", "tomorrow at 9:30 am", "on Friday 12 December at 8 am". */
export function whenLabel(d: Date, now: Date, repeat: Repeat = 'none'): string {
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: d.getMinutes() ? '2-digit' : undefined }).replace(/\s?([AP])M/, (_, x: string) => ` ${x.toLowerCase()}m`)
  if (repeat === 'daily') return `every day at ${time}`
  if (repeat === 'weekdays') return `every weekday at ${time}`
  if (repeat === 'weekly') return `every ${d.toLocaleDateString('en-US', { weekday: 'long' })} at ${time}`
  if (repeat === 'monthly') return `on day ${d.getDate()} of every month at ${time}`
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((day(d) - day(now)) / 86_400_000)
  if (days === 0) return `today at ${time}`
  if (days === 1) return `tomorrow at ${time}`
  return `on ${d.toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long' })} at ${time}`
}
