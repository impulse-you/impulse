// The main agent's tools. The main agent owns the conversation: it talks,
// remembers, schedules, makes pages and hands real work to tasks.
import type { Tool } from './claude.ts'
import { jobs, memory, messages, questions, tasks, type User } from '../db/repo.ts'
import { q } from '../db/pool.ts'
import { sendToUser, route, threadOf, type SendResult } from './outbox.ts'
import type { Origin } from './policy.ts'
import { nextRun } from '../schedule/cron.ts'
import { applyAnswer } from './answers.ts'
import { pages } from '../pages/pages.ts'
import { createLink } from './links.ts'
import { mediaUrl } from '../storage/media.ts'
import { randomUUID } from 'node:crypto'

export interface TurnState {
  ended: boolean
  sent: number
  origin: Origin
  /** The channel the person last wrote on in this wake, to answer there. */
  channel?: string | undefined
  /** A reminder or brief the person asked for may go out at night. */
  userScheduled?: boolean
}

const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v))

function sentText(r: SendResult): string {
  if (r.sent) return `Sent (message id ${r.messageId || 'n/a'} on ${r.channel}).`
  return `Not sent: ${r.blocked && !r.blocked.ok ? r.blocked.reason : 'no channel'}. ${r.blocked && !r.blocked.ok && r.blocked.reason === 'quiet_hours' ? 'It is night for them; schedule it for the morning if it still matters.' : ''}`
}

/** Parses "2026-11-27 09:30" as a time in the user's zone. */
export function localToDate(s: string, timeZone: string): Date {
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(s)) return new Date(s)
  const guess = new Date(s.replace(' ', 'T') + 'Z')
  const shown = new Date(guess.toLocaleString('en-US', { timeZone }))
  const utcShown = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }))
  return new Date(guess.getTime() - (shown.getTime() - utcShown.getTime()))
}

