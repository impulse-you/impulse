// Noticing, after a reply, what Impulse is waiting on the person for, and what it no longer is.
//
// The agent can say so itself (send_message's waiting_on). A live run showed it often does not: it asked for an
// address and three other things and recorded nothing, so nothing would ever have followed it up. Following
// through must not hang on the agent remembering to file a note, so the exchange itself is read.
//
// A message from the person does not settle what was open just by arriving. Seen in Instinct: asked for a
// delivery address, the person went on to ask about the weather and a wallet, never came back to the order,
// and two days after the order stalled Instinct let it go with a note. Had any message counted as an answer,
// nothing would have been said. So each open wait is judged against what was actually said.
import { decide } from './claude.ts'
import { loops, messages, tasks, type User } from '../db/repo.ts'

export const WAITING_RULE = `An assistant has just replied to the person it works for. Two things are to be decided.

1. For each thing listed under "Was waiting for", whether it is settled. settled=true when the person has now given what was needed, or said to drop it, or the assistant has gone ahead without it. settled=false when the person wrote about something else and the thing is still needed. When in doubt it is not settled.

2. Whether the reply leaves the assistant newly unable to go on with something until they answer. waiting=true when the reply asks for something it needs before it can act: an address, a choice between options, a code, a go-ahead, details of what they want. waiting=false when the reply only makes conversation ("how's your day?"), makes an optional offer it can live without ("want me to also set a reminder?", "should I move the coffee to 4:30?", "want me to remove the duplicate?", "shall I book you a cab there?": things the person never asked for, where no answer simply means no), reports something done or failed without needing anything, asks nothing, reads their request back for them to correct while the work has already started ("2 to 4 Dec, 2 adults. Is that right? I'm looking meanwhile."), or only asks again for something already listed. If waiting: "about" is what it concerns, in a few words, as the assistant would name it to them ("the Balaji wafers order on Blinkit"), and "need" is exactly what they must send ("the delivery address and how they want to pay").`

interface Verdict {
  was: Array<{ n: number; settled: boolean }>
  waiting: boolean
  about: string
  need: string
}

/** Reads the exchange just had: closes what it settled and records what it left Impulse waiting for. */
export async function noteWaiting(user: User, channel: string | undefined, judge: typeof decide = decide): Promise<void> {
  const open = await loops.waiting(user.id)
  const recent = (await messages.recent(user.id, 16)).reverse() // newest first
  const ours: string[] = []
  const theirs: Array<(typeof recent)[number]> = []
  for (const m of recent) {
    if (m.direction === 'out' && !theirs.length) { if (m.kind === 'text' && m.body) ours.unshift(m.body) }
    else if (m.direction === 'in') theirs.unshift(m)
    else break // an earlier reply of ours: the exchange before this one
  }
  const reply = ours.join('\n')
  const last = theirs.at(-1)
  if (!last) return
  // A task that is waiting for them is followed up as a task, so a question in this reply is not a new wait,
  // and a note the agent filed in this same exchange for the same wait is dropped (one thing, said once).
  const taskWaits = (await tasks.open(user.id)).some((t) => t.status === 'waiting_on_user')
  if (taskWaits) {
    for (const l of open.filter((x) => x.openedAt >= last.createdAt)) await loops.close(l.id, 'replaced')
    open.splice(0, open.length, ...open.filter((x) => x.openedAt < last.createdAt))
  }
  const mayBeNew = reply.includes('?') && !taskWaits
  // Nothing was open and nothing was asked: nothing to judge, and no model call.
  if (!open.length && !mayBeNew) return
  const v = await judge<Verdict>({
    userId: user.id,
    purpose: 'waiting_check',
    system: WAITING_RULE,
    input: [
      'Was waiting for:',
      open.map((l, i) => `${i + 1}. ${l.need} (about: ${l.about})`).join('\n') || '(nothing)',
      '',
      `They wrote: ${theirs.map((m) => String(m.body ?? '').slice(0, 400)).join(' / ')}`,
      '',
      `The assistant replied:\n${reply.slice(0, 2000) || '(nothing)'}`,
    ].join('\n'),
    schema: {
      type: 'object',
      properties: {
        was: { type: 'array', items: { type: 'object', properties: { n: { type: 'integer' }, settled: { type: 'boolean' } }, required: ['n', 'settled'], additionalProperties: false } },
        waiting: { type: 'boolean' },
        about: { type: 'string' },
        need: { type: 'string' },
      },
      required: ['was', 'waiting', 'about', 'need'],
      additionalProperties: false,
    },
  })
  for (const w of v.was) {
    const l = open[w.n - 1]
    if (l && w.settled) await loops.close(l.id, 'answered')
  }
  if (mayBeNew && v.waiting && v.about.trim() && v.need.trim()) await loops.open(user.id, v.about.trim(), v.need.trim(), { replyTo: last.providerId ?? null, channel: channel ?? last.channel })
}
