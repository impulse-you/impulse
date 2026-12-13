// Suggested tasks and a task's page (R2.22): Impulse suggests a task with why, the steps it suggests, what it will do
// once started and the facts it rests on, each with its source. It never runs until the person starts it, on its page
// or by saying so in chat, and once only. Its page is theirs alone; from a chat app it opens read-only.
import { api, fakeDist, hasDb, opts, person, reset, startServer, stopServer, stray, wa, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, tasks, users, type User } from '../src/db/repo.ts'
import { mainTools } from '../src/agent/tools.ts'
import { taskLink } from '../src/agent/taskview.ts'
import { withViewLinks } from '../src/pages/views.ts'
import { pages } from '../src/pages/pages.ts'
import { START_IN_CHAT } from '../shared/task.ts'
import { buildContext } from '../src/agent/context.ts'

before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => assert.deepEqual(stray, [], 'nothing reached a real service'))
after(async () => {
  await stopServer()
  if (hasDb) await closeDb()
})

const tool = (u: User, name: string, state: Record<string, unknown> = {}) => mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp', ...state } as never).find((t) => t.name === name)!
const suggestion = {
  title: 'Get Impulse through Google’s review',
  why: 'Google’s review still needs a homepage line about Google data and answers on its scopes.',
  steps: ['Draft homepage text on Google data', 'Draft answers on why each scope is needed'],
  once_started: "I'll draft the homepage text for Google and report back.",
  facts: [{ text: 'Namecheap asked to verify domain contacts by Dec 10.', label: 'Gmail, 9 Dec', kind: 'mail' }, { text: 'The policy is live and the homepage still lacks a Google line.', label: 'Claude Code, 10 Dec', kind: 'inferred' }],
  instructions: 'Draft the homepage line on Google data and an answer for each scope, then report back with both.',
  fast: true,
}
const runs = async (taskId: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE kind = 'task_run' AND payload->>'taskId' = $1`, [taskId]))[0]!.n

test('a suggested task is kept with its why, steps and sources, and never runs until it is started', opts, async () => {
  const a = await person()
  const out = String(await tool(a.u, 'suggest_task').run(suggestion))
  const id = /Suggested task (\S+):/.exec(out)![1]!
  assert.ok(out.endsWith(taskLink(id)))
  const t = (await tasks.byId(id))!
  assert.deepEqual([t.status, t.why, t.offer, t.fromAccount, t.careful, t.startedBy], ['suggested', suggestion.why, suggestion.once_started, true, false, null])
  assert.equal(await runs(id), 0, 'nothing runs')
  const view = (await api(`/api/tasks/${id}`, { cookie: a.cookie })).data
  assert.equal(view.status, 'suggested')
  assert.deepEqual(view.steps, [{ text: 'Draft homepage text on Google data' }, { text: 'Draft answers on why each scope is needed' }])
  assert.deepEqual(view.updates.map((u: { text: string; source?: { label: string; kind: string } }) => [u.text, u.source?.label, u.source?.kind]), [[suggestion.facts[0]!.text, 'Gmail, 9 Dec', 'mail'], [suggestion.facts[1]!.text, 'Claude Code, 10 Dec', 'inferred']])
  assert.deepEqual(view.can, { start: true, hide: true, done: true, remind: true })
  assert.ok(view.noticedAt)
  const b = await person()
  assert.equal((await api(`/api/tasks/${id}`, { cookie: b.cookie })).status, 404, 'someone else never sees it')
  assert.equal((await api(`/api/tasks/${id}`, { cookie: b.cookie, body: { action: 'start' } })).status, 404)
  assert.equal((await api('/api/tasks')).status, 401)
})

test('at most five suggestions wait at once, and one untouched for two weeks is let go', opts, async () => {
  const a = await person()
  const ids: string[] = []
  for (let i = 0; i < 5; i++) ids.push(/Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run({ ...suggestion, title: `Thing ${i}` })))![1]!)
  assert.match(String(await tool(a.u, 'suggest_task').run({ ...suggestion, title: 'One more' })), /already have 5 suggestions waiting/)
  await q(`UPDATE tasks SET noticed_at = now() - interval '15 days' WHERE id = ANY($1)`, [ids.slice(0, 2)])
  assert.match(String(await tool(a.u, 'suggest_task').run({ ...suggestion, title: 'One more' })), /Suggested task/)
  const states = await q<{ id: string; status: string }>(`SELECT id, status FROM tasks WHERE id = ANY($1) ORDER BY title`, [ids])
  assert.deepEqual(states.map((s) => s.status), ['dismissed', 'dismissed', 'suggested', 'suggested', 'suggested'])
})

test('a suggestion holds nothing that identifies or pays, and one made unasked has a plain title', opts, async () => {
  const a = await person()
  assert.match(String(await tool(a.u, 'suggest_task').run({ ...suggestion, why: 'Card 4111 1111 1111 1111 is due.' })), /a card number/)
  assert.match(String(await tool(a.u, 'suggest_task', { origin: 'checkin', speaksFirst: true }).run({ ...suggestion, title: 'Check the court summons' })), /locked screen.*"summons"/)
  assert.match(String(await tool(a.u, 'suggest_task').run({ ...suggestion, facts: [{ text: 'The lab results say diabetes.', label: 'Gmail', kind: 'mail' }] })), /health detail/)
  assert.match(String(await tool(a.u, 'suggest_task').run({ ...suggestion, doc_id: 'nope' })), /no doc nope/)
  assert.equal((await q<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE user_id = $1`, [a.u.id]))[0]!.n, 0)
})

