// about-you.md (the profile Impulse keeps of the person, and what their trusted people's Impulses may ask for) and
// the timeline of their days (timeline/YYYY-MM.md). Prose, so text; the notes Impulse remembers are a table
// (tables.ts memory.csv).
import { and, desc, eq, inArray } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { memory } from '../db/repo.ts'
import { block, inline, type Clock } from './md.ts'

type Note = Awaited<ReturnType<typeof memory.all>>[number]

/**
 * The profile Impulse writes of the person (memory/profile.ts) under "Your life", and what their trusted people's
 * Impulses may ask for, under Instinct's two headings.
 */
export async function aboutYouMd(userId: string, notes: Note[], w: (s: string) => string = (s) => s): Promise<string> {
  const profile = notes.find((n) => n.kind === 'profile')
  const out = ['# What Impulse knows about you', '', '## Your life', '']
  out.push(profile ? block(w(profile.text)) : 'Impulse has not written a profile of you yet. It writes one after you have used it for a day or so.')
  out.push('', '## What trusted people can ask for', '')
  const grants = await orm().select({ to: t.connections.toUserId, grant: t.connections.grantText }).from(t.connections)
    .where(and(eq(t.connections.fromUserId, userId), eq(t.connections.status, 'active')))
  const ids = grants.map((g) => g.to).filter((x): x is string => !!x)
  const names = new Map((ids.length ? await orm().select({ id: t.users.id, name: t.users.name }).from(t.users).where(inArray(t.users.id, ids)) : []).map((r) => [r.id, r.name]))
  if (!grants.length) out.push('No trusted people are connected yet.')
  for (const g of grants) out.push(`- ${inline(names.get(g.to ?? '') ?? 'Someone')} · ${g.grant ? inline(g.grant) : 'nothing set yet, so only what Impulse shares by default when you plan something together'}`)
  return out.join('\n') + '\n'
}

/** The timeline, one file a month, newest first inside each, as Instinct's. Nothing until a day is written. */
export async function timelineMd(userId: string, c: Clock, w: (s: string) => string = (s) => s): Promise<Map<string, string>> {
  const rows = await orm().select({ day: t.days.day, text: t.days.text }).from(t.days).where(and(eq(t.days.userId, userId))).orderBy(desc(t.days.day))
  const files = new Map<string, string[]>()
  for (const r of rows) {
    const month = r.day.slice(0, 7)
    const lines = files.get(month) ?? [`# Impulse's timeline for ${new Date(`${month}-15T12:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`, '', 'The summaries Impulse wrote of your days, newest first.', '']
    lines.push(`## ${c.longDay(r.day)}`, '', block(w(r.text)), '')
    files.set(month, lines)
  }
  return new Map([...files].map(([m, l]) => [m, l.join('\n').replace(/\n+$/, '\n')]))
}
