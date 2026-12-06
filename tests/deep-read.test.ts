// The first read of a Google account (connect/read.ts): in steps, each its own job and each with a version, so a
// failure retries only that step and a better step reaches everyone by raising its version. Google is a stand-in
// for each of its APIs and the model is scripted, answering each kind of read by what it is asked.
import { calls, hasDb, jsonResponse, on, opts, person, reset, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, jobs, memory, users, type Job } from '../src/db/repo.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { CUT_OFF, REFUSE, ScriptedModel, uninstall, type BatchRequest, type Request } from './helpers/model.ts'
import { batchPass } from '../src/agent/batch.ts'
import { runQueued } from './helpers/jobs.ts'
import '../src/connect/wire.ts'
import { observeJob } from '../src/connect/observe.ts'
import { firstLook, granted, learnFromRead, queueReads, READ_JOB, READ_STEP_JOB, READ_STEPS, readJob, readsBehind, readGen, runStep, sourceOf, SUMMARY_CHARS, versionsOf } from '../src/connect/read.ts'
import { addressesIn, MAIL_CAP, MAIL_LINES, personName, sameName } from '../src/connect/readsteps.ts'
import { dayBefore } from '../src/connect/birthdays.ts'
import { buildContext } from '../src/agent/context.ts'
import { fireDue } from '../src/worker.ts'
import { deleteImportedData } from '../src/web/account.ts'
import { exportOf } from './helpers/export.ts'
import { keepCase } from '../src/improve/cases.ts'

const saved = { ...READ_STEPS }
beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  Object.assign(READ_STEPS, saved)
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  Object.assign(READ_STEPS, saved)
  if (hasDb) await closeDb()
})

type Json = Record<string, any>

/** A whole Google account as stand-ins: Gmail with paging, Calendar, Contacts, Tasks and Drive. */
function google(o: { inbox?: number; sent?: Array<{ to: string; subject: string; snippet?: string }>; contacts?: Json[]; groups?: Json[]; calendar?: Json[]; tasks?: Json[]; files?: Json[]; signature?: string } = {}) {
  const inbox = Array.from({ length: o.inbox ?? 3 }, (_, i) => ({ id: `in${i}`, subject: `Your order ${i} is delivered`, from: 'orders@shop.example' }))
  const sent = (o.sent ?? []).map((m, i) => ({ id: `out${i}`, ...m }))
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages?', (req) => {
    const url = new URL(req.url)
    const list = /in:sent/.test(url.searchParams.get('q') ?? '') ? sent : inbox
    const max = Number(url.searchParams.get('maxResults'))
    const from = Number(url.searchParams.get('pageToken') ?? 0)
    assert.ok(max <= 500, 'Gmail lists at most 500 a page')
    return jsonResponse({ messages: list.slice(from, from + max).map((m) => ({ id: m.id })), ...(from + max < list.length ? { nextPageToken: String(from + max) } : {}) })
  })
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages/', (req) => {
    const id = new URL(req.url).pathname.split('/').pop()!
    const m = [...inbox, ...sent].find((x) => x.id === id) as Json
    assert.match(req.url, /format=metadata/, 'never a body')
    const headers = [{ name: 'Subject', value: m.subject }, { name: 'From', value: m.from ?? 'Me <me@gmail.com>' }, { name: 'Date', value: 'Tue, 1 Dec 2026 10:00:00 +0000' }, ...(m.to ? [{ name: 'To', value: m.to }] : [])]
    return jsonResponse({ id, threadId: `t-${id}`, snippet: m.snippet ?? `about ${m.subject}`, payload: { headers } })
  })
  on('https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs', () => jsonResponse({ sendAs: [{ sendAsEmail: 'me@gmail.com', isPrimary: true, signature: o.signature ?? '' }] }))
  on('https://www.googleapis.com/calendar/v3/', () => jsonResponse({ items: o.calendar ?? [] }))
  on('https://people.googleapis.com/v1/contactGroups', () => jsonResponse({ contactGroups: o.groups ?? [{ resourceName: 'contactGroups/starred', groupType: 'SYSTEM_CONTACT_GROUP', name: 'starred' }] }))
  on('https://people.googleapis.com/v1/people/me/connections', () => jsonResponse({ connections: o.contacts ?? [] }))
  on('https://tasks.googleapis.com/tasks/v1/users/@me/lists', () => jsonResponse({ items: [{ id: 'list1', title: 'My Tasks' }] }))
  on('https://tasks.googleapis.com/tasks/v1/lists/', () => jsonResponse({ items: o.tasks ?? [] }))
  on('https://www.googleapis.com/drive/v3/files', () => jsonResponse({ files: o.files ?? [] }))
}

