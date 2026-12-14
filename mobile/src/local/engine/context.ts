// What the model is told about the person for one job, gathered by code: who they are and their local time, their
// house rules, what is remembered on this subject, the conversation in short, and the last few messages. Each part
// has a most it may take (budget.ts), so the job always fits the window.
import { messages, notes, profile, summary, type StoredNote } from '../db/repo'
import type { Part } from './budget'

export interface Gathered {
  parts: Part[]
  /** The person's local now, as said to the model. */
  now: string
}

const noteLine = (n: StoredNote) => `- ${n.subject ? `${n.subject}: ` : ''}${n.text}${n.basis === 'inferred' ? ' (inferred)' : n.basis === 'unconfirmed' ? ' (unconfirmed)' : ''}`

/** The person's local date and time, written out. */
export function localNow(timeZone: string, now = new Date()): string {
  try {
    return now.toLocaleString('en-US', { timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  } catch {
    return now.toString()
  }
}

/** Everything a job about `about` may know of the person. `recent` is how many of the last messages to show. */
export async function gather(about: string, o: { recent?: number; topic?: string | null; skipId?: string } = {}): Promise<Gathered> {
  const p = await profile.get()
  const now = localNow(p?.timeZone ?? 'UTC')
  const rules = await notes.ofKinds(['rule'])
  const known = (await notes.search(about, 10, { except: ['rule'] })).filter((n) => !rules.some((r) => r.id === n.id))
  const sum = await summary.get()
  const last = (await messages.recent((o.recent ?? 4) + 1, o.topic)).filter((m) => m.id !== o.skipId).slice(-(o.recent ?? 4))
  const who = [p?.name ? `Their name is ${p.name}.` : 'You do not know their name yet.', `It is ${now} where they are.`].join(' ')
  return {
    now,
    parts: [
      { title: 'About them', text: who, max: 300 },
      { title: 'Their rules for you (always follow these)', text: rules.map(noteLine).join('\n'), max: 900 },
      { title: 'What you know that may matter here', text: known.map(noteLine).join('\n'), max: 1500 },
      { title: 'The conversation so far, in short', text: sum?.text ?? '', max: 900 },
      { title: 'The last messages', text: last.map((m) => `${m.sender === 'me' ? 'Them' : 'You'}: ${m.text}`).join('\n'), max: 1800 },
    ],
  }
}
