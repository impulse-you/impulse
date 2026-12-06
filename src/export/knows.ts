// what-impulse-knows/: the profile Impulse keeps of the person (about-you.md), every note it remembers (memory.md)
// and the timeline of their days (timeline/YYYY-MM.md), each laid out as Instinct lays out its own.
//
// memory.md is one title, then one "## " entry after another, newest first, each ending "Last updated <day>" and a
// rule. An entry is a person or thing: notes from chat, contacts and mail about the same person are one entry,
// found by kind and a subject with case, punctuation and any "(wife)" set aside. What Instinct has no place of its
// own for (house rules, preferences, habits, how they deal with Impulse, how-tos, forgotten habits, observations)
// is an entry each in the same list, not a section of its own. A fact says how Impulse came to know it in brackets
// after it, and a fact that names a person of another entry links to it, "(see [[slug]])", as Instinct does.
import { and, desc, eq, inArray } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { memory } from '../db/repo.ts'
import { fromWords } from '../memory/source.ts'
import { block, inline, slug, type Clock } from './md.ts'

type Note = Awaited<ReturnType<typeof memory.all>>[number]

/**
 * The profile Impulse writes of the person (memory/profile.ts) under "Your life", and what their trusted people's
 * Impulses may ask for, under Instinct's two headings.
 */
export async function aboutYouMd(userId: string, notes: Note[]): Promise<string> {
  const profile = notes.find((n) => n.kind === 'profile')
  const out = ['# What Impulse knows about you', '', '## Your life', '']
  out.push(profile ? block(profile.text) : 'Impulse has not written a profile of you yet. It writes one after you have used it for a day or so.')
  out.push('', '## What trusted people can ask for', '')
  const grants = await orm().select({ to: t.connections.toUserId, grant: t.connections.grantText }).from(t.connections)
    .where(and(eq(t.connections.fromUserId, userId), eq(t.connections.status, 'active')))
  const ids = grants.map((g) => g.to).filter((x): x is string => !!x)
  const names = new Map((ids.length ? await orm().select({ id: t.users.id, name: t.users.name }).from(t.users).where(inArray(t.users.id, ids)) : []).map((r) => [r.id, r.name]))
  if (!grants.length) out.push('No trusted people are connected yet.')
  for (const g of grants) out.push(`- ${inline(names.get(g.to ?? '') ?? 'Someone')} · ${g.grant ? inline(g.grant) : 'nothing set yet, so only what Impulse shares by default when you plan something together'}`)
  return out.join('\n') + '\n'
}

const BASIS_WORDS: Record<string, string> = { said: 'in your words', inferred: 'inferred', unconfirmed: 'unconfirmed' }

/**
 * One fact as a bullet, with how Impulse came to know it in brackets: its basis where set, where it came from
 * unless that was chat, and `after` (a date) when given. `title` puts the note's subject first ("Flights: …"), for
 * the entries that gather one kind of note. `see` adds the links to the people it names.
 */
function fact(n: Note, o: { after?: string; title?: boolean; see?: string[] } = {}): string {
  const from = fromWords(n.source, n)
  const how = [n.basis ? BASIS_WORDS[n.basis] : undefined, from === 'you or Impulse in chat' ? undefined : from, o.after].filter(Boolean).join(', ')
  const subject = n.subject?.trim() ?? ''
  const head = o.title && subject ? `${inline(subject.charAt(0).toUpperCase() + subject.slice(1))} · ` : ''
  const see = o.see?.length ? ` (see ${o.see.map((x) => `[[${x}]]`).join(', ')})` : ''
  return `- ${head}${block(n.text).replace(/\n/g, '\n  ')}${how ? ` (${how})` : ''}${see}`
}

/** Kinds that are not about a person or thing, each gathered into one entry of the list. */
const KIND_ENTRIES: Array<{ kind: string; title: string }> = [
  { kind: 'rule', title: 'House rules' },
  { kind: 'preference', title: 'Preferences' },
  { kind: 'pattern', title: 'Habits' },
  { kind: 'procedure', title: 'How you like things done' },
  { kind: 'style', title: 'How you deal with Impulse' },
  { kind: 'howto', title: 'How Impulse gets around websites' },
  { kind: 'observation', title: 'Observations' },
]
/** Not notes of memory.md: the profile is about-you.md, and a summary of an old read is never shown. */
const NOT_ENTRIES = new Set(['profile', 'summary', ...KIND_ENTRIES.map((k) => k.kind)])
const KIND_WORDS: Record<string, string> = { fact: 'About you', goal: 'Goals', timeline: 'Dates', said_once: 'Said once' }

/** A subject as a key: "Priya (wife)", "priya" and "PRIYA." are one. */
const keyOf = (s: string) => s.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

interface Entry {
  title: string
  kind: string
  slug: string
  updated: Date
  lines: (see: (n: Note) => string[]) => string[]
  notes: Note[]
}