/** The model, answering each kind of read by what it is asked; `over` replaces an answer. */
function model(over: Record<string, unknown> = {}) {
  const answer = (r: Request) => {
    const system = String(r.system)
    const pick = (k: string, d: unknown) => (k in over ? over[k] : d)
    if (/past mail \(sender/.test(system)) return pick('mail', { observations: [{ text: 'Ordered groceries on 3 Nov' }], orders: [] })
    if (/how a person writes email/.test(system)) return pick('sent', { people: [{ name: 'Anjali Rao', text: 'Writes to Anjali Rao most weeks, a colleague' }], sign_off: 'Cheers, V', tone: 'Short and warm.', learned: ['You sign off with Cheers, V'] })
    if (/routines and the people/.test(system)) return pick('calendar', { routines: [{ text: 'Yoga every Tuesday at 19:00' }], people: [], home: '', work: '', learned: ['Yoga every Tuesday at 19:00'] })
    if (/titles and dates of the documents/.test(system)) return pick('drive', { projects: [{ text: 'Planning a trip to Japan in April' }], learned: [] })
    if (/what a personal assistant now knows/.test(system)) return pick('summary', { summary: 'Close to Anjali. Does yoga on Tuesdays. Planning a trip to Japan.' })
    if (/travel profile/.test(system)) return { seat: '', meal: '', airlines: '', hotel_areas: '', loyalty: [] }
    if (/study what a person actually did/.test(system)) return { patterns: [] }
    if (/planning helpful offers/.test(system)) return { offers: [] }
    if (/recent email and calendar/.test(system)) return { observations: [], highlight: '' }
    if (/the profile a personal assistant keeps/.test(system)) return pick('profile', { profile: 'Close to Anjali (from their sent mail).' })
    throw new Error(`no answer for ${system.slice(0, 80)}`)
  }
  const m = new ScriptedModel([], Array.from({ length: 400 }, () => answer)).install()
  // A rerun's calls go through the Message Batches API (read.ts runStep with later): answered the same way.
  m.batches.answers.push(...Array.from({ length: 400 }, () => (r: BatchRequest) => answer(r.params)))
  return m
}
/** Answers every batch made so far, as the API would, and runs what the answers start, as the workers would. */
async function answerBatches(m: ScriptedModel) {
  await batchPass()
  for (const b of m.batches.made) if (!m.batches.gone.has(b.id)) m.batches.end(b.id)
  await batchPass()
  await runQueued(READ_STEP_JOB)
}
const asked = (m: ScriptedModel, re: RegExp) => m.decisions.filter((d) => re.test(String(d.system)))
const job = (userId: string, payload: Record<string, unknown>, attempts = 1): Job => ({ id: `j-${Math.random()}`, kind: READ_JOB, userId, payload, attempts }) as Job
/** Runs the person's read jobs until none is waiting, as the workers would. */
async function drainReads(userId: string) {
  for (let n = 0; n < 20; n++) {
    const [next] = await jobs.pending(userId, READ_JOB)
    if (!next) return n
    await readJob(next)
    await q(`UPDATE jobs SET done_at = now() WHERE id = $1`, [next.id])
  }
  throw new Error('the read never ended')
}
const connector = async (userId: string) => (await q<{ id: string; read_gen: number; read_retry_at: Date | null }>(`SELECT id, read_gen, read_retry_at FROM connectors WHERE user_id = $1`, [userId]))[0]!
const sourced = (userId: string) => q<{ kind: string; subject: string | null; text: string; source: string }>(`SELECT kind, subject, text, source FROM memory_notes WHERE user_id = $1 AND source IS NOT NULL ORDER BY source, text`, [userId])

test('the year of mail is read page after page past 400, up to the cap, from headers and snippets only', opts, async () => {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  google({ inbox: MAIL_CAP + 200 })
  const m = model()
  assert.equal((await runStep(u.id, 'me@gmail.com', 'mail')).status, 'ran')
  const lists = calls.filter((c) => c.url.includes('/messages?') && /receipt/.test(c.url))
  assert.equal(lists.length, 3, '500, 500, then 500 of the rest')
  const read = new Set(calls.map((c) => c.url.match(/\/messages\/in(\d+)/)?.[1]).filter(Boolean).map(Number))
  assert.deepEqual([read.size, Math.max(...read)], [MAIL_CAP, MAIL_CAP - 1], 'the newest 1,500, and none past the cap')
  const chunks = asked(m, /past mail \(sender/)
  assert.equal(chunks.length, Math.ceil(MAIL_CAP / MAIL_LINES))
  assert.equal(chunks.reduce((n, d) => n + String(d.messages[0]!.content).split('\n').length, 0), MAIL_CAP)
  assert.match(String(chunks[0]!.system), /Never write an ID, passport, card or account number/)
})

test('a new connection reads the quick steps at once, tells the agent what it learned, then reads the rest as jobs', opts, async () => {
  const { u } = await person({ timeZone: 'Asia/Kolkata' })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  google({
    contacts: [
      { resourceName: 'people/c1', names: [{ displayName: 'Anjali Rao' }], birthdays: [{ date: { month: 3, day: 14 } }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } }] },
      { resourceName: 'people/c2', names: [{ displayName: 'Shop Person' }] },
    ],
    calendar: [{ summary: 'Yoga', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'], start: { dateTime: '2026-01-06T19:00:00+05:30' } }],
    tasks: [{ title: 'Renew car insurance', due: '2026-12-20T00:00:00.000Z' }],
    files: [{ name: 'Japan trip April', mimeType: 'application/vnd.google-apps.spreadsheet', modifiedByMeTime: '2026-12-01T10:00:00Z' }],
    sent: [1, 2, 3].map((i) => ({ to: 'Anjali Rao <anjali@studio.example>', subject: `Draft ${i}`, snippet: 'Looks good. Cheers, V' })),
  })
  const m = model()
  await observeJob({ id: 'o', kind: 'observe', userId: u.id, payload: { provider: 'google', announce: true, account: 'me@gmail.com' }, attempts: 1 } as Job)
  const [told] = (await events.take(u.id)).filter((e) => e.kind === 'connection')
  assert.deepEqual((told!.payload as { learned?: string[] }).learned, ['Yoga every Tuesday at 19:00', 'one open to-do in Google Tasks, such as "Renew car insurance"'])
  const said = await buildContext((await users.byId(u.id))!, [told!])
  assert.match(said, /Learned from it about them: Yoga every Tuesday at 19:00/)
  // Used quietly: reading someone's own mail back to them right after they connect feels like being watched.
  assert.match(said, /Use this quietly, never recite it to them\./)
  assert.doesNotMatch(said, /mention a couple of these/)
  // The quick steps are read; mail and sent wait for their job, which the pass will not queue a second time.
  const c = await connector(u.id)
  assert.deepEqual([...(await versionsOf(c.id)).keys()].sort(), ['calendar', 'drive', 'tasks'])
  assert.equal(c.read_gen, readGen())
  assert.equal(await queueReads(), 0)
  assert.equal(asked(m, /past mail \(sender/).length, 0, 'the year of mail is not read before the first message')
  // The job reads sent, then contacts (now that it knows who they write to), then mail, a job each, then learns once.
  assert.equal(await drainReads(u.id), 4)
  assert.deepEqual([...(await versionsOf(c.id)).keys()].sort(), ['calendar', 'contacts', 'drive', 'mail', 'sent', 'tasks'])
  assert.equal(asked(m, /study what a person actually did/).length, 1, 'habits learned once, at the end')
  assert.equal(asked(m, /what a personal assistant now knows/).length, 1)
  const notes = await sourced(u.id)
  assert.deepEqual(notes.map((n) => [n.source.split(':')[1], n.kind, n.subject]), [
    ['calendar', 'fact', 'routine'],
    ['contacts', 'person', 'Anjali Rao'],
    ['drive', 'fact', 'projects'],
    ['mail', 'observation', 'history'],
    ['sent', 'preference', 'email tone'],
    ['sent', 'preference', 'email sign-off'],
    ['sent', 'person', 'Anjali Rao'],
    ['summary', 'summary', null],
    ['tasks', 'observation', 'to-do'],
  ])
  assert.equal(notes.find((n) => n.source.startsWith('google:contacts'))!.text, 'Anjali Rao is a starred contact. Birthday 14 March.')
  // Who they write to is counted in code; the model only names the counts.
  assert.match(String(asked(m, /how a person writes email/)[0]!.messages[0]!.content), /- Anjali Rao <studio\.example> \| 3 \| Draft 1; Draft 2; Draft 3/)
  assert.ok(calls.every((c) => !/alt=media|export|format=full|format=raw/.test(c.url)), 'no file and no mail body is read')
})

test('each step runs once per version; raising one version reruns only that step, for everyone, with no note twice', opts, async () => {
  const { u } = await person()
  // Reruns go to people really active (connect/read.ts claimReads): this person wrote today.
  await users.touch(u.id, 'user')
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  google({ sent: [1, 2, 3].map((i) => ({ to: 'anjali@studio.example', subject: `Hi ${i}` })) })
  const m = model()
  assert.equal(await queueReads(), 1)
  await drainReads(u.id)
  const before = await sourced(u.id)
  const sentAsks = asked(m, /how a person writes email/).length
  assert.equal(sentAsks, 1)
  // Nothing is behind: the pass takes nobody, and a job run again reads nothing.
  assert.equal(await queueReads(), 0)
  await readJob(job(u.id, { account: 'me@gmail.com' }))
  assert.equal(asked(m, /how a person writes email/).length, 1)
  // A better sent step.
  READ_STEPS.sent = saved.sent + 1
  assert.equal(await readsBehind(), 1)
  assert.equal(await queueReads(), 1)
  await drainReads(u.id)
  // A rerun's model call goes through a batch, at half price: answered, it finishes the step and the read goes on.
  assert.equal(asked(m, /how a person writes email/).length, 1, 'not asked at once')
  await answerBatches(m)
  await drainReads(u.id)
  assert.equal(m.batches.made.flatMap((b) => b.requests).filter((r) => /how a person writes email/.test(String(r.params.system))).length, 1, 'sent is read again, in a batch')
  assert.equal(asked(m, /past mail \(sender/).length, 1, 'mail is not')
  assert.deepEqual(await sourced(u.id), before, 'the same notes, each once')
  assert.equal((await versionsOf((await connector(u.id)).id)).get('sent'), saved.sent + 1)
  assert.equal(await readsBehind(), 0)
})

test('sent mail never makes the person themselves, or a one-letter name, into someone they write to', opts, async () => {
  assert.equal(personName('Priya Shah', 'ps@x.example'), 'Priya Shah', 'the name their mail gives them')
  assert.equal(personName('', 'anjali.rao@studio.example'), 'Anjali Rao', 'else the readable part of the address')
  assert.equal(personName('', 'v@x.example'), undefined, 'never one letter')
  assert.equal(personName('P', 'p7@x.example'), undefined)
  assert.equal(personName('', 'jo_smith99@x.example'), 'Jo Smith')
  assert.deepEqual(addressesIn('anjali.rao@studio.example, "Priya Shah" <ps@x.example>, Jo <jo@y.example>'), [{ name: '', email: 'anjali.rao@studio.example' }, { name: 'Priya Shah', email: 'ps@x.example' }, { name: 'Jo', email: 'jo@y.example' }], 'a bare address is read whole')
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  await saveTokens(u.id, 'google', { access_token: 'tok2' }, 'me@work.example')
  const three = (to: string) => [1, 2, 3].map((i) => ({ to, subject: `Note ${i} to ${to.replace(/[<>"]/g, '')}` }))
  google({ sent: [...three('v@alias.example'), ...three(u.agentEmail!), ...three('me@work.example'), ...three('p@client.example'), ...three('anjali.rao@studio.example'), ...three('"Priya Shah" <ps@x.example>')] })
  // Their Gmail also sends as an alias.
  on('https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs', () => jsonResponse({ sendAs: [{ sendAsEmail: 'me@gmail.com', isPrimary: true }, { sendAsEmail: 'v@alias.example' }] }))
  // The model still names a one-letter person and its own address: neither is kept.
  const m = model({ sent: { people: [{ name: 'Anjali Rao', text: 'Writes to Anjali Rao most weeks' }, { name: 'v', text: 'Writes to v, likely a test or self address' }, { name: 'Priya Shah', text: 'Writes to Priya Shah about work' }], sign_off: '', tone: '', learned: [] } })
  assert.equal((await runStep(u.id, 'me@gmail.com', 'sent')).status, 'ran')
  const input = String(asked(m, /how a person writes email/)[0]!.messages[0]!.content)
  assert.match(input, /- Anjali Rao <studio\.example> \| 3/)
  assert.match(input, /- Priya Shah <x\.example> \| 3/)
  assert.doesNotMatch(input, /alias\.example>|mail\.impulse\.you>|work\.example>|client\.example>/, 'none of their own addresses, and no one with no name to give')
  assert.match(String(asked(m, /how a person writes email/)[0]!.system), /never a name of one letter/)
  const people = (await q<{ subject: string }>(`SELECT subject FROM memory_notes WHERE user_id = $1 AND kind = 'person' ORDER BY subject`, [u.id])).map((n) => n.subject)
  assert.deepEqual(people, ['Anjali Rao', 'Priya Shah'])
})

test("a correspondent under the person's own name, or one the model takes for theirs, is not someone they write to", opts, async () => {
  assert.equal(sameName('Patel Vivek', 'Vivek Patel'), true, 'their name with the words in another order')
  assert.equal(sameName('vivek', 'Vivek'), true)
  assert.equal(sameName('Vivek Shah', 'Vivek Patel'), false, 'only a first name in common')
  assert.equal(sameName('Vivek', 'Vivek Patel'), false)
  assert.equal(sameName('Anjali Rao', null), false)
  const { u } = await person({ name: 'Vivek Patel' })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  const three = (to: string) => [1, 2, 3].map((i) => ({ to, subject: `Note ${i}` }))
  google({ sent: [...three('"Patel Vivek" <vivek@oldjob.example>'), ...three('vivek.patel@another.example'), ...three('"Vivek Shah" <vshah@studio.example>'), ...three('"Test Box" <tb@x.example>'), ...three('"Sam Lee" <sam@y.example>')] })
  const m = model({ sent: { people: [
    { name: 'Vivek Shah', text: 'Writes to Vivek Shah about the studio', own: 'no' },
    { name: 'Test Box', text: 'Mail sent to test a form', own: 'yes' },
    { name: 'Sam Lee', text: 'Writes to Sam Lee now and then', own: 'unsure' },
  ], sign_off: '', tone: '', learned: [] } })
  await runStep(u.id, 'me@gmail.com', 'sent')
  const d = asked(m, /how a person writes email/)[0]!
  const input = String(d.messages[0]!.content)
  assert.match(input, /Their own name: Vivek Patel/)
  assert.doesNotMatch(input, /oldjob\.example|another\.example/, 'their own name, in either order, is their own address')
  assert.match(input, /- Vivek Shah <studio\.example>/, 'someone who shares a first name is kept')
  assert.match(String(d.system), /own: "yes" when it looks like one of the person's own other addresses/)
  const people = await q<{ subject: string; basis: string | null }>(`SELECT subject, basis FROM memory_notes WHERE user_id = $1 AND kind = 'person' ORDER BY subject`, [u.id])
  assert.deepEqual(people.map((p) => [p.subject, p.basis]), [['Sam Lee', 'unconfirmed'], ['Vivek Shah', null]], 'the flagged one dropped, the unsure one unconfirmed')
})

test('the pass takes a bounded batch of working accounts and passes over broken ones', opts, async () => {
  const people = await Promise.all([1, 2, 3, 4].map(() => person()))
  for (const [i, p] of people.entries()) await saveTokens(p.u.id, 'google', { access_token: `t${i}` }, `p${i}@gmail.com`)
  await saveTokens(people[0]!.u.id, 'slack', { access_token: 's' })
  await q(`UPDATE connectors SET broken_at = now() WHERE user_id = $1`, [people[3]!.u.id])
  assert.equal(await readsBehind(), 3)
  assert.equal(await queueReads(new Date(), 2), 2)
  assert.equal(await queueReads(new Date(), 2), 1)
  assert.equal(await queueReads(new Date(), 2), 0)
  const queued = await q<{ user_id: string; payload: Json; priority: number }>(`SELECT user_id, payload, priority FROM jobs WHERE kind = $1 ORDER BY payload->>'account'`, [READ_JOB])
  assert.deepEqual(queued.map((j) => j.payload), [{ account: 'p0@gmail.com' }, { account: 'p1@gmail.com' }, { account: 'p2@gmail.com' }])
  assert.ok(queued.every((j) => j.priority > 0), 'behind replies')
  // Reconnected, the broken one is read; and an account's job does nothing once it is broken or gone.
  await saveTokens(people[3]!.u.id, 'google', { access_token: 't3' }, 'p3@gmail.com')
  assert.equal(await queueReads(), 1)
  await q(`UPDATE connectors SET broken_at = now() WHERE user_id = $1`, [people[0]!.u.id])
  await readJob(job(people[0]!.u.id, { account: 'p0@gmail.com' }))
  await readJob(job(people[1]!.u.id, { account: 'nobody@gmail.com' }))
  assert.equal((await q(`SELECT 1 FROM google_reads`)).length, 0)
})

test('a step the grant does not allow, or Google refuses for good, counts as read; one that keeps failing is passed over and retried a day later', opts, async () => {
  assert.equal(granted(['https://www.googleapis.com/auth/gmail.modify'], 'contacts'), false)
  assert.equal(granted(['https://www.googleapis.com/auth/contacts.readonly'], 'contacts'), true)
  assert.equal(granted([], 'drive'), true, 'an account saved before scopes were kept is tried')
  const { u } = await person()
  await users.touch(u.id, 'user')
  await saveTokens(u.id, 'google', { access_token: 'tok', scope: 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/drive' }, 'me@gmail.com')
  google()
  // The Tasks API refuses (turned off for their workspace).
  on('https://tasks.googleapis.com/', () => jsonResponse({ error: { message: 'Tasks API has not been used in project 1 before or it is disabled' } }, 403))
  model()
  assert.equal((await runStep(u.id, 'me@gmail.com', 'calendar')).status, 'ran')
  assert.equal((await runStep(u.id, 'me@gmail.com', 'contacts')).status, 'skipped')
  assert.equal((await runStep(u.id, 'me@gmail.com', 'tasks')).status, 'skipped')
  assert.equal((await runStep(u.id, 'me@gmail.com', 'tasks')).status, 'current')
  const reads = await q<{ step: string; skipped: string | null }>(`SELECT step, skipped FROM google_reads ORDER BY step`)
  assert.deepEqual(reads.map((r) => r.step), ['calendar', 'contacts', 'tasks'])
  assert.equal(reads[0]!.skipped, null)
  assert.match(reads[1]!.skipped!, /not granted/)
  assert.match(reads[2]!.skipped!, /refused/)
  // Drive fails on every try (Google answers 500): retried as a job, then passed over on the last try.
  on('https://www.googleapis.com/drive/', () => jsonResponse({ error: { message: 'Backend Error' } }, 500))
  const p = { account: 'me@gmail.com', ran: true }
  await assert.rejects(readJob(job(u.id, p, 1)), /Google 500/)
  assert.equal((await jobs.pending(u.id, READ_JOB)).length, 0, 'an early failure is retried by the job itself')
  await assert.rejects(readJob(job(u.id, p, 5)), /Google 500/)
  assert.deepEqual((await jobs.pending(u.id, READ_JOB)).map((j) => j.payload), [{ account: 'me@gmail.com', ran: true, skip: ['drive'] }])
  await drainReads(u.id)
  const c = await connector(u.id)
  assert.deepEqual([c.read_gen, !!c.read_retry_at && c.read_retry_at.getTime() > Date.now() + 23 * 3600_000], [0, true])
  assert.equal(await queueReads(), 0, 'not taken again before then')
  assert.equal(await queueReads(new Date(Date.now() + 25 * 3600_000)), 1)
  // It fails all day again: now it counts as read, and is not paid for every day.
  await q(`UPDATE jobs SET done_at = now() WHERE kind = $1`, [READ_JOB])
  await assert.rejects(readJob(job(u.id, { account: 'me@gmail.com' }, 5)), /Google 500/)
  await drainReads(u.id)
  const drive = (await q<{ version: number; skipped: string }>(`SELECT version, skipped FROM google_reads WHERE step = 'drive'`))[0]!
  assert.deepEqual([drive.version, drive.skipped], [READ_STEPS.drive, 'failed twice'])
  assert.equal((await connector(u.id)).read_gen, readGen())
  // Connected again, granting contacts this time: whatever was skipped or given up on is read afresh.
  reset()
  google({ contacts: [{ resourceName: 'people/c1', names: [{ displayName: 'Anjali Rao' }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } }] }] })
  model()
  await saveTokens(u.id, 'google', { access_token: 'tok2', scope: 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/contacts.readonly https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/drive' }, 'me@gmail.com')
  await firstLook(u.id, 'me@gmail.com')
  const after = await q<{ step: string; skipped: string | null }>(`SELECT step, skipped FROM google_reads ORDER BY step`)
  // Contacts is no longer a quick step: it is read again by the account's job, after sent mail.
  assert.deepEqual(after.map((r) => [r.step, r.skipped]), [['calendar', null], ['drive', null], ['mail', null], ['sent', null], ['tasks', null]])
})

test('close people are those they write to or meet, or marked close themselves; a saved birthday alone is not', opts, async () => {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok', scope: 'https://www.googleapis.com/auth/contacts.readonly' }, 'me@gmail.com')
  // The sent step found that they write to Anjali; Ravi is starred; Sam only has a birthday saved on his card.
  await q(`INSERT INTO memory_notes (id, user_id, kind, subject, text, source) VALUES ('n1', $1, 'person', 'Anjali Rao', 'Writes to Anjali Rao most weeks, a colleague', 'google:sent:me@gmail.com')`, [u.id])
  google({ contacts: [
    { resourceName: 'people/c1', names: [{ displayName: 'Anjali Rao' }] },
    { resourceName: 'people/c2', names: [{ displayName: 'Ravi Shah' }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } }] },
    { resourceName: 'people/c3', names: [{ displayName: 'Sam Lee' }], birthdays: [{ date: { month: 5, day: 2 } }] },
  ] })
  model()
  await runStep(u.id, 'me@gmail.com', 'contacts')
  const close = (await q<{ subject: string }>(`SELECT subject FROM memory_notes WHERE user_id = $1 AND source = 'google:contacts:me@gmail.com' ORDER BY subject`, [u.id])).map((n) => n.subject)
  assert.deepEqual(close, ['Anjali Rao', 'Ravi Shah'])
})

test("the person's own contact card is not someone close, and a contact is close only by a whole-name match", opts, async () => {
  const { u } = await person({ name: 'Vivek Patel' })
  await saveTokens(u.id, 'google', { access_token: 'tok', scope: 'https://www.googleapis.com/auth/contacts.readonly' }, 'me@gmail.com')
  // The sent step noted "Patel Vivek" (one of their own addresses, unconfirmed) and Asha Iyer.
  await q(`INSERT INTO memory_notes (id, user_id, kind, subject, text, source, basis) VALUES
    ('n1', $1, 'person', 'Patel Vivek', 'Writes to Patel Vivek at a former employer', 'google:sent:me@gmail.com', 'unconfirmed'),
    ('n2', $1, 'person', 'Asha Iyer', 'Writes to Asha Iyer most weeks', 'google:sent:me@gmail.com', NULL)`, [u.id])
  google({ contacts: [
    // Their own card, under their name with the words the other way round, and one under another name with their address.
    { resourceName: 'people/me1', names: [{ displayName: 'Patel Vivek' }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } }] },
    { resourceName: 'people/me2', names: [{ displayName: 'Work Me' }], emailAddresses: [{ value: 'ME@gmail.com' }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } }] },
    // "Vivek" appears inside a note's text, but no one called just "Vivek" was written to or met.
    { resourceName: 'people/c1', names: [{ displayName: 'Vivek' }] },
    { resourceName: 'people/c2', names: [{ displayName: 'asha iyer' }] },
    { resourceName: 'people/c3', names: [{ displayName: 'Asha' }] },
  ] })
  model()
  await runStep(u.id, 'me@gmail.com', 'contacts')
  const close = (await q<{ subject: string }>(`SELECT subject FROM memory_notes WHERE user_id = $1 AND source = 'google:contacts:me@gmail.com' ORDER BY subject`, [u.id])).map((n) => n.subject)
  assert.deepEqual(close, ['asha iyer'], 'a whole-name match, without case; not their own cards, and not a name inside another note')
})

test('an expired token is not taken as a refusal, and a chunk of mail the model cannot answer is left out, not the year', opts, async () => {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  google({ inbox: 3 * 40 })
  on('https://www.googleapis.com/drive/', () => jsonResponse({ error: { message: 'Invalid Credentials' } }, 401))
  model()
  await assert.rejects(runStep(u.id, 'me@gmail.com', 'drive'), /Google 401/)
  assert.deepEqual(await q(`SELECT 1 FROM google_reads`), [], 'tried again by its job')
  // The second of three chunks is refused and the third cut off: both are left out, the first is kept.
  const ok = { observations: [{ text: 'Ordered groceries on 3 Nov' }], orders: [] }
  const answers = [ok, REFUSE, CUT_OFF]
  new ScriptedModel([], Array.from({ length: 4 }, () => (r: Request) => (/travel profile/.test(String(r.system)) ? { seat: '', meal: '', airlines: '', hotel_areas: '', loyalty: [] } : answers.shift()))).install()
  assert.equal((await runStep(u.id, 'me@gmail.com', 'mail')).status, 'ran')
  assert.deepEqual((await sourced(u.id)).map((x) => x.text), ['Ordered groceries on 3 Nov'], 'the chunk that could be read is kept')
  // The model being busy is not that: the step fails, for its job to try again.
  const { setModelClient } = await import('../src/agent/claude.ts')
  setModelClient({ beta: { messages: { create: async () => { throw new Error('unused') } } }, messages: { create: async () => { throw Object.assign(new Error('529 overloaded_error'), { status: 529 }) } } })
  await assert.rejects(runStep(u.id, 'me@gmail.com', 'mail', { force: true }), /overloaded/)
})

test('someone who chose to hear less is not asked about birthdays', opts, async () => {
  const { u } = await person()
  await q(`UPDATE users SET proactive = '{"pace":"less"}' WHERE id = $1`, [u.id])
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  google({ contacts: [{ resourceName: 'people/c1', names: [{ displayName: 'Anjali Rao' }], birthdays: [{ date: { month: 3, day: 14 } }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } }] }] })
  model()
  await runStep(u.id, 'me@gmail.com', 'contacts')
  assert.deepEqual(await q(`SELECT 1 FROM schedules WHERE user_id = $1`, [u.id]), [])
  assert.equal((await sourced(u.id)).length, 1, 'the person is still noted')
})

