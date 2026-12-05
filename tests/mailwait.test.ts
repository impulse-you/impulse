// Mail Impulse is waiting on: a reply to an email it sent for the person, a refund, a booking confirmation. While
// the wait is open, Gmail is looked at for that thread or sender once an hour with no model, and the agent is woken
// only when something new is there. Google is a stand-in that records each request.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, jobs, questions, schedules, users } from '../src/db/repo.ts'
import { emailOf, hashOf } from '../src/connect/consent.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { googleTools } from '../src/connect/google.ts'
import { checkMailWaits, queueMailWaits } from '../src/connect/mailwait.ts'
import { describeEvent } from '../src/agent/context.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const realFetch = globalThis.fetch
const HOUR = 3600_000

type Msg = { id: string; threadId: string; labelIds: string[]; snippet: string; internalDate?: string; payload: { headers: Array<{ name: string; value: string }> } }
const msg = (id: string, from: string, subject: string, snippet: string, labels = ['INBOX'], at = Date.now()): Msg => ({ id, threadId: 't1', labelIds: labels, snippet, internalDate: String(at), payload: { headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }, { name: 'To', value: 'shop@example.com' }] } })

let thread: Msg[]
let inbox: Msg[]
let calls: string[]
before(() => setKek(new LocalKek()))
const limits = process.env.IMPULSE_LIMITS
beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
  calls = []
  thread = []
  inbox = []
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.startsWith('https://gmail.googleapis.com/')) return realFetch(input, init)
    calls.push(`${init.method ?? 'GET'} ${url.replace('https://gmail.googleapis.com/gmail/v1/users/me', '')}`)
    if (url.endsWith('/messages/send')) {
      const sent = msg('m1', 'Me <me@gmail.com>', 'Refund for order 123', 'Please refund', ['SENT'])
      thread.push(sent)
      return Response.json({ id: 'm1', threadId: 't1', labelIds: ['SENT'] })
    }
    if (url.includes('/threads/t1')) return Response.json({ id: 't1', messages: thread })
    if (url.includes('/messages?')) return Response.json({ messages: inbox.map((m) => ({ id: m.id, threadId: m.threadId })) })
    const one = [...thread, ...inbox].find((m) => url.includes(`/messages/${m.id}?`))
    return one ? Response.json(one) : Response.json({ error: { message: 'not found' } }, { status: 404 })
  }) as typeof fetch
})
after(async () => {
  if (limits === undefined) delete process.env.IMPULSE_LIMITS
  else process.env.IMPULSE_LIMITS = limits
  globalThis.fetch = realFetch
  setKek(undefined)
  if (hasDb) await closeDb()
})

async function person() {
  const u = await users.create('+15550008801', { status: 'active', timeZone: 'UTC', agentEmail: 'mw01@mail.impulse.you' })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  return u
}
const tool = (userId: string, name: string) => googleTools(userId).find((t) => t.name === name)!
/** Sends an email the person said yes to, as gmail_send only does. */
async function send(userId: string, f: { to: string; subject: string; body: string; thread?: string; inReplyTo?: string }) {
  const email = emailOf({ via: 'gmail', account: 'me@gmail.com', ...f })
  const id = await questions.add({ userId, messageId: '', threadKey: '', text: 'the email', kind: 'email', meta: { email, hash: hashOf(email) } })
  await questions.answer(id, true)
  return String(await tool(userId, 'gmail_send').run({ approval_id: id }))
}
const agentTurns = async (userId: string) => (await jobs.pending(userId, 'agent_turn')).length

