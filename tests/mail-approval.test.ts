// Sending email as the person needs their yes to exactly that email, held in code. On Reddit, Instinct sent an
// email before the person approved it. Here gmail_send and outlook_send send only an email the person was shown
// and said yes to, once, and a changed email needs a new yes. Gmail and Outlook are stand-ins.
import { hasDb, wipe } from './helpers/testdb.ts'
import { blocked, reply, standIn } from './helpers/offline.ts'
import { fakeGmail } from './helpers/gmail.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, messages, pendingQuestions, questions, tasks, users, type User } from '../src/db/repo.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { googleTools } from '../src/connect/google.ts'
import { outlookTools } from '../src/connect/apps.ts'
import { emailApprovalTool } from '../src/connect/approval.ts'
import type { Where } from '../src/connect/consent.ts'
import { allMainTools } from '../src/agent/turn.ts'
import { taskTools } from '../src/agent/task.ts'
import type { BrowserSession } from '../src/agent/browser.ts'
import type { TurnState } from '../src/agent/tools.ts'
import type { Tool } from '../src/agent/claude.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const PHONE = '+12025550191'
let gmail: ReturnType<typeof fakeGmail>
const graph: Array<{ path: string; body: Record<string, any> }> = []
let stopGraph = () => {}

before(() => {
  setKek(new LocalKek())
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
})
beforeEach(async () => {
  if (hasDb) await wipe()
  wa.sent.length = 0
  graph.length = 0
  blocked.length = 0
  process.env.IMPULSE_LIMITS = '0'
  gmail = fakeGmail()
  stopGraph = standIn('graph.microsoft.com', async (req) => {
    graph.push({ path: new URL(req.url).pathname, body: (await req.json()) as Record<string, any> })
    return new Response(null, { status: 202 })
  })
})
afterEach(() => {
  gmail.stop()
  stopGraph()
  delete process.env.IMPULSE_OWN_MAIL_PER_PERSON_PER_DAY
})
after(async () => {
  setKek(undefined)
  setChannels(undefined)
  if (hasDb) await closeDb()
})