test('sensitive values never land in notes, from any step', opts, async () => {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  google({ sent: [1, 2, 3].map(() => ({ to: 'dr@clinic.example', subject: 'Report' })), tasks: [{ title: 'Pick up insulin from the pharmacy' }, { title: 'Call the plumber' }], files: [{ name: 'Budget 2027', mimeType: 'application/vnd.google-apps.spreadsheet', modifiedByMeTime: '2026-12-01T10:00:00Z' }] })
  model({
    mail: { observations: [{ text: 'Passport number K1234567 renewed on 3 Mar 2026' }, { text: 'Paid with card 4111 1111 1111 1111 on 2 Nov' }, { text: 'Flight 6E 2341 to Goa on 12 Dec at 07:40, ₹4,520' }], orders: [] },
    sent: { people: [{ name: 'Dr Mehta', text: 'Writes to Dr Mehta about blood test results' }], sign_off: '', tone: '', learned: [] },
    drive: { projects: [{ text: 'Keeps account number 50100234567890 in a budget sheet' }, { text: 'Planning the 2027 budget' }], learned: [] },
  })
  for (const s of ['mail', 'sent', 'tasks', 'drive'] as const) await runStep(u.id, 'me@gmail.com', s)
  const all = (await sourced(u.id)).map((n) => n.text).join('\n')
  assert.doesNotMatch(all, /K1234567|4111|50100234567890|blood test|insulin/)
  assert.match(all, /Flight 6E 2341 to Goa on 12 Dec at 07:40, ₹4,520/)
  assert.match(all, /Call the plumber/)
  assert.match(all, /Planning the 2027 budget/)
})