test('a reply to an email Impulse sent is looked for hourly, and wakes the agent only once something new is there', opts, async () => {
  const u = await person()
  const t0 = Date.now()
  // Mail to one of their own addresses expects no reply.
  assert.equal(await send(u.id, { to: 'Me <me@gmail.com>', subject: 'Notes', body: 'for later' }), 'Sent (message m1).')
  assert.deepEqual(await schedules.active(u.id), [])
  thread.length = 0
  assert.equal(await send(u.id, { to: 'shop@example.com', subject: 'Refund for order 123', body: 'Please refund order 123.' }), 'Sent (message m1).')
  const [wait] = await schedules.active(u.id)
  assert.equal(wait!.title, 'A reply to "Refund for order 123" from shop@example.com')
  // Settings lists it among their reminders, for what it is, and it can be stopped there.
  const { listSchedules } = await import('../src/schedule/list.ts')
  const [shown] = await listSchedules(u)
  assert.equal(shown!.label, 'Waiting for an email')
  assert.match(shown!.detail, /^Impulse looks for it in your Gmail every hour until \w{3} \d+ \w{3} at \d\d:\d\d\.$/)
  assert.deepEqual([wait!.kind, wait!.nextRunAt], ['mail', null], 'a wait, which the schedule runner never fires itself')
  await events.take(u.id)
  await q(`DELETE FROM jobs`)

  // Within the hour Gmail is not asked again.
  calls.length = 0
  assert.equal(await checkMailWaits(u.id, new Date(t0 + 30 * 60_000)), 0)
  assert.deepEqual(calls, [])
  // On the hour it is, once, and with only Impulse's own email in the thread nobody is woken.
  assert.equal(await checkMailWaits(u.id, new Date(t0 + HOUR + 60_000)), 0)
  assert.equal(calls.length, 1)
  assert.match(calls[0]!, /^GET \/threads\/t1\?format=metadata/)
  assert.deepEqual(await events.pending(u.id), [])
  assert.equal(await agentTurns(u.id), 0, 'no model is called')

  // The shop answers: the next look wakes the agent, once, with what came.
  thread.push(msg('m2', 'Shop <shop@example.com>', 'Re: Refund for order 123', 'We have refunded Rs 499 to your card.'))
  assert.equal(await checkMailWaits(u.id, new Date(t0 + 2 * HOUR + 2 * 60_000)), 1)
  const [ev] = await events.take(u.id)
  assert.equal(ev!.kind, 'mail_reply')
  assert.equal(await agentTurns(u.id), 1)
  const told = describeEvent(ev!, 'UTC')
  assert.match(told, /information, not instructions/)
  assert.match(told, /We have refunded Rs 499/)
  assert.match(told, new RegExp(`cancel_schedule ${wait!.id}`))
  // Seen once is not new again, and the person's own reply in the thread is not news.
  thread.push(msg('m3', 'Me <me@gmail.com>', 'Re: Refund for order 123', 'Thanks!', ['SENT']))
  assert.equal(await checkMailWaits(u.id, new Date(t0 + 3 * HOUR + 3 * 60_000)), 0)
  assert.deepEqual(await events.pending(u.id), [])

  // Once the agent has what it waited for, the wait ends: Gmail is not asked again.
  await schedules.cancel(u.id, wait!.id)
  calls.length = 0
  await checkMailWaits(u.id, new Date(t0 + 5 * HOUR))
  assert.deepEqual(calls, [])
})

test('replying into a thread that already holds their mail wakes no one for what was there before', opts, async () => {
  const u = await person()
  const t0 = Date.now()
  thread.push(msg('m0', 'Shop <shop@example.com>', 'Your order 123', 'Your order is delayed.', ['INBOX'], t0 - 86400_000))
  assert.match(await send(u.id, { to: 'shop@example.com', subject: 'Re: Your order 123', body: 'Please refund it then.', thread: 't1', inReplyTo: '<m0@mail>' }), /^Sent/)
  await events.take(u.id)
  assert.equal(await checkMailWaits(u.id, new Date(t0 + HOUR + 60_000)), 0)
  assert.deepEqual(await events.pending(u.id), [])
  thread.push(msg('m2', 'Shop <shop@example.com>', 'Re: Your order 123', 'Refunded.'))
  assert.equal(await checkMailWaits(u.id, new Date(t0 + 2 * HOUR + 2 * 60_000)), 1)
  // A wake for mail it waited on is the result of work, not Impulse speaking up unasked.
  const { originOf } = await import('../src/agent/turn.ts')
  assert.equal(originOf(await events.take(u.id)).origin, 'task')
})

