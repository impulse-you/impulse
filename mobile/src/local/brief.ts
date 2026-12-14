// The morning brief, on the phone: written the first time Impulse is opened each day from the person's brief hour
// (8 by default), from what is true then: today's calendar, reminders due today, work under way or waiting for them,
// and mail that needs them when Google is connected. A quiet daily notification at that hour invites them in; its words
// say nothing private, since anyone may see a locked screen. The brief itself is written in the work lane, so a
// message sent meanwhile is answered first.
import { emitLive } from '@/lib/live'
import { notifyAt } from '@/lib/notify'
import { messages, profile, schedules, settings, tasks } from './db/repo'
import type { LocalModel } from './model/types'
import { VOICE } from './engine/prompts'
import { tidy } from './engine/skills'
import { whenLabel } from './engine/when'
import { eventsBetween, eventLine } from './connect/phone'
import { hasGmail, searchMail } from './connect/google'

const DONE = 'brief:day'
const NOTICE = 'brief:notice'
const BRIEF_RULE = 'Write their morning brief as Impulse: a warm good morning with their name, then what today holds and anything that needs them, most pressing first, in a few short lines. Only what is below; never invent. If the day is clear, say so in one line and offer to help plan it.'

const dayOf = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`

/** True when the brief is due: past the brief hour, not yet written today. */
export function briefDue(now: Date, briefHour: number, lastDay: string | undefined): boolean {
  return now.getHours() >= briefHour && now.getHours() < 18 && lastDay !== dayOf(now)
}

/** The brief being written now: a second open meanwhile waits for it rather than writing another. */
let writing: Promise<boolean> | undefined

/**
 * Gathers the day and writes the brief into the chat, once a day. Answers whether it wrote one. The day is marked
 * only once the brief is in the chat, so a failure or a stopped app leaves it to be written at the next open.
 */
export function maybeBrief(model: LocalModel, now = new Date()): Promise<boolean> {
  writing ??= write(model, now).finally(() => {
    writing = undefined
  })
  return writing
}

async function write(model: LocalModel, now: Date): Promise<boolean> {
  const p = await profile.get()
  if (!p || !briefDue(now, p.briefHour, await settings.get(DONE))) return false
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const lines: string[] = []
  const events = await eventsBetween(now, end).catch(() => [])
  if (events.length) lines.push(`Today's calendar:\n${events.slice(0, 10).map((e) => eventLine(e, now)).join('\n')}`)
  const due = (await schedules.active()).filter((s) => s.nextAt && new Date(s.nextAt) < end)
  if (due.length) lines.push(`Reminders today:\n${due.map((s) => `${s.words}, ${whenLabel(new Date(s.nextAt!), now)}`).join('\n')}`)
  const work = (await tasks.list()).filter((t) => t.status === 'running' || t.status === 'waiting_on_user')
  if (work.length) lines.push(`Work:\n${work.map((t) => `${t.title}, ${t.status === 'waiting_on_user' ? `waiting for them: ${t.waitingFor ?? ''}` : 'under way'}`).join('\n')}`)
  if (await hasGmail().catch(() => false)) {
    const mail = await searchMail('is:unread is:important newer_than:1d', 5).catch(() => [])
    if (mail.length) lines.push(`Unread important mail:\n${mail.map((m) => `From ${m.from}. ${m.subject}`).join('\n')}`)
  }
  const prompt = `Their name is ${p.name ?? 'not known yet'}. It is ${now.toDateString()}.\n\n${lines.join('\n\n') || 'Nothing on the calendar, no reminders and no work waiting.'}\n\n${BRIEF_RULE}`
  const text = tidy(await model.ask({ system: VOICE, prompt, maxTokens: 350, temperature: 0.5, lane: 'work' }))
  if (!text) return false
  await messages.add({ sender: 'impulse', text })
  await settings.set(DONE, dayOf(now))
  emitLive({ t: 'thread', id: 'impulse' })
  return true
}

/** Keeps one notification for tomorrow's brief hour: words fit for a locked screen, refreshed each time the app opens. */
export async function scheduleBriefNotice(now = new Date()): Promise<void> {
  const p = await profile.get()
  if (!p) return
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (now.getHours() >= p.briefHour ? 1 : 0), p.briefHour, 0, 0)
  if ((await settings.get(NOTICE)) === next.toISOString()) return
  const id = await notifyAt({ body: 'Good morning. Your brief is ready when you open Impulse.', at: next })
  if (id) await settings.set(NOTICE, next.toISOString())
}