test('a birthday is planned once a year, the day before, asks first and sends nothing by itself', opts, async () => {
  assert.equal(dayBefore(3, 14), '0 10 13 3 *')
  assert.equal(dayBefore(3, 1), '0 10 28 2 *')
  assert.equal(dayBefore(1, 1), '0 10 31 12 *')
  const { u } = await person({ timeZone: 'Asia/Kolkata' })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  const anjali = { resourceName: 'people/c1', names: [{ displayName: 'Anjali Rao' }], birthdays: [{ date: { year: 1990, month: 3, day: 14 } }], events: [{ type: 'anniversary', date: { month: 11, day: 2 } }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } }] }
  google({ contacts: [anjali, { resourceName: 'people/c9', names: [{ displayName: 'A Plumber' }] }] })
  model()
  await runStep(u.id, 'me@gmail.com', 'contacts')
  READ_STEPS.contacts = saved.contacts + 1
  await runStep(u.id, 'me@gmail.com', 'contacts')
  const plans = await q<{ id: string; kind: string; title: string; cron: string; next_run_at: Date; payload: Json }>(`SELECT id, kind, title, cron, next_run_at, payload FROM schedules WHERE user_id = $1 ORDER BY title`, [u.id])
  assert.deepEqual(plans.map((p) => [p.kind, p.title, p.cron]), [['birthday', "Anjali Rao's anniversary is tomorrow", '0 10 1 11 *'], ['birthday', "Anjali Rao's birthday is tomorrow", '0 10 13 3 *']], 'one each, however often it is read')
  assert.match(plans[1]!.payload.instructions, /Ask them in one short message whether they would like to send Anjali Rao wishes.*Send nothing to anyone and arrange nothing unless they say yes/)
  // Stopped by them: never planned again.
  await q(`UPDATE schedules SET active = false WHERE id = $1`, [plans[0]!.id])
  READ_STEPS.contacts = saved.contacts + 2
  await runStep(u.id, 'me@gmail.com', 'contacts')
  assert.deepEqual((await q<{ active: boolean }>(`SELECT active FROM schedules WHERE user_id = $1 ORDER BY title`, [u.id])).map((s) => s.active), [false, true])
  // When it goes off, the agent is woken with the question, as Impulse's own plan: nothing is sent by the schedule.
  const birthday = plans[1]!
  await q(`UPDATE schedules SET next_run_at = now() - interval '1 minute' WHERE id = $1`, [birthday.id])
  assert.equal(await fireDue([birthday.id]), 1)
  const [timer] = (await events.take(u.id)).filter((e) => e.kind === 'timer')
  assert.equal((timer!.payload as { kind: string }).kind, 'birthday')
  assert.equal((await q(`SELECT 1 FROM messages WHERE user_id = $1`, [u.id])).length, 0)
  const next = (await q<{ next_run_at: Date }>(`SELECT next_run_at FROM schedules WHERE id = $1`, [birthday.id]))[0]!.next_run_at
  assert.equal(next.toISOString().slice(5, 16), '03-13T04:30', 'moved on to the next 13 March, at 10:00 their time')
  assert.ok(next.getTime() > Date.now())
  // Gone from their contacts: the reminder goes too.
  reset()
  google({ contacts: [] })
  READ_STEPS.contacts = saved.contacts + 3
  await runStep(u.id, 'me@gmail.com', 'contacts')
  assert.deepEqual((await q<{ active: boolean }>(`SELECT active FROM schedules WHERE user_id = $1`, [u.id])).map((s) => s.active), [false])
})

