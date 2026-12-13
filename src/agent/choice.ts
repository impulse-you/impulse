// A choice card (R14.22), as Instinct asks "Which Leap mentor slot should I book for you?": a few options, each with
// why, plus "Not yet", and the person's pick is the go-ahead for exactly that ("Your answer is the go-ahead to book it").
// The question is kept as a questions row of kind `choice`, its options in meta. It is answered once, in code: a tap
// on the card (the app and the web), a pick from WhatsApp's list, the option's number or its name in any chat, or
// "not yet". A task waiting on it is resumed with what was chosen; otherwise Impulse is woken with it.
import { randomUUID } from 'node:crypto'
import { q, tx } from '../db/pool.ts'
import { events, tasks, type User } from '../db/repo.ts'
import { route, sendToUser, threadOf } from './outbox.ts'
import type { Tool } from './claude.ts'
import type { TurnState } from './tools.ts'
import { identifying } from '../memory/sensitive.ts'

export const CHOICE = 'choice'
/** How long a choice may still be answered by a number or a name in the chat. */
export const CHOICE_OPEN_MS = 24 * 3600_000
export const NOT_YET = 'Not yet'

export interface ChoiceOption { label: string; reason?: string }
export interface ChoiceMeta { options: ChoiceOption[]; goAhead: string; chose?: number | null; label?: string }

/** The words that stand for the card wherever it cannot be drawn: the question and its options, numbered. */
export function choiceText(question: string, options: ChoiceOption[]): string {
  const lines = options.map((o, n) => `${n + 1}. ${o.label}${o.reason ? `. ${o.reason}` : ''}`)
  return `${question}\n\n${lines.join('\n')}\n\nReply with the number of the one you want, or "not yet".`
}

/** Which option a reply picks: its number, its name exactly, or "not yet" (null). Undefined when it is not an answer. */
export function pickOf(text: string, options: ChoiceOption[]): number | null | undefined {
  const t = text.trim().replace(/[.!]+$/, '').toLowerCase()
  if (t === 'not yet') return null
  const n = /^#?(\d{1,2})$/.exec(t)?.[1]
  if (n && Number(n) >= 1 && Number(n) <= options.length) return Number(n) - 1
  const named = options.findIndex((o) => o.label.trim().toLowerCase() === t)
  return named >= 0 ? named : undefined
}

/**
 * Answers a choice, once: the pick (or null for "not yet") kept on it, and the task waiting on it resumed in the same
 * transaction, else Impulse woken with it. False when it was already answered, or is not theirs.
 */
export async function answerChoice(userId: string, questionId: string, pick: number | null, by?: string): Promise<boolean> {
  const done = await tx(async (c) => {
    const { rows: [qn] } = await c.query<{ task_id: string | null; text: string; meta: ChoiceMeta }>(`SELECT task_id, text, meta FROM questions WHERE id = $1 AND user_id = $2 AND kind = $3 AND answer IS NULL FOR UPDATE`, [questionId, userId, CHOICE])
    if (!qn) return undefined
    const label = pick === null ? NOT_YET : qn.meta.options[pick]?.label
    if (label === undefined) return undefined
    await c.query(`UPDATE questions SET answer = $2, answered_at = now(), meta = meta || $3::jsonb WHERE id = $1`, [questionId, pick !== null, JSON.stringify({ chose: pick, label, ...(by ? { answeredBy: by } : {}) })])
    const line = pick === null
      ? `The person said "not yet" to: ${qn.text}. Do nothing of it; finish and say it waits for them.`
      : `The person chose "${label}" for: ${qn.text}. That is their go-ahead to ${qn.meta.goAhead}, for that option only (approval id ${questionId}).`
    const resumed = qn.task_id ? await tasks.resume(qn.task_id, { resume: line }, c) : false
    return { resumed, label }
  })
  if (!done) return false
  await events.add(userId, 'answer', { questionId, yes: pick !== null, kind: CHOICE, chose: done.label, taskResumed: done.resumed, ...(by ? { providerId: by } : {}) })
  return true
}

/**
 * The open choice a message answers, and its pick; or undefined, and the message goes to Impulse as any other. A pick
 * from a channel's own list names its question and option by id. Typed words ("2", an option's name, "not yet") answer
 * only when they reply to the choice: quoting it, or sent while it is still the last thing Impulse said to them. "2"
 * sent after Impulse asked something else is an answer to that, never a go-ahead.
 */
