// What is known about a person, shown to whoever works for them whatever words the request uses. Notes used to
// be found only by sharing a word with the message, so "I'm vegetarian" never reached "book dinner Friday", and
// hundreds of observations from mail crowded the few things the person had said about themselves out of the
// search. Each kind of what is known now has its own room, filled with what the request is about first.
import type { Tool } from '../agent/claude.ts'
import { memory, messages, type MemoryNote } from '../db/repo.ts'
import { queryWords, topicWords } from './terms.ts'

/** The groups always shown, each with its own room in characters, so that one never crowds out another. */
export const KNOWN: Array<{ title: string; kinds: string[]; room: number }> = [
  { title: 'About them', kinds: ['preference', 'fact', 'procedure', 'goal'], room: 3000 },
  { title: 'People in their life', kinds: ['person'], room: 2000 },
  { title: 'Their habits, learned from what they did', kinds: ['pattern'], room: 2000 },
  { title: 'How they deal with you, learned from what they did', kinds: ['style'], room: 1200 },
]

export interface Known { title: string; notes: MemoryNote[] }

/**
 * How a note is known, as the agent is shown it beside the note: nothing for what the person said (or what was read
 * from their accounts and concerns them), "(inferred)" for Impulse's own conclusion, and "(unconfirmed)" for what was
 * read but may not be about them at all. Every place a note reaches a model shows it the same way.
 */
export const basisMark = (m: { basis?: string | null }) => (m.basis === 'inferred' ? ' (inferred)' : m.basis === 'unconfirmed' ? ' (unconfirmed)' : '')

/** A note as one line: kind, subject, text, how it is known, and id. */
export const noteLine = (m: Pick<MemoryNote, 'id' | 'kind' | 'subject' | 'text'> & { basis?: string | null }) => `- [${m.kind}${m.subject ? `: ${m.subject}` : ''}] ${m.text}${basisMark(m)} (id ${m.id})`

/**
 * Each group of what is known about the person, as much as fits its room: notes on what `query` is about first
 * (by its words or its subject), then the newest they told Impulse, then the newest read from their accounts. `more` is how many notes did not fit; recall finds them.
 */
export async function known(userId: string, query: string): Promise<{ groups: Known[]; more: number }> {
  const all = await memory.ofKinds(userId, KNOWN.flatMap((g) => g.kinds))
  const words = [...queryWords(query), ...topicWords(query)]
  // Only letters, marks and digits are in these words, so they go into the pattern as they are.
  const about = words.length ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(${words.join('|')})`, 'iu') : undefined
  const on = (m: MemoryNote) => !!about?.test(`${m.subject ?? ''} ${m.text}`)
  let more = 0
  const groups = KNOWN.map((g) => {
    const mine = all.filter((m) => g.kinds.includes(m.kind))
    // What the person said comes before what was read from their accounts, which can be many notes at once and
    // must never crowd out "I'm vegetarian" said in chat.
    const ordered = [...mine.filter(on), ...mine.filter((m) => !on(m) && !m.source), ...mine.filter((m) => !on(m) && m.source)]
    const notes: MemoryNote[] = []
    let used = 0
    for (const m of ordered) {
      // One long note does not keep out the shorter ones after it.
      const size = noteLine(m).length + 1
      if (used + size > g.room) continue
      used += size
      notes.push(m)
    }
    more += mine.length - notes.length
    return { title: g.title, notes }
  })
  return { groups: groups.filter((g) => g.notes.length), more }
}

/** The recall tool, for the main agent and for tasks: it searches only this person's own memory and messages. */
export function recallTool(userId: string): Tool {
  return {
    name: 'recall',
    description: 'Search what is remembered about the person and their past messages for something (a name, a size, an order, what they said about X).',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    async run(i) {
      const m = await memory.search(userId, String(i.query), 20, { except: ['howto'] })
      const msgs = await messages.search(userId, String(i.query), 10)
      return [
        m.length ? 'Memory:\n' + m.map(noteLine).join('\n') : 'Memory: nothing.',
        msgs.length ? 'Messages:\n' + msgs.map((x) => `- ${x.createdAt.toISOString().slice(0, 16)} ${x.direction === 'in' ? 'Them' : 'You'}: ${(x.body ?? '').slice(0, 300)}`).join('\n') : 'Messages: nothing.',
      ].join('\n\n')
    },
  }
}