test('once read, every reply\'s context carries a short summary of what is known, kept within bounds', opts, async () => {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  await memory.replaceFrom(u.id, sourceOf('contacts', 'me@gmail.com'), [{ kind: 'person', subject: 'Anjali Rao', text: 'Anjali Rao is a starred contact.' }])
  google()
  model({ summary: { summary: `Close to Anjali Rao. ${'Likes long walks. '.repeat(100)}` } })
  await learnFromRead(u.id)
  // The first read also writes the profile, which then takes the summary's place (tests/know-context.test.ts).
  // Until one exists, the summary is what is shown.
  assert.equal((await memory.ofKinds(u.id, ['profile'])).length, 1)
  await q(`DELETE FROM memory_notes WHERE user_id = $1 AND kind = 'profile'`, [u.id])
  const said = await buildContext((await users.byId(u.id))!, [])
  const part = said.split('## What you already know about them from their Google account\n')[1]!.split('\n')[0]!
  assert.match(part, /^Close to Anjali Rao\./)
  assert.ok(part.length <= SUMMARY_CHARS)
  assert.equal((await memory.ofKinds(u.id, ['summary'])).length, 1)
  // Read again: still one.
  model({ summary: { summary: 'Close to Anjali Rao.' } })
  await learnFromRead(u.id)
  assert.deepEqual((await memory.ofKinds(u.id, ['summary'])).map((n) => n.text), ['Close to Anjali Rao.'])
  // Nothing read: no summary is asked for.
  const { u: other } = await person()
  const m = model()
  await learnFromRead(other.id)
  assert.equal(asked(m, /what a personal assistant now knows/).length, 0)
})