export async function memoryMd(userId: string, notes: Note[], c: Clock): Promise<string> {
  // Entries about a person or thing, by kind and subject. A note with no subject goes in one entry for its kind.
  const bySubject = new Map<string, { title: string; kind: string; notes: Note[] }>()
  for (const n of notes) {
    if (NOT_ENTRIES.has(n.kind)) continue
    const subject = n.subject?.trim()
    const id = `${n.kind}\u0001${subject ? keyOf(subject) || subject.toLowerCase() : ''}`
    const e = bySubject.get(id) ?? { title: subject || KIND_WORDS[n.kind] || n.kind.replace(/_/g, ' '), kind: n.kind, notes: [] }
    // The longest way the subject was written names the entry ("Priya (wife)" over "priya").
    if (subject && subject.length > e.title.length) e.title = subject
    e.notes.push(n)
    bySubject.set(id, e)
  }
  const latest = (ns: Array<{ updatedAt: Date }>) => ns.reduce((m, n) => (n.updatedAt > m ? n.updatedAt : m), new Date(0))
  const entries: Entry[] = [...bySubject.values()].map((e) => ({ ...e, slug: '', updated: latest(e.notes), lines: (see) => e.notes.map((n) => fact(n, { see: see(n) })) }))
  for (const k of KIND_ENTRIES) {
    const these = notes.filter((n) => n.kind === k.kind)
    if (!these.length) continue
    // A habit's subject is a key for the code ("sunday-milk"), and an observation's names the account it came
    // from: neither is a word for the person.
    const titled = k.kind !== 'pattern' && k.kind !== 'observation'
    entries.push({ title: k.title, kind: k.kind, slug: '', notes: these, updated: latest(these), lines: (see) => these.map((n) => fact(n, { title: titled, see: see(n), ...(k.kind === 'observation' ? { after: c.day(n.updatedAt) } : {}) })) })
  }
  const forgotten = await memory.forgottenHabits(userId)
  if (forgotten.length) entries.push({ title: 'Habits you asked Impulse to forget', kind: 'forgotten', slug: '', notes: [], updated: forgotten.reduce((m, f) => (f.at > m ? f.at : m), new Date(0)), lines: () => forgotten.map((f) => `- ${inline(f.text)} (forgotten ${c.day(f.at)}, kept only so Impulse does not learn it again)`) })

  // Newest first; entries changed in the same moment by title, so the same notes always give the same file.
  entries.sort((a, b) => b.updated.getTime() - a.updated.getTime() || a.title.localeCompare(b.title))
  const taken = new Set<string>()
  for (const e of entries) {
    let s = slug(e.title)
    for (let i = 2; taken.has(s); i++) s = `${slug(e.title)}-${i}`
    taken.add(s)
    e.slug = s
  }
  // Names worth linking: people only, by their whole name (three letters or more), so a common word in a note
  // ("home insurance") never links to an entry that happens to be called "home".
  const people = entries.filter((e) => e.kind === 'person' && keyOf(e.title).length >= 3).map((e) => ({ slug: e.slug, re: new RegExp(`(^|[^\\p{L}\\p{N}])${keyOf(e.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[^\\p{L}\\p{N}]+')}($|[^\\p{L}\\p{N}])`, 'iu') }))

  const out = ['# What Impulse remembers', '', 'The notes Impulse keeps about you, newest first.', '']
  if (!entries.length) out.push('Nothing yet.', '')
  for (const e of entries) {
    const see = (n: Note) => people.filter((x) => x.slug !== e.slug && x.re.test(n.text)).map((x) => x.slug)
    // A subject is written as it was said ("projects"); a heading starts with a capital.
    out.push(`## ${inline(e.title.charAt(0).toUpperCase() + e.title.slice(1))}`, '', ...e.lines(see), '', `Last updated ${c.day(e.updated)}`, '', '---', '')
  }
  return out.join('\n').replace(/\n+$/, '\n')
}

/** The timeline, one file a month, newest first inside each, as Instinct's. Nothing until a day is written. */
export async function timelineMd(userId: string, c: Clock): Promise<Map<string, string>> {
  const rows = await orm().select({ day: t.days.day, text: t.days.text }).from(t.days).where(and(eq(t.days.userId, userId))).orderBy(desc(t.days.day))
  const files = new Map<string, string[]>()
  for (const r of rows) {
    const month = r.day.slice(0, 7)
    const lines = files.get(month) ?? [`# Impulse's timeline for ${new Date(`${month}-15T12:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`, '', 'The summaries Impulse wrote of your days, newest first.', '']
    lines.push(`## ${c.longDay(r.day)}`, '', block(r.text), '')
    files.set(month, lines)
  }
  return new Map([...files].map(([m, l]) => [m, l.join('\n').replace(/\n+$/, '\n')]))
}
