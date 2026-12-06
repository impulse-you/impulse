// tasks.md: the to-dos Impulse worked on (what was asked, its progress notes, what came of it) and every reminder
// and check-in it scheduled, running or stopped. Lines a task wrote for itself ("[paused at …]", a guide's data)
// are the app's own bookkeeping and are left out; what the person added to a task is kept.
import { asc, desc, eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import type { User } from '../db/repo.ts'
import { ADDED } from '../agent/policy.ts'
import { describeCron } from '../schedule/cron.ts'
import { hideBankCodes } from '../connect/codes.ts'
import { block, inline, type Clock } from './md.ts'

const STATUS: Record<string, string> = {
  running: 'Under way',
  waiting_on_user: 'Waiting for you',
  done: 'Done',
  cancelled: 'Stopped',
  failed: 'Could not be finished',
  interrupted: 'Interrupted',
}

const text = (s: string) => block(hideBankCodes(s))

export async function tasksMd(u: User, c: Clock): Promise<string> {
  const db = orm()
  const [todo, scheds] = await Promise.all([
    db.select().from(t.tasks).where(eq(t.tasks.userId, u.id)).orderBy(desc(t.tasks.createdAt), asc(t.tasks.title)),
    db.select().from(t.schedules).where(eq(t.schedules.userId, u.id)).orderBy(desc(t.schedules.createdAt), asc(t.schedules.title)),
  ])
  // As Instinct's tasks.md: a to-do is its title, then what was asked and each progress note as paragraphs, and
  // the result; a reminder is headed by when it goes off, a line of its state, and what it does.
  const out = ['# To-dos', '']
  if (!todo.length) out.push('Nothing yet.', '')
  for (const k of todo) {
    out.push(`## ${inline(k.title)}`, '')
    if (k.instructions) out.push(text(k.instructions), '')
    for (const l of (k.notes ?? '').split('\n').filter((l) => l.trim() && (!l.startsWith('[') || l.startsWith(ADDED)))) {
      const added = l.slice(ADDED.length).trim()
      out.push(l.startsWith(ADDED) ? `You added this. ${text(added.charAt(0).toUpperCase() + added.slice(1))}` : text(l), '')
    }
    if (k.waitingFor && k.status === 'waiting_on_user') out.push(`Waiting on you for ${inline(hideBankCodes(k.waitingFor))}.`, '')
    if (k.result) out.push(text(k.result), '')
    else if (k.status !== 'running' && k.status !== 'waiting_on_user' && STATUS[k.status]) out.push(`${STATUS[k.status]}.`, '')
    out.push('---', '')
  }

  out.push('# Reminders and check-ins', '')
  if (!scheds.length) out.push('Nothing scheduled.', '')
  for (const s of scheds) {
    const p = (s.payload ?? {}) as { instructions?: unknown; on?: string }
    const when = s.kind === 'place' ? `Each time you ${p.on === 'leave' ? 'leave' : 'arrive at'} ${inline(s.title)}`
      : s.kind === 'mail' ? 'While waiting for an email'
      : s.cron ? twelveHour(describeCron(s.cron) ?? 'Repeats on a set schedule')
      : `Once on ${short(c, s.active ? (s.nextRunAt ?? s.createdAt) : (s.lastRunAt ?? s.nextRunAt ?? s.createdAt))}`
    const fired = s.lastRunAt ? `Last fired ${short(c, s.lastRunAt)}` : ''
    const state = s.active ? fired : !s.cron && s.lastRunAt ? `Finished · ${fired}` : ['Deleted', fired].filter(Boolean).join(' · ')
    out.push(`## ${when}`, '')
    if (state) out.push(`*${state}*`, '')
    const does = typeof p.instructions === 'string' && p.instructions.trim() ? p.instructions : s.title
    out.push(text(does), '', '---', '')
  }
  return out.join('\n').replace(/\n+$/, '\n')
}

/** "Dec 5, 2026 at 7:45 PM", or "at 8 PM" on the hour, as Instinct writes a reminder's time. */
const short = (c: Clock, d: Date) => c.at(d).replace(/:00 (AM|PM)$/, ' $1')

/** A schedule in words with Instinct's 12-hour times and its days spelled out ("Every weekday at 19:15" reads "Every Monday, …, Friday at 7:15 PM"). */
export function twelveHour(words: string): string {
  return words
    .replace(/^Every weekday\b/, 'Every Monday, Tuesday, Wednesday, Thursday and Friday')
    .replace(/\b(\d{2}):(\d{2})\b/g, (_a, h: string, m: string) => {
      const n = Number(h)
      return `${n % 12 || 12}${m === '00' ? '' : `:${m}`} ${n < 12 ? 'AM' : 'PM'}`
    })
}


