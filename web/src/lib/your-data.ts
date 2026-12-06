// How Settings shows what Impulse keeps: its notes grouped by kind, each in a line a person reads, and what
// today's usage means. Plain functions, so a test can check the words without a browser.

export interface Note {
  id: string
  kind: string
  subject: string | null
  text: string
  updatedAt: string
}

/** The kinds the agent saves, in the order a person looks for them. */
export const NOTE_GROUPS: Array<{ kind: string; title: string }> = [
  // The one note Impulse writes as a whole about them (memory/profile.ts), first, as the export's about-you.md is.
  { kind: 'profile', title: 'Your profile' },
  { kind: 'rule', title: 'House rules' },
  { kind: 'preference', title: 'Preferences' },
  { kind: 'person', title: 'People' },
  { kind: 'pattern', title: 'Habits' },
  { kind: 'goal', title: 'Goals' },
  { kind: 'procedure', title: 'How you like things done' },
  { kind: 'fact', title: 'About you' },
  { kind: 'timeline', title: 'Dates' },
  // What the nightly day job noticed about how they deal with Impulse (memory/day.ts). The export names it the same.
  { kind: 'style', title: 'How you work with Impulse' },
]

/**
 * The notes in their groups, in NOTE_GROUPS' order, empty groups left out. A kind added later lands in "Other
 * notes" at the end rather than being dropped, so nothing Impulse remembers is missing from the list.
 */
export function groupNotes(notes: Note[]): Array<{ kind: string; title: string; notes: Note[] }> {
  const known = new Set(NOTE_GROUPS.map((g) => g.kind))
  const groups = NOTE_GROUPS.map((g) => ({ ...g, notes: notes.filter((n) => n.kind === g.kind) }))
  groups.push({ kind: 'other', title: 'Other notes', notes: notes.filter((n) => !known.has(n.kind)) })
  return groups.filter((g) => g.notes.length)
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * One note as a line: its subject as the title and the note under it ("Priya (wife)", "Allergic to peanuts"),
 * or the note alone. A habit is written with the evidence it was learned from; the habit is the title and the
 * evidence goes under it, since the habit's subject is a key for the code, not a word for a person.
 */
export function noteView(n: Note): { title: string; detail?: string } {
  // The profile is one long note with no subject: a heading of its own, and the text under it.
  if (n.kind === 'profile') return { title: 'What Impulse knows about you, in short', detail: n.text }
  if (n.kind === 'pattern') {
    const m = n.text.match(/^([\s\S]*?)\s*\(evidence: ([\s\S]*); confidence \w+\)$/)
    return m ? { title: m[1]!, detail: `Based on ${m[2]}` } : { title: n.text }
  }
  return n.subject?.trim() ? { title: capital(n.subject.trim()), detail: n.text } : { title: n.text }
}

/**
 * What happens once today's allowance is used up, said as it is: Impulse slows down, it does not pause. Each
 * reply waits a little before it starts (src/agent/turn.ts) until their midnight; answers to approvals, their
 * own reminders and work already under way are not held. Nothing to say before then.
 */
export function usageNote(u: { over: boolean; slowSeconds?: number }): string | undefined {
  if (!u.over) return undefined
  const s = u.slowSeconds ?? 120
  const wait = s >= 90 ? `${Math.round(s / 60)} minutes` : s >= 60 ? 'a minute' : `${s} seconds`
  return `You've used today's allowance, so each reply waits about ${wait} before it starts, until midnight. Approvals, your reminders and work already under way still go straight through.`
}
