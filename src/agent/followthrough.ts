// Noticing, after a reply, that Impulse is now waiting on the person.
//
// The agent can say so itself (send_message's waiting_on). A live run showed it often does not: it asked for an
// address and three other things and recorded nothing, so nothing would ever have followed it up. Following
// through must not hang on the agent remembering to file a note, so the reply itself is read: if it asks for
// something, a quick judgement says whether Impulse is stuck until they answer, and on what.
import { decide } from './claude.ts'
import { loops, messages, tasks, type User } from '../db/repo.ts'

export const WAITING_RULE = `An assistant has just replied to the person it works for. Decide whether it is now unable to go on with something they asked for until they answer.

waiting=true when the reply asks for something it needs before it can act: an address, a choice between options, a code, a go-ahead, details of what they want.

waiting=false when the reply only makes conversation ("how's your day?"), makes an optional offer it can live without ("want me to also set a reminder?"), reports something done or failed without needing anything, or asks nothing at all.

If waiting: "about" is what it concerns, in a few words, as the assistant would name it to them ("the Balaji wafers order on Blinkit"). "need" is exactly what they must send ("the delivery address and how they want to pay").`

/** Reads the reply just sent and records what it is waiting for, if the agent did not. */
export async function noteWaiting(user: User, channel: string | undefined, judge: typeof decide = decide): Promise<void> {
  if ((await loops.waiting(user.id)).length) return // the agent said so itself
  // A task that is waiting for them is followed up as a task.
  if ((await tasks.open(user.id)).some((t) => t.status === 'waiting_on_user')) return
  const recent = (await messages.recent(user.id, 12)).reverse() // newest first
  const ours: string[] = []
  let theirs: (typeof recent)[number] | undefined
  for (const m of recent) {
    if (m.direction === 'in') { theirs = m; break }
    if (m.kind === 'text' && m.body) ours.unshift(m.body)
  }
  const reply = ours.join('\n')
  // Nothing was asked: nothing to wait for, and no model call.
  if (!theirs || !reply.includes('?')) return
  const v = await judge<{ waiting: boolean; about: string; need: string }>({
    userId: user.id,
    purpose: 'waiting_check',
    system: WAITING_RULE,
    input: `They wrote: ${String(theirs.body ?? '').slice(0, 600)}\n\nThe assistant replied:\n${reply.slice(0, 2000)}`,
    schema: { type: 'object', properties: { waiting: { type: 'boolean' }, about: { type: 'string' }, need: { type: 'string' } }, required: ['waiting', 'about', 'need'], additionalProperties: false },
  })
  if (v.waiting && v.about.trim() && v.need.trim()) await loops.open(user.id, v.about.trim(), v.need.trim(), { replyTo: theirs.providerId ?? null, channel: channel ?? theirs.channel })
}