export async function choiceAnswered(userId: string, text: string, o: { replyTo?: string; pick?: string } = {}): Promise<{ id: string; pick: number | null } | undefined> {
  const listed = o.pick ? /^([0-9a-f-]{36}):(\d{1,2})$/.exec(o.pick) : null
  if (listed) {
    const [qn] = await q<{ meta: ChoiceMeta }>(`SELECT meta FROM questions WHERE id = $1 AND user_id = $2 AND kind = $3 AND answer IS NULL`, [listed[1], userId, CHOICE])
    const n = Number(listed[2])
    return qn && n < qn.meta.options.length ? { id: listed[1]!, pick: n } : undefined
  }
  if (text.length > 80) return undefined
  const [qn] = await q<{ id: string; meta: ChoiceMeta; message_id: string }>(`SELECT id, meta, message_id FROM questions WHERE user_id = $1 AND kind = $2 AND answer IS NULL AND created_at > now() - $3 * interval '1 millisecond' ORDER BY created_at DESC LIMIT 1`, [userId, CHOICE, CHOICE_OPEN_MS])
  if (!qn) return undefined
  const pick = pickOf(text, qn.meta.options)
  if (pick === undefined) return undefined
  if (o.replyTo) return o.replyTo === qn.message_id ? { id: qn.id, pick } : undefined
  // Served by messages_user_id_created_at_idx: the newest message Impulse sent them, on any channel.
  const [last] = await q<{ provider_id: string | null }>(`SELECT provider_id FROM messages WHERE user_id = $1 AND direction = 'out' ORDER BY created_at DESC LIMIT 1`, [userId])
  return last && qn.message_id && last.provider_id === qn.message_id ? { id: qn.id, pick } : undefined
}

/** What the card and its page show of a choice: the question, the options, and what was chosen, if it was. */
export async function choiceView(userId: string, id: string): Promise<{ id: string; text: string; options: ChoiceOption[]; answered: boolean; chose?: number | null } | undefined> {
  const [qn] = await q<{ text: string; meta: ChoiceMeta; answer: boolean | null }>(`SELECT text, meta, answer FROM questions WHERE id = $1 AND user_id = $2 AND kind = $3`, [id, userId, CHOICE])
  if (!qn) return undefined
  return { id, text: qn.text, options: qn.meta.options, answered: qn.answer !== null, ...(qn.answer !== null ? { chose: qn.meta.chose ?? null } : {}) }
}

/** ask_choice, for the main agent. */
export function choiceTool(user: User, state: TurnState): Tool {
  return {
    name: 'ask_choice',
    description: 'Ask them to pick one of a few options, as a card with each option and why, plus "Not yet": which slot to book, which of three hotels, which mentor. Their pick is the go-ahead for that option only (go_ahead says what it lets you do: "book that slot on Leap\'s page"), so never act before they pick. task_id when a task waits on it: it is resumed with the pick. 2 to 6 options, each label short (under 24 characters) and its reason one plain sentence. Never a number that identifies or pays.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'e.g. "Which mentor slot should I book for you?"' },
        options: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, reason: { type: 'string' } }, required: ['label'], additionalProperties: false } },
        go_ahead: { type: 'string' },
        task_id: { type: 'string' },
      },
      required: ['question', 'options', 'go_ahead'],
      additionalProperties: false,
    },
    async run(i) {
      const question = String(i.question ?? '').trim()
      const options = (Array.isArray(i.options) ? i.options : []).map((o) => ({ label: String((o as ChoiceOption).label ?? '').trim().slice(0, 60), ...((o as ChoiceOption).reason ? { reason: String((o as ChoiceOption).reason).trim().slice(0, 200) } : {}) })).filter((o) => o.label)
      if (!question || options.length < 2 || options.length > 6) return 'Not asked: give a question and 2 to 6 options.'
      if ([question, ...options.flatMap((o) => [o.label, o.reason ?? ''])].some((w) => identifying(w))) return 'Not asked: it holds a number that identifies or pays. Leave it out.'
      const taskId = typeof i.task_id === 'string' && i.task_id ? i.task_id : undefined
      if (taskId) {
        const t = await tasks.byId(taskId)
        if (!t || t.userId !== user.id) return `There is no task ${taskId} of theirs.`
        // Only a task that has stopped to wait for them: resuming one still running would start a second run beside it.
        if (t.status !== 'waiting_on_user') return `Not asked: task ${taskId} is ${t.status === 'running' ? 'still running. Let it reach the point where it asks, then ask the choice for it' : `${t.status}, not waiting on them`}.`
      }
      const id = randomUUID()
      const text = choiceText(question, options)
      // The card on the app; WhatsApp's own list of options; the numbered words everywhere else.
      const r = await sendToUser(user, { kind: 'text', text, choices: { prompt: question, options: options.map((o, n) => ({ id: `${id}:${n}`, title: o.label, ...(o.reason ? { description: o.reason } : {}) })) } }, { origin: state.origin, ...(state.channel ? { channel: state.channel } : {}), card: { kind: 'choice', question: id }, ...(taskId ? { taskId } : {}), ...(state.topic ? { topic: state.topic } : {}), ...(state.userScheduled ? { userScheduled: true } : {}) })
      if (!r.sent) return `Not asked: it could not be sent just now (${r.blocked && !r.blocked.ok ? r.blocked.reason : 'not delivered'}).`
      state.sent++
      const at = await route(user, r.channel)
      await q(`INSERT INTO questions (id, user_id, task_id, message_id, thread_key, text, kind, meta) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [id, user.id, taskId ?? null, r.messageId ?? '', at ? threadOf(at) : '', question, CHOICE, JSON.stringify({ options, goAhead: String(i.go_ahead) })])
      if (taskId) await tasks.update(taskId, { waitingFor: question })
      return `Asked (choice ${id}). Wait for their pick: it comes to you, and to the task when one waits on it.`
    },
  }
}
