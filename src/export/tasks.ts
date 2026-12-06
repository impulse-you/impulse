// tasks.md: the to-dos Impulse worked on (what was asked, its progress notes, what came of it) and every reminder
// and check-in it scheduled, running or stopped. Lines a task wrote for itself ("[paused at …]", a guide's data)
// are the app's own bookkeeping and are left out; what the person added to a task is kept.
import { desc, eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import type { User } from '../db/repo.ts'
import { ADDED } from '../agent/policy.ts'
import { SCHEDULE_KINDS, scheduleView } from '../schedule/list.ts'
import { describeCron } from '../schedule/cron.ts'
import { hideBankCodes } from '../connect/codes.ts'
import { block, inline, type Clock } from './md.ts'
import { CHANNEL_WORDS } from './conversation.ts'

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
    db.select().from(t.tasks).where(eq(t.tasks.userId, u.id)).orderBy(desc(t.tasks.createdAt)),
    db.select().from(t.schedules).where(eq(t.schedules.userId, u.id)).orderBy(desc(t.schedules.createdAt)),
  ])
  const out = ['# To-dos', '']
  if (!todo.length) out.push('Nothing yet.', '')
  for (const k of todo) {
    out.push(`## ${inline(k.title)}`, '', `*${STATUS[k.status] ?? inline(k.status)} · started ${c.at(k.createdAt)}${k.channel ? ` on ${CHANNEL_WORDS[k.channel] ?? inline(k.channel)}` : ''}*`, '')
    if (k.instructions) out.push('**What was asked**', '', text(k.instructions), '')
    const notes = (k.notes ?? '').split('\n').filter((l) => l.trim() && (!l.startsWith('[') || l.startsWith(ADDED)))
    if (notes.length) {
      out.push('**Progress**', '')
      for (const l of notes) out.push(l.startsWith(ADDED) ? `- You added this · ${text(l.slice(ADDED.length).trim())}` : `- ${text(l)}`)
      out.push('')
    }
    if (k.waitingFor && k.status === 'waiting_on_user') out.push(`**Waiting for** ${inline(hideBankCodes(k.waitingFor))}`, '')
    if (k.result) out.push('**Result**', '', text(k.result), '')
    out.push('---', '')
  }

  out.push('# Reminders and check-ins', '')
  if (!scheds.length) out.push('Nothing scheduled.', '')
  for (const s of scheds) {
    const label = SCHEDULE_KINDS[s.kind] ?? 'Scheduled'
    const when = s.active
      ? scheduleView(s, u.timeZone).detail
      : s.cron ? `${describeCron(s.cron) ?? 'Repeated on a set schedule'}.` : s.nextRunAt ? `Once, on ${c.at(s.nextRunAt)}.` : ''
    const state = [s.active ? 'Running' : 'Stopped or done', s.lastRunAt ? `last went off ${c.at(s.lastRunAt)}` : '', `made ${c.at(s.createdAt)}`].filter(Boolean).join(' · ')
    out.push(`## ${inline(s.title)}`, '', `*${label} · ${state}*`, '')
    if (when) out.push(inline(when), '')
    const does = (s.payload as { instructions?: unknown } | null)?.instructions
    if (typeof does === 'string' && does.trim()) out.push(text(does), '')
    out.push('---', '')
  }
  return out.join('\n')
}