test('Delete imported data removes everything the read wrote, the export lists it, and no case keeps it', opts, async () => {
  process.env.IMPULSE_CASE_SALT = 'test-salt'
  try {
    const { u } = await person()
    await users.update(u.id, { trainingOptIn: true })
    await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
    google({
      contacts: [{ resourceName: 'people/c1', names: [{ displayName: 'Anjali Rao' }], birthdays: [{ date: { month: 3, day: 14 } }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } }] }],
      calendar: [{ summary: 'Yoga', recurrence: ['RRULE:FREQ=WEEKLY'], start: { dateTime: '2026-01-06T19:00:00+05:30' } }],
      tasks: [{ title: 'Renew car insurance' }],
      files: [{ name: 'Japan trip', mimeType: 'application/vnd.google-apps.document', modifiedByMeTime: '2026-12-01T10:00:00Z' }],
      sent: [1, 2, 3].map((i) => ({ to: 'anjali@studio.example', subject: `Hi ${i}` })),
    })
    model()
    await firstLook(u.id, 'me@gmail.com')
    await drainReads(u.id)
    const kinds = new Set((await sourced(u.id)).map((n) => n.kind))
    assert.deepEqual([...kinds].sort(), ['fact', 'observation', 'person', 'preference', 'summary'])
    const memo = (await exportOf(u.id)).text('what-impulse-knows/memory.md')
    assert.ok((memo.match(/read from your Google account me@gmail\.com/g) ?? []).length >= 8, 'the export names where each read note came from')
    assert.equal(await keepCase(u.id, { kind: 'correction', wrong: 'the assistant gave the wrong time for yoga', outcome: 'corrected' }), 'withheld')
    await deleteImportedData(u.id)
    assert.deepEqual(await sourced(u.id), [])
    assert.deepEqual(await q(`SELECT kind FROM schedules WHERE user_id = $1 AND kind = 'birthday'`, [u.id]), [])
    assert.deepEqual(await q(`SELECT 1 FROM google_reads`), [])
  } finally {
    delete process.env.IMPULSE_CASE_SALT
  }
})