test('Start runs it once, by the page or by "start" in chat, and says so in the chat', opts, async () => {
  const a = await person()
  await identities.upsert(a.u.id, 'whatsapp', a.u.phone)
  await q(`UPDATE users SET last_user_msg_at = now() WHERE id = $1`, [a.u.id])
  const id = /Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run(suggestion)))![1]!
  const started = await api(`/api/tasks/${id}`, { cookie: a.cookie, body: { action: 'start' } })
  assert.equal(started.status, 200)
  assert.equal(started.data.status, 'running')
  assert.deepEqual(started.data.can, { start: false, hide: false, done: false, remind: false })
  assert.equal(await runs(id), 1)
  assert.equal((await api(`/api/tasks/${id}`, { cookie: a.cookie, body: { action: 'start' } })).status, 409, 'a second tap starts nothing')
  assert.match(String(await tool(a.u, 'start_suggested').run({ task_id: id })), /already under way/)
  assert.equal(await runs(id), 1)
  assert.equal(wa.sent.length, 1)
  assert.match(JSON.stringify(wa.sent[0]), /I've started on .+, and I'll report back here\./)
  // In chat, once.
  const other = /Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run({ ...suggestion, title: 'Compare car insurance renewal options' })))![1]!
  assert.equal(String(await tool(a.u, 'start_suggested').run({ task_id: other })), `Task ${other} started.`)
  assert.equal(await runs(other), 1)
})

test('Hide puts a suggestion away, Done closes it, Remind me sets a reminder for the next morning', opts, async () => {
  const a = await person({ timeZone: 'Asia/Kolkata' })
  const mk = async (title: string) => /Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run({ ...suggestion, title })))![1]!
  const hide = await mk('One')
  const done = await mk('Two')
  const remind = await mk('Three')
  assert.equal((await api(`/api/tasks/${hide}`, { cookie: a.cookie, body: { action: 'hide' } })).data.status, 'dismissed')
  assert.equal((await api(`/api/tasks/${hide}`, { cookie: a.cookie, body: { action: 'hide' } })).status, 409)
  assert.equal((await api(`/api/tasks/${done}`, { cookie: a.cookie, body: { action: 'done' } })).data.status, 'done')
  assert.equal((await api(`/api/tasks/${remind}`, { cookie: a.cookie, body: { action: 'remind' } })).status, 200)
  assert.equal((await api(`/api/tasks/${remind}`, { cookie: a.cookie, body: { action: 'fly' } })).status, 400)
  const [s] = await q<{ kind: string; title: string; next: Date; instructions: string }>(`SELECT kind, title, next_run_at AS next, payload->>'instructions' AS instructions FROM schedules WHERE user_id = $1`, [a.u.id])
  assert.equal(s!.kind, 'reminder')
  assert.equal(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(s!.next), '09:00')
  assert.ok(s!.instructions.includes(taskLink(remind)))
  const list = (await api('/api/tasks', { cookie: a.cookie })).data.items as Array<{ id: string; status: string; line?: string }>
  assert.deepEqual(list.map((r) => r.id).sort(), [done, remind].sort(), 'a hidden suggestion is not listed')
  assert.equal(list.find((r) => r.id === remind)!.line, suggestion.why)
})

