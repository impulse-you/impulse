// A task as the person sees it (shared/task.ts): a row of the tasks list, its page, and the read-only page a link in
// a chat app opens. Built from the task, its decisions and updates, and the doc made for it. Every surface shows the
// same thing because it comes from here.
import { pages } from '../pages/pages.ts'
import { tasks, type Task } from '../db/repo.ts'
import { pageLink } from '../web/hosts.ts'
import { appLink } from './outbox.ts'
import { TASK_LABEL, TASK_OUTCOME, taskCan, type TaskRow, type TaskStatus, type TaskStep, type TaskView } from '../../shared/task.ts'
import type { SourceKind } from '../../shared/doc.ts'

/** The address of a task's page. In a chat app it becomes a view link as the message goes (pages/views.ts). */
export const taskLink = (id: string) => appLink(`/t/${id}`)

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** One line on where it stands, for the list: what it waits for, else what it found, else why it matters. */
function lineOf(t: Task): string | undefined {
  if (t.status === 'waiting_on_user' && t.waitingFor) return clip(t.waitingFor, 140)
  if ((t.status === 'done' || t.status === 'failed') && t.result) return clip(t.result.replace(/\s+/g, ' '), 140)
  return t.why ? clip(t.why, 140) : undefined
}

export async function taskRows(userId: string): Promise<TaskRow[]> {
  const list = await tasks.forPage(userId)
  const docIds = [...new Set(list.map((t) => t.docPageId).filter((x): x is string => !!x))]
  const docs = new Map((await Promise.all(docIds.map((id) => pages.byId(id)))).filter((p) => !!p && p.userId === userId).map((p) => [p!.id, p!.title]))
  return list.map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status as TaskStatus,
    ...(lineOf(t) ? { line: lineOf(t)! } : {}),
    at: t.updatedAt.toISOString(),
    ...(t.docPageId && docs.has(t.docPageId) ? { doc: { id: t.docPageId, title: docs.get(t.docPageId)! } } : {}),
  }))
}

/** One task of theirs as its page shows it, or undefined when it is not theirs. */
export async function taskView(userId: string, id: string): Promise<TaskView | undefined> {
  const t = await tasks.byId(id)
  if (!t || t.userId !== userId) return undefined
  const updates = await tasks.updatesOf(t.id)
  const doc = t.docPageId ? await pages.byId(t.docPageId) : undefined
  const status = t.status as TaskStatus
  return {
    id: t.id,
    title: t.title,
    status,
    ...(lineOf(t) ? { line: lineOf(t)! } : {}),
    at: t.updatedAt.toISOString(),
    ...(t.why ? { why: t.why } : {}),
    ...(t.noticedAt ? { noticedAt: t.noticedAt.toISOString() } : {}),
    steps: Array.isArray(t.steps) ? (t.steps as TaskStep[]).filter((s) => typeof s?.text === 'string').map((s) => ({ text: s.text, ...(s.done ? { done: true } : {}) })) : [],
    ...(t.offer ? { offer: t.offer } : {}),
    updates: updates.map((u) => ({ text: u.text, ...(u.sourceLabel ? { source: { label: u.sourceLabel, ...(u.sourceKind ? { kind: u.sourceKind as SourceKind } : {}) } } : {}), at: u.at.toISOString() })),
    ...(doc && doc.userId === userId ? { doc: { id: doc.id, title: doc.title, url: pageLink(doc) } } : {}),
    ...((status === 'done' || status === 'failed') && t.result ? { result: t.result } : {}),
    ...(status === 'waiting_on_user' && t.waitingFor ? { waitingFor: t.waitingFor } : {}),
    can: taskCan(status),
  }
}

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!)
const day = (iso: string, timeZone: string) => {
  const f = (tz: string) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(iso)).replace(/,/g, '')
  try {
    return f(timeZone)
  } catch {
    return f('UTC')
  }
}

/**
 * The body of a task's read-only page, opened from a link in a chat app (pages/views.ts): the same parts as its page
 * in the app, with no buttons, since nobody is signed in. Starting it is a reply in their chat.
 */
export function taskHtml(v: TaskView, timeZone: string, startInChat: string): string {
  const parts = [`<p class="eyebrow">${esc(TASK_LABEL[v.status])}</p><h1>${esc(v.title)}</h1>`]
  if (v.why) parts.push(`<p class="lede">${esc(v.why)}</p>`)
  if (v.noticedAt) parts.push(`<p class="src">Noticed ${esc(day(v.noticedAt, timeZone))}</p>`)
  if (v.result) parts.push(`<h2>${esc(v.status === 'failed' ? TASK_OUTCOME.failed : TASK_OUTCOME.done)}</h2><p>${esc(v.result)}</p>`)
  if (v.waitingFor) parts.push(`<h2>${esc(TASK_OUTCOME.waiting)}</h2><p>${esc(v.waitingFor)}</p>`)
  if (v.steps.length) parts.push(`<h2>Suggested steps</h2><ul>${v.steps.map((s) => `<li>${esc(s.text)}</li>`).join('')}</ul>`)
  if (v.updates.length) parts.push(`<h2>Decisions and updates</h2><ul>${v.updates.map((u) => `<li><span>${esc(u.text)}</span> <span class="src">(${esc(u.source?.label ?? day(u.at, timeZone))})</span></li>`).join('')}</ul>`)
  if (v.doc) parts.push(`<h2>Resources</h2><ul><li>${esc(v.doc.title)}, a doc Impulse made for this</li></ul>`)
  if (v.offer && v.can.start) parts.push(`<div class="note"><b>Once it starts</b>${esc(v.offer)} ${esc(startInChat)}</div>`)
  return `<div class="doc">${parts.join('')}</div>`
}
