// A choice card (R14.22): a few options, each with why, and "Not yet". The pick is the go-ahead for that option only,
// answered once in code: a tap on the card, WhatsApp's list, the option's number or its name, or "not yet". A task
// waiting on it is resumed with the pick; otherwise Impulse is woken with it.
import { api, fakeDist, hasDb, opts, person, reset, startServer, stopServer, stray, wa, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, tasks, users, type User } from '../src/db/repo.ts'
import { mainTools } from '../src/agent/tools.ts'
import { answerChoice, choiceAnswered, pickOf } from '../src/agent/choice.ts'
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

const options = [{ label: 'Yogesh, Mon 8:20 PM', reason: 'Investor pitch mentor, two days before your call.' }, { label: 'Yogesh, Mon 8:40 PM', reason: 'Same mentor, 20 minutes later.' }, { label: 'Nrupul, Tue 8:00 PM', reason: 'Tech and finance mentor, one day before your call.' }]
const ask = (u: User, extra: Record<string, unknown> = {}) => mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' } as never).find((t) => t.name === 'ask_choice')!.run({ question: 'Which mentor slot should I book for you?', options, go_ahead: 'book that slot on Leap’s page', ...extra })
async function onWhatsApp() {
  const a = await person()
  await identities.upsert(a.u.id, 'whatsapp', a.u.phone)
  await q(`UPDATE users SET last_user_msg_at = now() WHERE id = $1`, [a.u.id])
  return { ...a, u: (await users.byId(a.u.id))! }
}

test('a reply picks by number, by name exactly, or says not yet; anything else is not an answer', () => {
  assert.equal(pickOf('2', options), 1)
  assert.equal(pickOf(' #3. ', options), 2)
  assert.equal(pickOf('nrupul, tue 8:00 pm', options), 2)
  assert.equal(pickOf('Not yet.', options), null)
  assert.equal(pickOf('4', options), undefined)
  assert.equal(pickOf('the first one', options), undefined)
})

test('asking sends the options with their reasons, as WhatsApp’s list and as numbered words', opts, async () => {
  const a = await onWhatsApp()
  const out = String(await ask(a.u))
  assert.match(out, /^Asked/, out)
  const id = /choice (\S+)\)/.exec(out)![1]!
  const sent = wa.sent[0]!.message as unknown as { text: string; choices: { prompt: string; options: Array<{ id: string; title: string; description?: string }> } }
  assert.match(sent.text, /1\. Yogesh, Mon 8:20 PM\. Investor pitch mentor, two days before your call\.\n2\. /)
  assert.match(sent.text, /or "not yet"\.$/)
  assert.deepEqual(sent.choices.options.map((o) => o.id), [`${id}:0`, `${id}:1`, `${id}:2`])
  const [stored] = await q<{ kind: string; text: string; answer: boolean | null }>(`SELECT kind, text, answer FROM questions WHERE id = $1`, [id])
  assert.deepEqual(stored, { kind: 'choice', text: 'Which mentor slot should I book for you?', answer: null })
  assert.match(String(await mainTools(a.u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' } as never).find((t) => t.name === 'ask_choice')!.run({ question: 'x', options: [options[0]], go_ahead: 'y' })), /2 to 6 options/)
})

test('a pick in the chat answers it once and wakes Impulse with the go-ahead for that option only', opts, async () => {
  const a = await onWhatsApp()
  const id = /choice (\S+)\)/.exec(String(await ask(a.u)))![1]!
  assert.equal(await choiceAnswered(a.u.id, 'sounds good'), undefined, 'not an answer')
  const picked = (await choiceAnswered(a.u.id, '3'))!
  assert.deepEqual(picked, { id, pick: 2 })
  assert.equal(await answerChoice(a.u.id, id, picked.pick, 'wamid.IN1'), true)
  assert.equal(await answerChoice(a.u.id, id, 0), false, 'once')
  assert.equal(await choiceAnswered(a.u.id, '1'), undefined, 'nothing open now')
  const [e] = await q<{ id: string; kind: string; payload: Record<string, unknown>; createdAt: Date }>(`SELECT id, kind, payload, created_at AS "createdAt" FROM events WHERE user_id = $1 AND kind = 'answer'`, [a.u.id])
  assert.deepEqual([e!.payload.kind, e!.payload.chose, e!.payload.yes], ['choice', 'Nrupul, Tue 8:00 PM', true])
  const ctx = await buildContext(a.u, [e as never])
  assert.match(ctx, new RegExp(`chose "Nrupul, Tue 8:00 PM" for choice ${id}\\. That is their go-ahead for that option only`))
})

test('a task waiting on the choice is resumed with the pick; "not yet" resumes it to do nothing', opts, async () => {
  const a = await onWhatsApp()
  const t = await tasks.create(a.u.id, 'Book a mentor slot', null, 'whatsapp', 'Book a slot.', true)
  const id = /choice (\S+)\)/.exec(String(await ask(a.u, { task_id: t.id })))![1]!
  assert.equal((await tasks.byId(t.id))!.status, 'waiting_on_user')
  await answerChoice(a.u.id, id, 0)
  const [job] = await q<{ payload: { resume: string } }>(`SELECT payload FROM jobs WHERE kind = 'task_run' AND payload->>'taskId' = $1`, [t.id])
  assert.match(job!.payload.resume, /chose "Yogesh, Mon 8:20 PM" .* go-ahead to book that slot on Leap’s page, for that option only/)
  const t2 = await tasks.create(a.u.id, 'Another', null, 'whatsapp', 'x', true)
  const id2 = /choice (\S+)\)/.exec(String(await ask(a.u, { task_id: t2.id })))![1]!
  await answerChoice(a.u.id, id2, null)
  const [job2] = await q<{ payload: { resume: string } }>(`SELECT payload FROM jobs WHERE kind = 'task_run' AND payload->>'taskId' = $1`, [t2.id])
  assert.match(job2!.payload.resume, /said "not yet"/)
})

test('the card is answered from the app or the web, once, and only by its person', opts, async () => {
  const a = await onWhatsApp()
  const id = /choice (\S+)\)/.exec(String(await ask(a.u)))![1]!
  const seen = await api(`/api/questions/${id}`, { cookie: a.cookie })
  assert.deepEqual([seen.data.text, seen.data.options.length, seen.data.answered], ['Which mentor slot should I book for you?', 3, false])
  const b = await person()
  assert.equal((await api(`/api/questions/${id}`, { cookie: b.cookie })).status, 404)
  assert.equal((await api(`/api/questions/${id}`, { cookie: a.cookie, body: { pick: 7 } })).status, 400)
  const r = await api(`/api/questions/${id}`, { cookie: a.cookie, body: { pick: 1 } })
  assert.deepEqual([r.status, r.data.answered, r.data.chose], [200, true, 1])
  assert.equal((await api(`/api/questions/${id}`, { cookie: a.cookie, body: { pick: null } })).status, 409)
  const [m] = await q<{ meta: { card?: unknown } }>(`SELECT meta FROM messages WHERE user_id = $1 AND direction = 'out'`, [a.u.id])
  assert.deepEqual(m!.meta.card, { kind: 'choice', question: id }, 'the message carries the card, by its question alone')
})