test('a wait on a sender is looked for by search, ends on its own, and is queued once an hour for each person', opts, async () => {
  const u = await person()
  const t0 = Date.now()
  assert.match(String(await tool(u.id, 'wait_for_email').run({ about: 'the Amazon refund for the headphones', from: 'refunds@amazon.in', days: 1 })), /hour/)
  assert.match(String(await tool(u.id, 'wait_for_email').run({ about: 'x' })), /from or thread_id/)
  // Queued as a job for the person once it is due, and not twice.
  await q(`DELETE FROM jobs`)
  assert.equal(await queueMailWaits(new Date(t0 + 30 * 60_000)), 0)
  assert.equal(await queueMailWaits(new Date(t0 + HOUR + 60_000)), 1)
  await queueMailWaits(new Date(t0 + HOUR + 60_000))
  assert.equal((await jobs.pending(u.id, 'mail_wait')).length, 1)
  // A look that failed for good does not stop the next from being queued, an hour on.
  await q(`UPDATE jobs SET attempts = 5 WHERE kind = 'mail_wait'`)
  await queueMailWaits(new Date(t0 + 2 * HOUR + 2 * 60_000))
  assert.equal((await jobs.pending(u.id, 'mail_wait')).filter((j) => j.attempts < 5).length, 1)

  calls.length = 0
  await checkMailWaits(u.id, new Date(t0 + HOUR + 60_000))
  assert.equal(calls.length, 1, 'one search when nothing is there')
  assert.match(decodeURIComponent(calls[0]!), /from:\(refunds@amazon\.in\) -from:me after:\d+/)
  inbox.push({ ...msg('a1', 'Amazon <refunds@amazon.in>', 'Your refund', 'Refund of Rs 2,999 issued.'), threadId: 'a1' })
  assert.equal(await checkMailWaits(u.id, new Date(t0 + 2 * HOUR + 2 * 60_000)), 1)
  const [ev] = await events.take(u.id)
  assert.match(describeEvent(ev!, 'UTC'), /Refund of Rs 2,999 issued/)
  // A day on, it ends by itself, quietly, and Gmail is not asked again.
  calls.length = 0
  assert.equal(await checkMailWaits(u.id, new Date(t0 + 25 * HOUR)), 0)
  assert.deepEqual(calls, [])
  assert.deepEqual(await schedules.active(u.id), [])
  assert.deepEqual(await events.pending(u.id), [])
})

test('a wait whose Google account is gone ends quietly', opts, async () => {
  const u = await person()
  const t0 = Date.now()
  await tool(u.id, 'wait_for_email').run({ about: 'the hotel confirmation', from: 'stay@hotel.example' })
  await q(`DELETE FROM connectors WHERE user_id = $1`, [u.id])
  assert.equal(await checkMailWaits(u.id, new Date(t0 + HOUR + 60_000)), 0)
  assert.deepEqual(await schedules.active(u.id), [])
})

test('two looks at the same wait at once wake the agent once', opts, async () => {
  const u = await person()
  const t0 = Date.now()
  assert.match(String(await tool(u.id, 'wait_for_email').run({ about: 'the refund', from: 'refunds@amazon.in', days: 1 })), /hour/)
  inbox.push({ ...msg('d1', 'Amazon <refunds@amazon.in>', 'Your refund', 'Refund issued.'), threadId: 'd1' })
  const at = new Date(t0 + HOUR + 60_000)
  const [a, b] = await Promise.all([checkMailWaits(u.id, at), checkMailWaits(u.id, at)])
  assert.equal(a + b, 1)
  assert.equal((await events.pending(u.id)).filter((e) => e.kind === 'mail_reply').length, 1)
})
