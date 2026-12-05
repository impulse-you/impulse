// How Settings shows what Impulse keeps: its notes grouped by kind, each in a line a person reads. Plain
// functions, so a test can check the words without a browser.

export interface Note {
  id: string
  kind: string
  subject: string | null
  text: string
  updatedAt: string
}

/** The kinds the agent saves, in the order a person looks for them. */
export const NOTE_GROUPS: Array<{ kind: string; title: string }> = [
  { kind: 'rule', title: 'House rules' },
  { kind: 'preference', title: 'Preferences' },
  { kind: 'person', title: 'People' },
  { kind: 'pattern', title: 'Habits' },
  { kind: 'goal', title: 'Goals' },
  { kind: 'procedure', title: 'How you like things done' },
  { kind: 'fact', title: 'About you' },
  { kind: 'timeline', title: 'Dates' },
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
  if (n.kind === 'pattern') {
    const m = n.text.match(/^([\s\S]*?)\s*\(evidence: ([\s\S]*); confidence \w+\)$/)
    return m ? { title: m[1]!, detail: `Based on ${m[2]}` } : { title: n.text }
  }
  return n.subject?.trim() ? { title: capital(n.subject.trim()), detail: n.text } : { title: n.text }
}