test('from a chat app a task opens read-only, with how to start it in chat', opts, async () => {
  const a = await person()
  const doc = await pages.saveDoc(a.u.id, { title: 'Google review notes', doc: { lede: 'x', sections: [{ heading: 'h', items: [{ text: 't' }] }] }, unasked: true }) as { id: string }
  const id = /Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run({ ...suggestion, doc_id: doc.id })))![1]!
  const text = await withViewLinks(a.u.id, `I added one more task to your task page. ${taskLink(id)}`)
  const token = /\/v\/([\w-]+)/.exec(text)![1]!
  const r = await api(`/v/${token}`)
  assert.equal(r.status, 200)
  const html = String(r.data.text)
  for (const part of ['Suggested', 'Suggested steps', 'Decisions and updates', 'Gmail, 9 Dec', 'Google review notes', START_IN_CHAT.replace(/"/g, '&quot;')]) assert.ok(html.includes(part), part)
  assert.doesNotMatch(html, /<button|<form/)
  const b = await person()
  assert.equal(await withViewLinks(b.u.id, taskLink(id)), taskLink(id), 'a link to someone else’s task stays as it is')
  // Hidden is put away: the link sent for it stops opening it.
  assert.equal((await api(`/api/tasks/${id}`, { cookie: a.cookie, body: { action: 'hide' } })).status, 200)
  assert.equal((await api(`/v/${token}`)).status, 404)
})

test('Delete imported data removes a suggestion read from their accounts, and the lines read there', opts, async () => {
  const { deleteImportedData } = await import('../src/web/account.ts')
  const a = await person()
  const fromMail = /Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run(suggestion)))![1]!
  const said = /Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run({ ...suggestion, title: 'Book the window seat', facts: [{ text: 'You like window seats.', label: 'You said so', kind: 'said' }] })))![1]!
  const running = /Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run({ ...suggestion, title: 'Running one' })))![1]!
  await tasks.startSuggested(a.u.id, running)
  await deleteImportedData(a.u.id)
  assert.equal(await tasks.byId(fromMail), undefined)
  assert.ok(await tasks.byId(said))
  const kept = (await tasks.byId(running))!
  assert.deepEqual([kept.why, kept.fromAccount], [null, false], 'work under way stays, without what was read')
  const lines = await q<{ source_kind: string }>(`SELECT source_kind FROM task_updates WHERE user_id = $1 ORDER BY source_kind`, [a.u.id])
  assert.deepEqual(lines.map((l) => l.source_kind), ['inferred', 'said'])
})

test('the export carries each task page, and the agent sees what it suggested', opts, async () => {
  const a = await person()
  const id = /Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run(suggestion)))![1]!
  const { taskFiles } = await import('../src/export/tables.ts')
  const { clock } = await import('../src/export/md.ts')
  const files = await taskFiles((await users.byId(a.u.id))!, clock('UTC'))
  const page = files.find((f) => f.path === 'task-pages.csv')
  assert.ok(page && String(page.content).includes('Gmail, 9 Dec') && String(page.content).includes(suggestion.why))
  const { buildContext } = await import('../src/agent/context.ts')
  const ctx = await buildContext((await users.byId(a.u.id))!, [])
  assert.match(ctx, new RegExp(`Tasks you suggested, waiting for them to start[\\s\\S]*${id}: "${suggestion.title}"`))
})

