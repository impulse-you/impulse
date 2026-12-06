// what-impulse-knows/: the profile Impulse keeps of the person (about-you.md), every note it remembers (memory.md)
// and the timeline of their days (timeline/YYYY-MM.md).
//
// memory.md holds one entry for each person or thing, as Instinct's does: notes that came from chat, contacts and
// sent mail about the same person are one entry, found by kind and a subject with case, punctuation and any
// "(wife)" set aside. Each fact shows how Impulse came to know it and where it came from. An entry whose notes
// name another entry links to it. The kinds that are not about a person or thing (house rules, habits,
// preferences, how Impulse deals with them, how-tos, habits they had it forget, observations) each have a part.
import { and, desc, eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { memory } from '../db/repo.ts'
import { fromWords } from '../web/yourdata.ts'
import { block, inline, slug, type Clock } from './md.ts'

type Note = Awaited<ReturnType<typeof memory.all>>[number]

/** The profile, or the short summary of a Google read until a profile exists. */
export function aboutYouMd(notes: Note[], c: Clock): string {
  const profile = notes.find((n) => n.kind === 'profile') ?? notes.find((n) => n.kind === 'summary')
  const out = ['# What Impulse knows about you', '']
  if (!profile) out.push('Impulse has not written a profile of you yet. It writes one once it has read a connected account or come to know you over a few days.')
  else out.push(block(profile.text), '', `Last updated ${c.day(profile.updatedAt)}`)
  return out.join('\n') + '\n'
}

const BASIS_WORDS: Record<string, string> = { said: 'you said so', inferred: 'inferred', unconfirmed: 'unconfirmed' }

/**
 * One fact, with its basis where set and where it came from, and `after` (a date) when given. `title` puts the
 * note's subject in front, for the parts where notes are not grouped by subject.
 */
function fact(n: Note, o: { after?: string; title?: boolean } = {}): string {
  const how = [n.basis ? BASIS_WORDS[n.basis] : undefined, fromWords(n.source), o.after].filter(Boolean).join(' · ')
  const subject = n.subject?.trim() ?? ''
  const head = o.title && subject ? `**${inline(subject.charAt(0).toUpperCase() + subject.slice(1))}** · ` : ''
  return `- ${head}${block(n.text).replace(/\n/g, '\n  ')} *(${how})*`
}

/** The parts that are kinds of note rather than people or things, in the order a person looks for them. */
const PARTS: Array<{ kind: string; title: string; about: string }> = [
  { kind: 'rule', title: 'House rules', about: 'Rules you gave Impulse, which it always follows.' },
  { kind: 'preference', title: 'Preferences', about: 'How you like things done when you do them.' },
  { kind: 'pattern', title: 'Habits', about: 'What you do regularly, with what Impulse learned it from.' },
  { kind: 'procedure', title: 'How you like things done', about: 'Steps you showed Impulse.' },
  { kind: 'style', title: 'How you deal with Impulse', about: 'What Impulse noticed about how you work with it, such as what you check before trusting a payment.' },
  { kind: 'howto', title: 'How Impulse gets around websites', about: 'Notes Impulse keeps for itself on using the sites it uses for you.' },
]
/** Kept elsewhere: the profile and summary are about-you.md, observations have their own part at the end. */
const NOT_ENTRIES = new Set(['profile', 'summary', 'observation', ...PARTS.map((p) => p.kind)])
const KIND_WORDS: Record<string, string> = { person: 'Person', fact: 'About you', goal: 'Goal', timeline: 'Date', said_once: 'Said once' }

/** A subject as a key: "Priya (wife)", "priya" and "PRIYA." are one. */
const keyOf = (s: string) => s.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export async function memoryMd(userId: string, notes: Note[], c: Clock): Promise<string> {
  // Entries, by kind and subject. A note with no subject goes in one entry for its kind.
  const entries = new Map<string, { title: string; kind: string; notes: Note[] }>()
  for (const n of notes) {
    if (NOT_ENTRIES.has(n.kind)) continue
    const subject = n.subject?.trim()
    const id = `${n.kind}\u0001${subject ? keyOf(subject) || subject.toLowerCase() : ''}`
    const e = entries.get(id) ?? { title: subject || KIND_WORDS[n.kind] || n.kind.replace(/_/g, ' '), kind: n.kind, notes: [] }
    // The longest way the subject was written names the entry ("Priya (wife)" over "priya").
    if (subject && subject.length > e.title.length) e.title = subject
    e.notes.push(n)
    entries.set(id, e)
  }
  const list = [...entries.values()].map((e) => ({ ...e, slug: '', updated: e.notes.reduce((m, n) => (n.updatedAt > m ? n.updatedAt : m), new Date(0)) }))
  list.sort((a, b) => b.updated.getTime() - a.updated.getTime())
  const taken = new Set<string>()
  for (const e of list) {
    let s = slug(e.title)
    for (let i = 2; taken.has(s); i++) s = `${slug(e.title)}-${i}`
    taken.add(s)
    e.slug = s
  }
  // Names worth linking: people only, by their whole name (three letters or more), so a common word in a note
  // ("home insurance") never links to an entry that happens to be called "home".
  const names = list.filter((e) => e.kind === 'person' && e.notes.some((n) => n.subject?.trim())).map((e) => ({ slug: e.slug, re: new RegExp(`(^|[^\\p{L}\\p{N}])${keyOf(e.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[^\\p{L}\\p{N}]+')}($|[^\\p{L}\\p{N}])`, 'iu'), ok: keyOf(e.title).length >= 3 }))

  const out = ['# What Impulse remembers', '', 'The notes Impulse keeps about you, one entry for each person or thing, the most recently changed first. Each fact says how Impulse came to know it.', '']
  if (!list.length) out.push('Nothing yet.', '')
  for (const e of list) {
    // A subject is written as it was said ("projects"); a heading starts with a capital, as Settings shows it.
    out.push(`## ${inline(e.title.charAt(0).toUpperCase() + e.title.slice(1))}`, '', `*${KIND_WORDS[e.kind] ?? inline(e.kind.replace(/_/g, ' '))}* · [[${e.slug}]]`, '')
    for (const n of e.notes) out.push(fact(n))
    const said = e.notes.map((n) => n.text).join(' ')
    const links = names.filter((x) => x.ok && x.slug !== e.slug && x.re.test(said)).map((x) => `[[${x.slug}]]`)
    if (links.length) out.push('', `Mentions ${links.join(', ')}`)
    out.push('', `Last updated ${c.day(e.updated)}`, '', '---', '')
  }

  for (const p of PARTS) {
    const these = notes.filter((n) => n.kind === p.kind)
    if (!these.length) continue
    out.push(`# ${p.title}`, '', p.about, '')
    // A habit's subject is a key for the code ("sunday-milk"), not a word for a person.
    for (const n of these) out.push(fact(n, { after: `last updated ${c.day(n.updatedAt)}`, title: p.kind !== 'pattern' }))
    out.push('')
  }

  const forgotten = await memory.forgottenHabits(userId)
  if (forgotten.length) {
    out.push('# Habits you asked Impulse to forget', '', 'Each is kept as one sentence, only so Impulse does not learn it again.', '')
    for (const f of forgotten) out.push(`- ${inline(f.text)} *(forgotten ${c.day(f.at)})*`)
    out.push('')
  }

  const seen = notes.filter((n) => n.kind === 'observation')
  if (seen.length) {
    out.push('# Observations', '', 'Dated things Impulse read in your connected accounts. "Delete imported data" in Settings removes them.', '')
    // An observation's subject says which read found it ("google", "history"), nothing a person needs.
    for (const n of seen) out.push(fact(n, { after: c.day(n.updatedAt) }))
    out.push('')
  }
  return out.join('\n')
}

/** The timeline, one file a month, newest first inside each. Nothing when no day has been written yet. */
export async function timelineMd(userId: string, c: Clock): Promise<Map<string, string>> {
  const rows = await orm().select({ day: t.days.day, text: t.days.text }).from(t.days).where(and(eq(t.days.userId, userId))).orderBy(desc(t.days.day))
  const files = new Map<string, string[]>()
  for (const r of rows) {
    const month = r.day.slice(0, 7)
    const lines = files.get(month) ?? [`# Impulse's timeline for ${new Date(`${month}-15T12:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`, '', 'What Impulse wrote down about your days, newest first.', '']
    lines.push(`## ${c.longDay(r.day)}`, '', block(r.text), '')
    files.set(month, lines)
  }
  return new Map([...files].map(([m, l]) => [m, l.join('\n')]))
}