test('how many accounts are behind is scraped, and the owner is warned on how long the pass would take to catch up', opts, async () => {
  const { render, forgetDb } = await import('../src/metrics.ts')
  const { gauges } = await import('../src/capacity.ts')
  const people = await Promise.all([1, 2, 3].map(() => person()))
  for (const [i, p] of people.entries()) await saveTokens(p.u.id, 'google', { access_token: `t${i}` }, `p${i}@gmail.com`)
  forgetDb()
  assert.match(await render(), /^impulse_google_reads_behind\{replica="[^"]+"\} 3$/m)
  const g = gauges.find((x) => x.name === 'First reads of Google accounts')!
  const saved = process.env.IMPULSE_READS_BATCH
  try {
    // At one account a day, three behind is three days of a seven-day budget.
    process.env.IMPULSE_READS_BATCH = String(1 / 1440)
    const r = (await g.read())!
    assert.deepEqual([r.used, r.limit, r.unit, r.note], [3, 7, 'days to read every account behind', '3 account(s) behind'])
  } finally {
    if (saved === undefined) delete process.env.IMPULSE_READS_BATCH
    else process.env.IMPULSE_READS_BATCH = saved
  }
  await queueReads()
  assert.equal((await g.read())!.used, 0)
  forgetDb()
})

test('the owner backfill reads one person now, again only the steps named, and changes nothing the second time', opts, async () => {
  const { readPersonNow } = await import('../src/connect/read.ts')
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  google({ sent: [1, 2, 3].map((i) => ({ to: 'anjali@studio.example', subject: `Hi ${i}` })), tasks: [{ title: 'Call the plumber' }] })
  const m = model()
  const first = await readPersonNow(u.id)
  assert.deepEqual(first.accounts.map((a) => [a.account, a.steps.map((s) => `${s.step} ${s.status}`)]), [['me@gmail.com', ['calendar ran', 'tasks ran', 'drive ran', 'sent ran', 'contacts ran', 'mail ran']]])
  assert.match(first.summary ?? '', /Close to Anjali/)
  const notes = await sourced(u.id)
  // Nothing behind: nothing read, nothing changed.
  const again = await readPersonNow(u.id)
  assert.ok(again.accounts[0]!.steps.every((s) => s.status === 'current'))
  // A step named is read again, and still leaves each note once.
  const sentBefore = asked(m, /how a person writes email/).length
  const named = await readPersonNow(u.id, ['sent'])
  assert.deepEqual(named.accounts[0]!.steps.map((s) => `${s.step} ${s.status}`), ['sent ran'])
  assert.equal(asked(m, /how a person writes email/).length, sentBefore + 1)
  assert.deepEqual(await sourced(u.id), notes)
  assert.equal((await connector(u.id)).read_gen, readGen())
  // A failing step is reported, and the rest still run.
  on('https://gmail.googleapis.com/', () => jsonResponse({ error: { message: 'Backend Error' } }, 500))
  const failed = await readPersonNow(u.id, ['sent', 'tasks'])
  assert.deepEqual(failed.accounts[0]!.steps.map((s) => `${s.step} ${s.status}`), ['tasks ran', 'sent failed'])
})