test('a task link in the chat has a card with its title for its owner, and none for anyone else', opts, async () => {
  const { cardFor } = await import('../src/web/preview.ts')
  const a = await person()
  const b = await person()
  const id = /Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run(suggestion)))![1]!
  const card = await cardFor(taskLink(id), a.u.id)
  assert.deepEqual([card?.title, card?.site], [suggestion.title, 'Impulse'])
  assert.match(String(card?.description), /^Suggested\. Google’s review/)
  assert.equal(await cardFor(taskLink(id), b.u.id), undefined)
})

test('"drop that suggestion" in chat puts it away, and says what really changed', opts, async () => {
  const a = await person()
  const id = /Suggested task (\S+):/.exec(String(await tool(a.u, 'suggest_task').run(suggestion)))![1]!
  const token = /\/v\/([\w-]+)/.exec(await withViewLinks(a.u.id, taskLink(id)))![1]!
  assert.match(String(await tool(a.u, 'cancel_task').run({ task_id: id })), /^Put away/)
  assert.equal((await tasks.byId(id))!.status, 'dismissed')
  assert.equal((await api(`/v/${token}`)).status, 404, 'its sent link stops opening it')
  assert.match(String(await tool(a.u, 'cancel_task').run({ task_id: id })), /already put away/)
  assert.match(String(await tool(a.u, 'list_tasks').run({})), /No tasks/, 'a hidden suggestion is not listed')
  const b = await person()
  assert.match(String(await tool(b.u, 'cancel_task').run({ task_id: id })), /no task/)
})

test('work that just finished stays in view however many suggestions came after it', opts, async () => {
  const a = await person()
  const done = await tasks.create(a.u.id, 'Find a dentist', null, null, 'x', false)
  await tasks.update(done.id, { status: 'done', result: 'Three dentists near you, the first open Saturday.' })
  for (let i = 0; i < 5; i++) await tool(a.u, 'suggest_task').run({ ...suggestion, title: `Thing ${i}` })
  const ctx = await buildContext((await users.byId(a.u.id))!, [])
  assert.match(ctx, /## Recently finished tasks\n- [^\n]*"Find a dentist" — done: Three dentists/)
})

test("a task's page says what it came to, or what it waits for, so one with nothing else on it is never empty", opts, async () => {
  // The owner, 2026-12-14: every task made before task pages had only a title and a result, and its page showed only
  // the title. A finished one shows what it found, one that waits shows what for, on the page and read-only alike.
  const a = await person()
  const done = await tasks.create(a.u.id, 'Find a dentist near the office', null, 'whatsapp', 'x')
  await q(`UPDATE tasks SET status = 'done', result = 'Booked Dr Rao for Thursday at 10, a five minute walk away.' WHERE id = $1`, [done.id])
  const waiting = await tasks.create(a.u.id, 'Renew the passport', null, 'whatsapp', 'x')
  await q(`UPDATE tasks SET status = 'waiting_on_user', waiting_for = 'A photo of the old passport''s first page.' WHERE id = $1`, [waiting.id])
  const page = (await api(`/api/tasks/${done.id}`, { cookie: a.cookie })).data as { result?: string; waitingFor?: string }
  assert.equal(page.result, 'Booked Dr Rao for Thursday at 10, a five minute walk away.')
  const open = (await api(`/api/tasks/${waiting.id}`, { cookie: a.cookie })).data as { result?: string; waitingFor?: string }
  assert.equal(open.waitingFor, 'A photo of the old passport’s first page.'.replace('’', "'"))
  assert.equal(open.result, undefined)
  const token = /\/v\/([\w-]+)/.exec(await withViewLinks(a.u.id, taskLink(done.id)))![1]!
  assert.ok(String((await api(`/v/${token}`)).data.text).includes('Booked Dr Rao for Thursday at 10'), 'the read-only page says it too')
})