const byName = (ts: Tool[]) => Object.fromEntries(ts.map((t) => [t.name, t]))
async function setup() {
  const u = await users.create(PHONE, { status: 'active', country: 'IN', timeZone: 'Asia/Kolkata', agentEmail: 'ma01@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  await q(`UPDATE users SET last_user_msg_at = now(), name = 'Sam Rao' WHERE id = $1`, [u.id])
  await saveTokens(u.id, 'google', { access_token: 'tok-g' }, 'me@gmail.com')
  await saveTokens(u.id, 'outlook', { access_token: 'tok-o' })
  const user = (await users.byId(u.id))!
  const said = { n: 0 }
  const where: Where = { origin: 'reply', channel: 'whatsapp', sent: () => { said.n++ } }
  const tools = byName([...googleTools(user.id), ...outlookTools(user.id), emailApprovalTool(user.id, where, ['gmail', 'outlook'])])
  return { user, tools, said }
}
const approvalOf = (out: unknown) => String(out).match(/approval ([0-9a-f-]{36})/)?.[1] ?? ''
const lunch = { to: 'Raj <raj@example.com>', cc: 'priya@example.com', subject: 'Lunch on Friday', body: 'Hi Raj,\n\nFriday at 1 works for me. See you at Olive.\n\nSam' }
/** The lines Impulse wrote itself around the email: no colons, semicolons or dashes in anything people see. */
const ownLines = (text: string) => [text.split('\n')[0]!, text.split('\n').at(-1)!]

test('an email cannot be sent without a recorded yes', opts, async () => {
  const { user, tools, said } = await setup()
  assert.match(String(await tools.gmail_send!.run({})), /^Not sent/)
  assert.match(String(await tools.gmail_send!.run({ approval_id: randomUUID() })), /^Not sent. there is no approval/i)
  assert.equal(gmail.sent.length, 0)

  const out = await tools.request_email_approval!.run(lunch)
  const id = approvalOf(out)
  assert.ok(id, `an approval was recorded: ${out}`)
  assert.equal(said.n, 1, 'the turn counts the ask as said to them')
  const shown = wa.transcript(PHONE).at(-1)!
  assert.equal(shown, 'Shall I send this email from me@gmail.com?\nTo raj@example.com\nCc priya@example.com\nSubject "Lunch on Friday"\n\nHi Raj,\n\nFriday at 1 works for me. See you at Olive.\n\nSam\n\nReply 👍 to send it, or tell me what to change.')
  for (const line of ownLines(shown)) assert.doesNotMatch(line, /[:;—]/)
  assert.deepEqual(gmail.changes(), [], 'asking sends nothing')
  // A 👍 on that message answers it, as on a purchase approval.
  assert.equal((await pendingQuestions.find(PHONE, wa.sent.at(-1)!.messageId))?.id, id)

  assert.match(String(await tools.gmail_send!.run({ approval_id: id })), /^Not sent. they have not said yes/)
  await questions.answer(id, false)
  assert.match(String(await tools.gmail_send!.run({ approval_id: id })), /^Not sent. they said no/)
  // A yes to an ordinary question, or to a purchase, is not a yes to an email.
  for (const kind of ['confirm', 'purchase']) {
    const other = await questions.add({ userId: user.id, messageId: '', threadKey: '', text: 'Send it?', kind, meta: {} })
    await questions.answer(other, true)
    assert.match(String(await tools.gmail_send!.run({ approval_id: other })), /^Not sent. there is no approval/)
  }
  // Nor is another person's yes.
  const them = await users.create('+12025550192', { status: 'active', agentEmail: 'ma02@mail.impulse.you' })
  const theirs = await questions.add({ userId: them.id, messageId: '', threadKey: '', text: 'x', kind: 'email', meta: (await questions.byId(id))!.meta })
  await questions.answer(theirs, true)
  assert.match(String(await tools.gmail_send!.run({ approval_id: theirs })), /^Not sent. there is no approval/)
  assert.equal(gmail.sent.length, 0)
  assert.deepEqual(blocked, [], 'nothing tried to leave the machine')
})

test('a written yes is recorded only from words they sent after the email was shown', opts, async () => {
  const { user, tools } = await setup()
  const id = approvalOf(await tools.request_email_approval!.run(lunch))
  const state: TurnState = { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' }
  const main = byName(await allMainTools(user, state))
  assert.ok(main.request_email_approval && main.gmail_send && main.outlook_send, 'the agent has the ask and the sends')
  await assert.rejects(main.record_answer!.run({ question_id: id, yes: true }), /in words/)
  await messages.add({ userId: user.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: 'in-yes', replyTo: null, kind: 'text', body: 'yes send it', meta: {}, taskId: null })
  assert.match(String(await main.record_answer!.run({ question_id: id, yes: true })), new RegExp(`gmail_send.*approval_id ${id}`))
  assert.match(String(await tools.gmail_send!.run({ approval_id: id })), /^Sent/)
})

test('a yes for one email sends that email once, and cannot send another', opts, async () => {
  const { tools } = await setup()
  const id = approvalOf(await tools.request_email_approval!.run(lunch))
  await questions.answer(id, true)
  const other = { to: 'boss@example.com', subject: 'Resignation', body: 'I quit.' }
  assert.match(String(await tools.gmail_send!.run({ approval_id: id, ...other })), /^Not sent. this is not the email they said yes to/)
  assert.match(String(await tools.gmail_send!.run({ approval_id: id, to: 'boss@example.com' })), /^Not sent/, 'not even with only the address changed')
  assert.equal(gmail.sent.length, 0)

  assert.match(String(await tools.gmail_send!.run({ approval_id: id })), /^Sent/)
  assert.equal(gmail.sent.length, 1)
  assert.deepEqual({ ...gmail.sent[0] }, { to: 'raj@example.com', cc: 'priya@example.com', bcc: '', subject: 'Lunch on Friday', inReplyTo: '', body: lunch.body })
  assert.match(String(await tools.gmail_send!.run({ approval_id: id })), /^Not sent. that yes was already used/)
  assert.equal(gmail.sent.length, 1, 'one yes sends once')

  // Outlook the same way, and a Gmail yes does not send from Outlook.
  const o = approvalOf(await tools.request_email_approval!.run({ via: 'outlook', ...other }))
  assert.match(wa.transcript(PHONE).at(-1)!, /^Shall I send this email from your Outlook\?\nTo boss@example\.com\nSubject "Resignation"\n\nI quit\.\n\nReply 👍/)
  assert.match(String(await tools.outlook_send!.run({ approval_id: o })), /^Not sent. they have not said yes/)
  await questions.answer(o, true)
  const g = approvalOf(await tools.request_email_approval!.run(lunch))
  await questions.answer(g, true)
  assert.match(String(await tools.outlook_send!.run({ approval_id: g })), /^Not sent/)
  assert.match(String(await tools.gmail_send!.run({ approval_id: o })), /^Not sent/)
  assert.equal(graph.length, 0)
  assert.match(String(await tools.outlook_send!.run({ approval_id: o })), /^Sent/)
  assert.deepEqual(graph.map((c) => [c.path, c.body.message.subject, c.body.message.toRecipients]), [['/v1.0/me/sendMail', 'Resignation', [{ emailAddress: { address: 'boss@example.com' } }]]])
  assert.match(String(await tools.outlook_send!.run({ approval_id: o })), /already used/)
  assert.equal(graph.length, 1)

  // Past their own daily limit nothing is sent, and the yes is kept for later.
  delete process.env.IMPULSE_LIMITS
  process.env.IMPULSE_OWN_MAIL_PER_PERSON_PER_DAY = '1'
  assert.match(String(await tools.gmail_send!.run({ approval_id: g })), /^Sent/)
  const h = approvalOf(await tools.request_email_approval!.run(other))
  await questions.answer(h, true)
  assert.match(String(await tools.gmail_send!.run({ approval_id: h })), /^Not sent. today's limit/)
  assert.notEqual(((await questions.byId(h))!.meta as { used?: boolean }).used, true)
})

test('a changed body needs a new yes, and so does a draft changed after the yes', opts, async () => {
  const { tools } = await setup()
  const id = approvalOf(await tools.request_email_approval!.run(lunch))
  await questions.answer(id, true)
  assert.match(String(await tools.gmail_send!.run({ approval_id: id, body: `${lunch.body}\nP.S. bring the contract` })), /^Not sent. this is not the email they said yes to/)
  // Spaces at the ends of lines and Windows line endings are the same email.
  assert.match(String(await tools.gmail_send!.run({ approval_id: id, body: lunch.body.replace(/\n/g, '  \r\n') })), /^Sent/)

  const changed = approvalOf(await tools.request_email_approval!.run({ ...lunch, body: `${lunch.body}\nP.S. bring the contract` }))
  assert.notEqual(changed, id)
  await questions.answer(changed, true)
  assert.match(String(await tools.gmail_send!.run({ approval_id: changed })), /^Sent/)
  assert.match(gmail.sent.at(-1)!.body, /P\.S\. bring the contract$/)

  // A draft: shown as it stands in Gmail, and sent from Drafts only if it still says that.
  const made = String(await tools.gmail_draft!.run({ to: 'lee@example.com', subject: 'Invoice 114', body: 'Hi Lee, the invoice is attached.' }))
  const draft = made.match(/Draft (\S+) saved/)![1]!
  assert.match(made, /request_email_approval with draft_id/)
  const d = approvalOf(await tools.request_email_approval!.run({ draft_id: draft }))
  assert.match(wa.transcript(PHONE).at(-1)!, /To lee@example\.com\nSubject "Invoice 114"\n\nHi Lee, the invoice is attached\./)
  await questions.answer(d, true)
  gmail.editDraft(draft, { to: 'lee@example.com', subject: 'Invoice 114', body: 'Hi Lee, the invoice is attached. Please pay twice.' })
  const sentBefore = gmail.sent.length
  assert.match(String(await tools.gmail_send!.run({ approval_id: d })), /^Not sent. the draft has changed since they said yes/)
  assert.equal(gmail.sent.length, sentBefore)
  const again = approvalOf(await tools.request_email_approval!.run({ draft_id: draft }))
  await questions.answer(again, true)
  assert.match(String(await tools.gmail_send!.run({ approval_id: again })), /^Sent/)
  assert.deepEqual([gmail.sent.at(-1)!.draft, gmail.sent.at(-1)!.body], [draft, 'Hi Lee, the invoice is attached. Please pay twice.'], 'sent from Drafts, as it now stands')

  // A file attached in Gmail after the yes is part of the email too: it needs a new yes, and is shown.
  const withFile = String(await tools.gmail_draft!.run({ to: 'lee@example.com', subject: 'Contract', body: 'Signed copy attached.' })).match(/Draft (\S+) saved/)![1]!
  const f = approvalOf(await tools.request_email_approval!.run({ draft_id: withFile }))
  await questions.answer(f, true)
  gmail.editDraft(withFile, { to: 'lee@example.com', subject: 'Contract', body: 'Signed copy attached.', files: [{ name: 'passport.pdf', size: 81920 }] })
  assert.match(String(await tools.gmail_send!.run({ approval_id: f })), /^Not sent. the draft has changed/)
  const f2 = approvalOf(await tools.request_email_approval!.run({ draft_id: withFile }))
  assert.match(wa.transcript(PHONE).at(-1)!, /Subject "Contract"\nAttached passport\.pdf \(80 KB\)\n\nSigned copy attached\./)
  assert.ok(f2)

  // The same email already sitting in Drafts is sent from there, so no copy is left behind.
  const twin = String(await tools.gmail_draft!.run({ to: 'kim@example.com', subject: 'Keys', body: 'Keys are with the guard.' })).match(/Draft (\S+) saved/)![1]!
  const k = approvalOf(await tools.request_email_approval!.run({ to: 'kim@example.com', subject: 'Keys', body: 'Keys are with the guard.' }))
  await questions.answer(k, true)
  assert.match(String(await tools.gmail_send!.run({ approval_id: k })), /^Sent/)
  assert.equal(gmail.sent.at(-1)!.draft, twin)
  assert.equal(gmail.drafts.has(twin), false)
})

test('a reply in a thread they asked Impulse to answer still needs the yes, and goes into that thread', opts, async () => {
  const { tools } = await setup()
  gmail.add({ id: 'm1', from: 'Raj <raj@example.com>', subject: 'Catch up next week?', body: 'Tuesday?' })
  const id = approvalOf(await tools.request_email_approval!.run({ to: 'raj@example.com', subject: 'Re: Catch up next week?', body: 'Wednesday at 3 works.', reply_to_id: 'm1' }))
  assert.match(wa.transcript(PHONE).at(-1)!, /Subject "Re: Catch up next week\?"\nA reply in the thread "Catch up next week\?"\n\nWednesday at 3 works\./)
  assert.match(String(await tools.gmail_send!.run({ approval_id: id })), /^Not sent. they have not said yes/)
  await questions.answer(id, true)
  assert.match(String(await tools.gmail_send!.run({ approval_id: id })), /^Sent/)
  assert.deepEqual([gmail.sent[0]!.threadId, gmail.sent[0]!.inReplyTo], ['t-m1', '<m1@mail.example>'])
})

test('an account that is not theirs is refused at the ask, and a failed send says the yes is used', opts, async () => {
  const { tools } = await setup()
  assert.match(String(await tools.request_email_approval!.run({ ...lunch, account: 'someone@else.example' })), /^Not shown. someone@else\.example is not one of their connected Google accounts/)
  assert.equal(wa.sent.length, 0, 'nothing was shown')
  const id = approvalOf(await tools.request_email_approval!.run(lunch))
  await questions.answer(id, true)
  gmail.refuseSend = true
  assert.match(String(await tools.gmail_send!.run({ approval_id: id })), /^Sending failed after their yes was used .*check their Sent mail/)
  gmail.refuseSend = false
  assert.match(String(await tools.gmail_send!.run({ approval_id: id })), /already used/, 'never sent twice on one yes')
})

test('a long email is shown in part, and the yes still covers all of it', opts, async () => {
  const { tools } = await setup()
  const body = Array.from({ length: 400 }, (_, n) => `word${n}`).join(' ')
  const id = approvalOf(await tools.request_email_approval!.run({ to: 'raj@example.com', subject: 'Notes', body }))
  const shown = wa.transcript(PHONE).at(-1)!
  assert.ok(shown.length < 1600, 'one message on every channel')
  assert.match(shown, /…\n\(and \d+ more words\)\n\nReply 👍 to send it/)
  await questions.answer(id, true)
  assert.match(String(await tools.gmail_send!.run({ approval_id: id })), /^Sent/)
  assert.equal(gmail.sent[0]!.body, body)
})

test('in a task, asking stops the task, and their yes resumes it with the approval to send', opts, async () => {
  const { user } = await setup()
  const task = await tasks.create(user.id, 'Reply to Raj', 'in-1', 'whatsapp', 'Tell Raj Friday at 1 works.')
  // The task's own tools, as a task run gets them.
  const state = { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false }
  const session = { page: async () => { throw new Error('no browser in this test') }, secrets: new Set<string>(), secretFields: [], screenshots: [], close: async () => {}, open: false } as unknown as BrowserSession
  const own = byName(await taskTools(user, task, session, state))
  assert.ok(own.gmail_send && own.gmail_cleanup, 'a task has the sends and the clean-up')
  const out = String(await own.request_email_approval!.run(lunch))
  assert.match(out, /Stop now/)
  const id = approvalOf(out)
  assert.equal(state.stop, true, 'the run stops at the ask')
  assert.deepEqual([(await tasks.byId(task.id))!.status, (await tasks.byId(task.id))!.waitingFor], ['waiting_on_user', 'their yes to the email to raj@example.com, "Lunch on Friday"'])
  assert.equal((await questions.byId(id))!.taskId, task.id)
  const { applyAnswer } = await import('../src/agent/answers.ts')
  assert.deepEqual(await applyAnswer(id, true), { resumed: true, kind: 'email' })
  const [job] = await q<{ payload: { resume: string } }>(`SELECT payload FROM jobs WHERE kind = 'task_run' ORDER BY created_at DESC LIMIT 1`)
  assert.match(job!.payload.resume, new RegExp(`APPROVED .*email.*approval_id ${id}`))
})
