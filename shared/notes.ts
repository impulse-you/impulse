// Picking what is remembered for a request, in memory, for the on-device app. The same rule as the server's
// memory.search (src/db/repo.ts), which runs it in Postgres: each of the query's words a note has counts twice, being
// on the same subject (terms.ts) once, words match at the start of a word, a note that matches nothing is left out,
// and ties go to the newest. With no words to go by, the newest. tests/note-rank.test.ts holds the two equal.
import { queryWords, topicWords } from './terms.ts'

export interface Note {
  id: string
  kind: string
  subject: string | null
  text: string
  /** ISO time it was last changed. */
  updatedAt: string
}

/** Postgres' \m (the start of a word): no letter, mark, digit or underscore just before. */
const wordStart = (ws: string[]) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(${ws.join('|')})`, 'iu')

export function rank<T extends Note>(notes: T[], query: string, limit = 15, only: { kinds?: string[]; except?: string[] } = {}): T[] {
  const mine = notes.filter((n) => (!only.kinds || only.kinds.includes(n.kind)) && (!only.except || !only.except.includes(n.kind)))
  const newest = (a: T, b: T) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0)
  const words = queryWords(query)
  if (!words.length) return [...mine].sort(newest).slice(0, limit)
  const each = words.map((w) => wordStart([w]))
  const subject = topicWords(query)
  const onSubject = subject.length ? wordStart(subject) : undefined
  const scored = mine.map((n) => {
    const hay = `${n.subject ?? ''} ${n.text}`
    let score = 0
    for (const re of each) if (re.test(hay)) score += 2
    if (onSubject?.test(hay)) score += 1
    return { n, score }
  })
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || newest(a.n, b.n))
    .slice(0, limit)
    .map((s) => s.n)
}