export function mainTools(user: User, state: TurnState): Tool[] {
  const send = (m: Parameters<typeof sendToUser>[1], extra: { taskId?: string | null } = {}) =>
    sendToUser(user, m, { origin: state.origin, ...(state.channel ? { channel: state.channel } : {}), ...(state.userScheduled ? { userScheduled: true } : {}), ...extra }).then((r) => {
      if (r.sent) state.sent++
      return r
    })
  return [
    {
      name: 'send_message',
      description: 'Send a text message to the person. Keep it short; send several calls for several messages. reply_to threads it under one of their messages. Set ask_yes_no when the message asks for a yes/no decision (a 👍 reaction then counts as yes).',
      input_schema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          reply_to: { type: 'string', description: 'Message id to reply to (threaded).' },
          ask_yes_no: { type: 'boolean' },
          task_id: { type: 'string', description: 'The task this message is about, if any.' },
          effect: { type: 'string', enum: ['confetti', 'loud'], description: 'iMessage effect, rarely, for real celebrations.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      async run(i) {
        const r = await send({ kind: 'text', text: String(i.text), ...(i.reply_to ? { replyTo: String(i.reply_to) } : {}), ...(i.effect ? { effect: i.effect as 'confetti' | 'loud' } : {}) }, { taskId: str(i.task_id) ?? null })
        if (r.sent && i.ask_yes_no && r.messageId) {
          const id = await route(user, r.channel)
          await questions.add({ userId: user.id, taskId: str(i.task_id) ?? null, messageId: r.messageId, threadKey: id ? threadOf(id) : '', text: String(i.text) })
        }
        return sentText(r)
      },
    },
    {
      name: 'react',
      description: 'React to one of the person\'s messages with an emoji (👍 ❤️ 😂 ‼️ ❓ or any emoji). Can be the whole reply.',
      input_schema: { type: 'object', properties: { message_id: { type: 'string' }, emoji: { type: 'string' } }, required: ['message_id', 'emoji'], additionalProperties: false },
      async run(i) {
        return sentText(await send({ kind: 'reaction', emoji: String(i.emoji), target: String(i.message_id) }))
      },
    },
    {
      name: 'send_image',
      description: 'Send an image or file to the person: a screenshot id from a task, or a public URL.',
      input_schema: { type: 'object', properties: { screenshot_id: { type: 'string' }, url: { type: 'string' }, caption: { type: 'string' }, reply_to: { type: 'string' } }, additionalProperties: false },
      async run(i) {
        const url = i.screenshot_id ? mediaUrl(String(i.screenshot_id)) : str(i.url)
        if (!url) throw new Error('Give screenshot_id or url.')
        const mime = /\.pdf($|\?)/i.test(url) ? 'application/pdf' : 'image/png'
        return sentText(await send({ kind: 'text', text: str(i.caption) ?? '', attachments: [{ url, mime }], ...(i.reply_to ? { replyTo: String(i.reply_to) } : {}) }))
      },
    },
    {
      name: 'record_answer',
      description: 'When the person answers one of your yes/no questions in words ("yes go ahead", "no"), record it. A waiting task (e.g. a purchase approval) resumes with it. Only for their real answer to that question.',
      input_schema: { type: 'object', properties: { question_id: { type: 'string' }, yes: { type: 'boolean' } }, required: ['question_id', 'yes'], additionalProperties: false },
      async run(i) {
        const qn = await questions.byId(String(i.question_id))
        if (!qn || qn.userId !== user.id) throw new Error('No such question.')
        // Only a message from the person after the question was asked can answer it.
        const later = await q(`SELECT 1 FROM messages m JOIN questions qq ON qq.id = $2 WHERE m.user_id = $1 AND m.direction = 'in' AND m.created_at > qq.created_at LIMIT 1`, [user.id, qn.id])
        if (!later.length) throw new Error('The person has not replied since this was asked.')
        const r = await applyAnswer(qn.id, !!i.yes)
        return r.resumed ? 'Recorded; the task resumed.' : 'Recorded.'
      },
    },
    {
      name: 'start_task',
      description: 'Start a background task for anything needing the web, the person\'s accounts, a computer, or more than a few seconds. Give complete instructions: what to do, the person\'s preferences that matter, limits (budget, times), and what to report back. Several tasks may run at once.',
      input_schema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short, e.g. "Order Lay\'s wafers on Blinkit"' },
          instructions: { type: 'string' },
          reply_to: { type: 'string', description: 'The message that asked for this, so updates thread under it.' },
        },
        required: ['title', 'instructions'],
        additionalProperties: false,
      },
      async run(i) {
        const t = await tasks.create(user.id, String(i.title), str(i.reply_to) ?? null, state.channel ?? null, String(i.instructions))
        await jobs.add('task_run', user.id, { taskId: t.id })
        return `Task ${t.id} started.`
      },
    },
    {
      name: 'resume_task',
      description: 'Resume a task that is waiting on the person, with what they said (an address, a choice, a code, an approval).',
      input_schema: { type: 'object', properties: { task_id: { type: 'string' }, answer: { type: 'string' } }, required: ['task_id', 'answer'], additionalProperties: false },
      async run(i) {
        const t = await tasks.byId(String(i.task_id))
        if (!t || t.userId !== user.id) throw new Error('No such task.')
        if (t.status !== 'waiting_on_user') return `Task is ${t.status}, not waiting.`
        await tasks.update(t.id, { status: 'running', waiting_for: null })
        await jobs.add('task_run', user.id, { taskId: t.id, resume: String(i.answer) })
        return 'Resumed.'
      },
    },
    {
      name: 'cancel_task',
      description: 'Cancel a task the person no longer wants.',
      input_schema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'], additionalProperties: false },
      async run(i) {
        await q(`UPDATE tasks SET status = 'cancelled', updated_at = now() WHERE id = $1 AND user_id = $2 AND status IN ('running','waiting_on_user')`, [i.task_id, user.id])
        return 'Cancelled (a running step finishes, then it stops).'
      },
    },
    {
      name: 'list_tasks',
      description: 'The person\'s tasks: running, waiting on them, and recently finished.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const all = await tasks.recent(user.id, 15)
        return all.length ? all.map((t) => `${t.id}: "${t.title}" — ${t.status}${t.waitingFor ? ` (waiting for ${t.waitingFor})` : ''}${t.result ? `: ${t.result.slice(0, 200)}` : ''}`).join('\n') : 'No tasks.'
      },
    },
    {
      name: 'remember',
      description: 'Save something worth knowing next time. kind: person (someone in their life), preference, rule (a standing instruction / house rule), goal, fact, procedure (how they like something done), timeline (a dated event). One fact per call.',
      input_schema: {
        type: 'object',
        properties: { kind: { type: 'string', enum: ['person', 'preference', 'rule', 'goal', 'fact', 'procedure', 'timeline'] }, subject: { type: 'string', description: 'Who or what it is about, e.g. "Priya (wife)" or "groceries".' }, text: { type: 'string' } },
        required: ['kind', 'text'],
        additionalProperties: false,
      },
      async run(i) {
        return `Remembered (id ${await memory.add(user.id, String(i.kind), String(i.text), str(i.subject))}).`
      },
    },
    {
      name: 'update_memory',
      description: 'Correct a memory (one correction sticks) or remove it (forget=true).',
      input_schema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' }, forget: { type: 'boolean' } }, required: ['id'], additionalProperties: false },
      async run(i) {
        if (i.forget) await memory.remove(user.id, String(i.id))
        else await memory.update(user.id, String(i.id), String(i.text ?? ''))
        return 'Done.'
      },
    },
    {
      name: 'recall',
      description: 'Search memory and past messages for something (a name, a size, an order, what they said about X).',
      input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      async run(i) {
        const m = await memory.search(user.id, String(i.query), 20)
        const msgs = await messages.search(user.id, String(i.query), 10)
        return [
          m.length ? 'Memory:\n' + m.map((x) => `- [${x.kind}${x.subject ? `: ${x.subject}` : ''}] ${x.text} (id ${x.id})`).join('\n') : 'Memory: nothing.',
          msgs.length ? 'Messages:\n' + msgs.map((x) => `- ${x.createdAt.toISOString().slice(0, 16)} ${x.direction === 'in' ? 'Them' : 'You'}: ${(x.body ?? '').slice(0, 300)}`).join('\n') : 'Messages: nothing.',
        ].join('\n\n')
      },
    },
    {
      name: 'schedule',
      description: 'Schedule something. kind: reminder (tell them something), cron (a recurring job), watch (check something repeatedly, e.g. a price or a table, and tell them when it changes), follow_up (chase someone until they answer), brief (morning brief / evening recap). Give either `at` (local time "YYYY-MM-DD HH:MM", one-off) or `cron` (5-field, in their time zone, e.g. "15 19 * * 1-5"). instructions say what to do each time.',
      input_schema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['reminder', 'cron', 'watch', 'follow_up', 'brief'] },
          title: { type: 'string' },
          instructions: { type: 'string' },
          at: { type: 'string' },
          cron: { type: 'string' },
        },
        required: ['kind', 'title', 'instructions'],
        additionalProperties: false,
      },
      async run(i) {
        const cron = str(i.cron)
        const next = cron ? nextRun(cron, user.timeZone) : i.at ? localToDate(String(i.at), user.timeZone) : undefined
        if (!next) throw new Error('Give a valid `at` or `cron`.')
        const id = randomUUID()
        await q(`INSERT INTO schedules (id, user_id, kind, title, cron, next_run_at, payload) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
          id, user.id, i.kind, i.title, cron ?? null, next, JSON.stringify({ instructions: i.instructions }),
        ])
        return `Scheduled (id ${id}); next ${next.toLocaleString('en-GB', { timeZone: user.timeZone })} their time.`
      },
    },
    {
      name: 'cancel_schedule',
      description: 'Stop a schedule (a reminder, recurring job, watch, follow-up or brief).',
      input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      async run(i) {
        await q(`UPDATE schedules SET active = false WHERE id = $1 AND user_id = $2`, [i.id, user.id])
        return 'Stopped.'
      },
    },
    {
      name: 'make_page',
      description: 'Make a web page (itinerary, comparison, guide, dashboard, list) and get its link. html is the page body (headings, tables, cards, images); styling is added. Private pages need the person signed in; public ones open for anyone.',
      input_schema: { type: 'object', properties: { title: { type: 'string' }, html: { type: 'string' }, public: { type: 'boolean' } }, required: ['title', 'html'], additionalProperties: false },
      async run(i) {
        const p = await pages.create(user.id, String(i.title), String(i.html), !!i.public)
        return `Page ${p.id}: ${p.url}`
      },
    },
    {
      name: 'edit_page',
      description: 'Change a page in place (same link): new html, title, or public/private.',
      input_schema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, html: { type: 'string' }, public: { type: 'boolean' } }, required: ['id'], additionalProperties: false },
      async run(i) {
        const r = await pages.update(user.id, String(i.id), { ...(i.title ? { title: String(i.title) } : {}), ...(i.html ? { html: String(i.html) } : {}), ...(i.public !== undefined ? { isPublic: !!i.public } : {}) })
        return `Updated: ${r.url}`
      },
    },
    {
      name: 'request_secure_link',
      description: 'Get a secure one-time link for the person to save something you must never see in chat: a login (site name and username/password, optional authenticator), a card, or personal info (address, ID). Send them the link with a short note.',
      input_schema: { type: 'object', properties: { purpose: { type: 'string', enum: ['login', 'card', 'personal'] }, site: { type: 'string' }, task_id: { type: 'string' } }, required: ['purpose'], additionalProperties: false },
      async run(i) {
        const l = await createLink(user.id, i.purpose as 'login' | 'card' | 'personal', { ...(i.site ? { site: i.site } : {}) }, { channel: state.channel ?? null, taskId: str(i.task_id) ?? null })
        return `Link (works once, 24 hours): ${l.url}`
      },
    },
    {
      name: 'list_pages',
      description: 'Pages you made for the person, newest first.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const ps = await pages.list(user.id)
        return ps.length ? ps.map((p) => `${p.id}: ${p.title} (${p.isPublic ? 'public' : 'private'})`).join('\n') : 'None.'
      },
    },
    {
      name: 'end_turn',
      description: 'Finish this turn. Call it after your messages, or alone when nothing is worth saying.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        state.ended = true
        return 'ok'
      },
    },
  ]
}

/** Records that a schedule fired, and computes its next run. */
export async function advanceSchedule(id: string, cron: string | null, timeZone: string) {
  const next = cron ? nextRun(cron, timeZone) : undefined
  await q(`UPDATE schedules SET last_run_at = now(), next_run_at = $2, active = $3 WHERE id = $1`, [id, next ?? null, !!next])
}

