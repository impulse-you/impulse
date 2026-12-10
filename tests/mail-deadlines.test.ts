// A notice that something of theirs will be suspended by a date (a registrar's "verify your contact details") once
// went unraised: the date was only in the mail's text, and only its preview was read. So the model may ask for a few
// mails in full, each read once and kept nowhere, and a deadline it finds is planned in code as two reminders: one
// when it is noticed and a last call the day before. Google and the model are stand-ins.
import { hasDb, jsonResponse, on, opts, person, reset, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { schedules, users, type Job } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { ensureWatches, tendWatch } from '../src/connect/push.ts'
import { syncMail } from '../src/connect/mailsync.ts'
import { DISTIL_RULE, observe, observeJob } from '../src/connect/observe.ts'
import { BODY_CHARS, MOST_BODIES, pacing } from '../src/connect/google.ts'
import { BulkWait } from '../src/connect/quota.ts'
import { planDeadlines, type Due } from '../src/connect/deadlines.ts'
import type { Shown } from '../src/connect/observe.ts'
import { localDate } from '../src/orders/ledger.ts'
import { localHour } from '../src/agent/policy.ts'
import { localToDate } from '../src/agent/tools.ts'
import { deleteImportedData } from '../src/web/account.ts'
import { MAIL_WORTH_RAISING } from '../src/agent/policy.ts'
import { WHEN_I_WRITE_FIRST } from '../src/agent/pace.ts'
import { fireDue, INITIATIVE_RULE } from '../src/worker.ts'
import { originOf } from '../src/agent/turn.ts'
import { describeEvent } from '../src/agent/context.ts'
import { speaksFirst } from '../src/agent/discreet.ts'
import { ANTICIPATE_RULE } from '../src/memory/patterns.ts'

type Json = Record<string, any>
const DAY = 24 * 3600_000
const CAL = 'https://www.googleapis.com/calendar/v3'
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
const PUSH = { calendar: false, topic: 'projects/impulse-test/topics/gmail', audience: 'https://app.example/api/webhooks/google/gmail', serviceAccount: 'push@impulse-test.iam.gserviceaccount.com' }
const realPush = { ...config.google.push }
const realWait = pacing.wait

beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  pacing.wait = async () => {}
  Object.assign(config.google.push, PUSH)
  if (hasDb) await wipe()
  googleStandIns()
})
afterEach(() => {
  uninstall()
  pacing.wait = realWait
  delete process.env.IMPULSE_GOOGLE_GMAIL_UNITS_PER_MINUTE
  Object.assign(config.google.push, realPush)
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  if (hasDb) await closeDb()
})

// ---- Stand-ins --------------------------------------------------------------------------------------------------

/** A mailbox with a history. Each fetch of a message is recorded with the format asked for. */
const gm = { msgs: new Map<string, Json>(), history: [] as Array<{ id: number; m: Json }>, hid: 100, fetched: [] as Array<{ id: string; format: string }>, failFull: '', goneFull: '', refusedFull: '' }
let clock = Date.UTC(2026, 10, 25, 14, 0, 0)
function mail(id: string, o: { from?: string; subject?: string; snippet?: string; labels?: string[]; at?: number; body?: string } = {}) {
  gm.hid++
  clock += 60_000
  const at = o.at ?? clock
  const m = {
    id, threadId: `t-${id}`, labelIds: o.labels ?? ['INBOX', 'UNREAD'], snippet: o.snippet ?? `About ${id}`, internalDate: String(at),
    payload: { mimeType: 'text/plain', body: { data: Buffer.from(o.body ?? `The text of ${id}.`).toString('base64url') }, headers: [{ name: 'From', value: o.from ?? 'Asha <asha@example.com>' }, { name: 'Subject', value: o.subject ?? `Subject ${id}` }, { name: 'Date', value: new Date(at).toUTCString() }] },
  }
  gm.msgs.set(id, m)
  gm.history.push({ id: gm.hid, m: { id, threadId: m.threadId, labelIds: m.labelIds } })
}
const full = () => gm.fetched.filter((f) => f.format === 'full').map((f) => f.id)

function googleStandIns() {
  gm.msgs.clear(); gm.history.length = 0; gm.hid = 100; gm.fetched.length = 0; gm.failFull = ''; gm.goneFull = ''; gm.refusedFull = ''
  on(`${CAL}/calendars/primary/events?`, () => jsonResponse({ items: [] }))
  on(`${GMAIL}/history?`, (req) => {
    const start = Number(new URL(req.url).searchParams.get('startHistoryId'))
    const recs = gm.history.filter((h) => h.id > start)
    return jsonResponse({ ...(recs.length ? { history: recs.map((h) => ({ id: String(h.id), messagesAdded: [{ message: h.m }] })) } : {}), historyId: String(gm.hid) })
  })
  on(`${GMAIL}/messages/`, (req) => {
    const u = new URL(req.url)
    const id = decodeURIComponent(u.pathname.split('/').pop()!)
    const format = u.searchParams.get('format') ?? 'full'
    gm.fetched.push({ id, format })
    if (format === 'full' && gm.failFull === id) return jsonResponse({ error: { message: 'Backend Error' } }, 500)
    if (format === 'full' && gm.refusedFull === id) return jsonResponse({ error: { message: 'Insufficient Permission' } }, 403)
    const m = format === 'full' && gm.goneFull === id ? undefined : gm.msgs.get(id)
    if (!m) return jsonResponse({ error: { message: 'Not Found' } }, 404)
    // As Gmail does: the text comes only with the full message.
    return jsonResponse(format === 'full' ? m : { ...m, payload: { headers: m.payload.headers } })
  })
  // Newest first, as Gmail lists, and (as for a week of mail) with the promotions too.
  on(`${GMAIL}/messages?`, () => jsonResponse({ messages: [...gm.msgs.values()].reverse().map((m) => ({ id: m.id, threadId: m.threadId })) }))
  on(`${GMAIL}/profile`, () => jsonResponse({ emailAddress: 'me@gmail.com', historyId: String(gm.hid) }))
  on(`${GMAIL}/watch`, () => jsonResponse({ historyId: String(gm.hid), expiration: String(Date.now() + 7 * DAY) }))
  on(`${GMAIL}/stop`, () => new Response(null, { status: 204 }))
}

/** A really active person with one Google account, its connector id. */
async function connected() {
  const a = await person()
  await saveTokens(a.u.id, 'google', { access_token: 'tok', expires_at: Date.now() + DAY }, 'me@gmail.com')
  await users.touch(a.u.id, 'user')
  const [c] = await q<{ id: string }>(`SELECT id FROM connectors WHERE user_id = $1`, [a.u.id])
  return { userId: a.u.id, connector: c!.id, user: (await users.byId(a.u.id))! }
}

/** What a read of mail answers when it found nothing. */
const NOTHING = { observations: [], highlight: '', orders: [], read: [], deadlines: [] }
/** What the model was given to read for decision i, and the rules it was given with it. */
const sent = (m: ScriptedModel, i: number) => String(m.decisions[i]!.messages[0]!.content)
const rule = (m: ScriptedModel, i: number) => String(m.decisions[i]!.system)

/** The registrar's notice as it came: the date and what is lost are in the text, not in the subject or the preview. */
const NOTICE = {
  from: 'Registrar Support <support@registrar.example>',
  subject: 'Action required: Verify your contact information for your domain(s)',
  snippet: 'Your information must be accurate and current Please verify your contact information Dear Sam, We need you to confirm that the contact information we have for one or more of your domains is correct:',
  at: Date.UTC(2026, 10, 25, 14, 37, 37),
  body: ' Your information must be accurate and current\n# Please verify your contact information Dear Sam,\n\nWe need you to confirm that the contact information we have for one or more of your domains is correct:\n\n*Domains:*\n\nexample.you\n\nIf you do not verify your contact information by 12/10/2026, your domains will be suspended.\n\n[Verify your contact information](https://raa.registrar.example/ConfirmProfile.aspx?VerificationKey=00000000-made-up)\n',
}

// ---- A mail read in full ----------------------------------------------------------------------------------------

test('a mail the model asks for is read in full, by its number, and its text is kept nowhere', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  mail('lunch', { subject: 'Lunch on Friday?', at: NOTICE.at - 60_000 })
  mail('notice', NOTICE)
  const m = new ScriptedModel([], [
    { ...NOTHING, observations: [{ text: 'Asha asked about lunch on Friday 27 Nov', about_them: true }], read: [1] },
    // The real model sometimes asks again for a mail it was just given. That is not followed: there is no third reading.
    { ...NOTHING, observations: [{ text: 'The registrar suspends example.you on 10 Dec 2026 unless the contact details are verified', about_them: true }], read: [1] },
  ]).install()
  await syncMail(p.connector)
  // Every line carries its number, the newest first.
  assert.match(sent(m, 0), /Verify your contact information for your domain\(s\) \| [^|\n]* \| #1\n/)
  assert.match(sent(m, 0), /Lunch on Friday\? \| About lunch \| #2/)
  assert.doesNotMatch(sent(m, 0), /will be suspended/, 'the first reading has only the preview')
  assert.deepEqual(full(), ['notice'], 'only the one asked for is fetched in full')
  // The second reading: that mail alone, in full, with the day it was sent, by the same rules.
  assert.match(sent(m, 1), /#1 \| sent 2026-11-25T14:37:37\.000Z \| Registrar Support <support@registrar\.example> \| Action required/)
  assert.match(sent(m, 1), /by 12\/10\/2026, your domains will be suspended/)
  assert.doesNotMatch(sent(m, 1), /Lunch on Friday\?/)
  assert.match(sent(m, 1), /- Asha asked about lunch on Friday 27 Nov/, 'what the first reading noted is already known to the second')
  assert.doesNotMatch(sent(m, 1), /VerificationKey|https?:/, 'a link in the text is left out')
  assert.equal(rule(m, 1), rule(m, 0))
  assert.match(rule(m, 0), /A date written in numbers alone \(12\/10\/2026\) is read the way that falls after the day its mail was sent/)
  assert.match(rule(m, 0), /read: the numbers of at most 5 mails/)
  // Both readings are kept as one, and the text of the mail nowhere.
  const notes = (await q<{ text: string }>(`SELECT text FROM memory_notes WHERE user_id = $1 ORDER BY text`, [p.userId])).map((r) => r.text)
  assert.deepEqual(notes, ['Asha asked about lunch on Friday 27 Nov', 'The registrar suspends example.you on 10 Dec 2026 unless the contact details are verified'])
  assert.ok((await q<{ snippet: string | null }>(`SELECT snippet FROM google_mail`)).every((r) => r.snippet === null))
  for (const table of ['memory_notes', 'google_mail', 'events', 'schedules', 'jobs']) {
    assert.equal((await q(`SELECT 1 FROM ${table} t WHERE t::text ~ 'VerificationKey|must be accurate'`)).length, 0, `nothing of the text in ${table}`)
  }
  m.done()
})

test('at most five are read in full, never a mail that carries a code, and a number that names no mail is ignored', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  for (let i = 1; i <= 7; i++) mail(`m${i}`, { subject: `Notice ${i}` })
  mail('otp', { subject: 'Your OTP for a payment', snippet: '482911 is your one-time password for a payment of USD 40 at Store' })
  const m = new ScriptedModel([], [{ ...NOTHING, read: [1, 2, 2, 99, 0, -3, 1.5, 'x', 3, 4, 5, 6, 7, 8] }, NOTHING]).install()
  await syncMail(p.connector)
  assert.equal(MOST_BODIES, 5)
  assert.deepEqual(full().sort(), ['m3', 'm4', 'm5', 'm6', 'm7'], 'the first five asked for that may be read: the code mail (#1) never')
  assert.doesNotMatch(sent(m, 1), /482911/)
  m.done()
})

test('the text given to the model is cut short, and a bank code in it is hidden', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  mail('long', { subject: 'Your account will be closed', body: `Your payment of USD 40 was declined. Your OTP is 482911, to confirm it. ${'Please act soon. '.repeat(400)}THE-END` })
  const m = new ScriptedModel([], [{ ...NOTHING, read: [1] }, NOTHING]).install()
  await syncMail(p.connector)
  assert.match(sent(m, 1), /Your payment of USD 40 was declined/)
  assert.doesNotMatch(sent(m, 1), /482911/)
  assert.doesNotMatch(sent(m, 1), /THE-END/)
  assert.equal(BODY_CHARS, 2000)
  m.done()
})

test('a mail deleted before it could be read in full is passed over, with no second reading', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  mail('gone', { subject: 'Final notice' })
  gm.goneFull = 'gone'
  const m = new ScriptedModel([], [{ ...NOTHING, observations: [{ text: 'A final notice came on 25 Nov', about_them: true }], read: [1] }]).install()
  await syncMail(p.connector)
  assert.deepEqual(full(), ['gone'])
  assert.equal((await q(`SELECT 1 FROM memory_notes WHERE user_id = $1`, [p.userId])).length, 1, 'the first reading is still kept')
  m.done()
})

test('a mail Google refuses to give in full is passed over, so the sync still ends and moves on', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  mail('odd', { subject: 'Final notice' })
  mail('fine', { subject: 'Another notice', body: 'Renew by 12 December or the plan ends.' })
  gm.refusedFull = 'odd'
  const m = new ScriptedModel([], [{ ...NOTHING, observations: [{ text: 'A final notice came on 25 Nov', about_them: true }], read: [1, 2] }, NOTHING]).install()
  const r = await syncMail(p.connector)
  assert.equal(r?.distilled, true)
  // The one it could read is still read, and what the preview gave is kept.
  assert.deepEqual(full().sort(), ['fine', 'odd'])
  assert.match(sent(m, 1), /Renew by 12 December/)
  assert.equal((await q(`SELECT 1 FROM memory_notes WHERE user_id = $1`, [p.userId])).length, 1)
  // The cursor moved on: a refusal that will never change must not hold every later mail back.
  assert.equal((await q<{ cursor: string }>(`SELECT cursor FROM google_watches WHERE connector_id = $1 AND kind = 'gmail'`, [p.connector]))[0]!.cursor, String(gm.hid))
  m.done()
  // A failure that may pass (Google's own error) still fails the sync, so the mail is read at the retry.
  mail('later', { subject: 'Third notice' })
  gm.failFull = 'later'
  const again = new ScriptedModel([], [{ ...NOTHING, read: [1] }]).install()
  await assert.rejects(syncMail(p.connector), /Backend Error/)
  assert.notEqual((await q<{ cursor: string }>(`SELECT cursor FROM google_watches WHERE connector_id = $1 AND kind = 'gmail'`, [p.connector]))[0]!.cursor, String(gm.hid))
  again.done()
  // The retry: its copy was kept by the sync that failed, and it is still read in full, read a second time by the
  // model, and only then does the cursor move.
  gm.failFull = ''
  gm.fetched.length = 0
  const retry = new ScriptedModel([], [{ ...NOTHING, read: [1] }, NOTHING]).install()
  assert.equal((await syncMail(p.connector))?.distilled, true)
  assert.deepEqual(gm.fetched, [{ id: 'later', format: 'full' }], 'its copy is not fetched again, its text is')
  assert.match(sent(retry, 1), /The text of later\./)
  assert.equal((await q<{ cursor: string }>(`SELECT cursor FROM google_watches WHERE connector_id = $1 AND kind = 'gmail'`, [p.connector]))[0]!.cursor, String(gm.hid))
  retry.done()
})

test('what the full text tells is kept first, when the two readings together note more than is kept', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  mail('n', NOTICE)
  const many = Array.from({ length: 22 }, (_, i) => ({ text: `A thing noted from the previews, number ${i + 1}`, about_them: true }))
  const m = new ScriptedModel([], [{ ...NOTHING, observations: many, read: [1] }, { ...NOTHING, observations: [{ text: 'The registrar suspends example.you unless contact details are verified by 10 Dec 2026', about_them: true }] }]).install()
  await syncMail(p.connector)
  const kept = (await q<{ text: string }>(`SELECT text FROM memory_notes WHERE user_id = $1`, [p.userId])).map((r) => r.text)
  assert.equal(kept.length, 20)
  assert.ok(kept.some((t) => /suspends example\.you/.test(t)), 'the one thing only the full text gave is not the one cut')
  m.done()
})

test('at the retry of a sync that had kept its copy, a mail with a bank code is given with the code hidden', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  const code = '482911 is your OTP for the payment of USD 40.00 at QUICKMART.'
  mail('otp', { from: 'Bank <alerts@bank.example>', subject: 'Approve your payment', snippet: code, body: `${code} Never share it.` })
  mail('boom', { subject: 'Final notice' })
  gm.failFull = 'boom'
  // The first sync keeps both copies and then fails: the code mail's line has no preview and may not be asked for.
  const first = new ScriptedModel([], [{ ...NOTHING, read: [1, 2] }]).install()
  await assert.rejects(syncMail(p.connector), /Backend Error/)
  assert.match(sent(first, 0), /Approve your payment \|  \| #2 \(not given in full\)/)
  assert.deepEqual(full(), ['boom'])
  first.done()
  // At the retry nothing tells its copy from any other, so it may be asked for. The code is hidden all the same.
  gm.failFull = ''
  const retry = new ScriptedModel([], [{ ...NOTHING, read: [1, 2] }, NOTHING]).install()
  await syncMail(p.connector)
  assert.match(sent(retry, 1), /The text of boom\./)
  assert.match(sent(retry, 1), /\[a bank code, which only the person gives\] is your OTP/)
  assert.doesNotMatch(sent(retry, 0) + sent(retry, 1), /482911/)
  retry.done()
})

test('a reading that asks for nothing, or one from before this was asked, makes one model call', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  mail('a', { subject: 'Hello' })
  mail('b', { subject: 'Hello again' })
  const m = new ScriptedModel([], [{ observations: [], highlight: '', orders: [] }]).install()
  await syncMail(p.connector)
  assert.deepEqual(full(), [])
  m.done()
})

test('the regular look reads a mail in full once: not at the next look, and again after a look that failed', opts, async () => {
  const p = await connected()
  mail('promo', { subject: 'Last chance: 50% off ends tonight', labels: ['INBOX', 'CATEGORY_PROMOTIONS'] })
  mail('notice', NOTICE)
  const copies = async () => (await q<{ id: string }>(`SELECT message_id AS id FROM google_mail WHERE connector_id = $1 ORDER BY message_id`, [p.connector])).map((r) => r.id)
  // The notice is #1 and the promotion #2 (newest first). A promotion is never read in full, even when asked for.
  let m = new ScriptedModel([], [{ ...NOTHING, read: [1, 2] }, NOTHING]).install()
  await observe(p.userId, 'google')
  assert.deepEqual(full(), ['notice'])
  assert.match(sent(m, 1), /your domains will be suspended/)
  assert.deepEqual(await copies(), ['notice'])
  m.done()
  // The next look shows the same week of mail: the notice was read, and is not fetched again whatever is asked.
  m = new ScriptedModel([], [{ ...NOTHING, read: [1, 2] }]).install()
  await observe(p.userId, 'google')
  assert.deepEqual(full(), ['notice'])
  m.done()
  // A look that fails while reading a new mail in full keeps no copy of it, so the next look reads it.
  mail('late', { subject: 'Your policy lapses soon', body: 'Renew by 3 January 2027 or your cover ends.' })
  gm.failFull = 'late'
  m = new ScriptedModel([], [{ ...NOTHING, read: [1] }]).install()
  await assert.rejects(observe(p.userId, 'google'), /Google 500/)
  assert.deepEqual(await copies(), ['notice'])
  m.done()
  gm.failFull = ''
  m = new ScriptedModel([], [{ ...NOTHING, read: [1] }, NOTHING]).install()
  await observe(p.userId, 'google')
  assert.match(sent(m, 1), /Renew by 3 January 2027 or your cover ends/)
  assert.deepEqual(await copies(), ['late', 'notice'])
  m.done()
})

test('the regular look shows a promotion but plans no deadline for it, and its line says it is not given in full', opts, async () => {
  const p = await connected()
  const tz = p.user.timeZone
  const day = localDate(new Date(Date.now() + 9 * DAY), tz)
  mail('promo', { from: 'Shop <offers@shop.example>', subject: 'Your 40% discount ends soon', snippet: 'Use it before it ends', labels: ['INBOX', 'CATEGORY_PROMOTIONS'] })
  mail('real', { ...NOTICE, at: Date.now() - DAY })
  const m = new ScriptedModel([], [{ ...NOTHING, deadlines: [{ what: 'Use the 40% discount at the shop before it ends.', by: day, mail: 2, about_them: true }, { what: 'Verify your contact details at the registrar or example.you is suspended.', by: day, mail: 1, about_them: true }] }]).install()
  await observe(p.userId, 'google')
  // Newest first: the notice is #1 and may be asked for, the promotion is #2 and may not.
  assert.match(sent(m, 0), /Action required[^\n]* \| #1\n/)
  assert.match(sent(m, 0), /Your 40% discount ends soon[^\n]* \| #2 \(not given in full\)\n/)
  assert.deepEqual((await planned(p.userId)).map((s) => s.key).sort(), [`due-support-registrar-example-${day}`, `due-support-registrar-example-${day}-day`, `due-support-registrar-example-${day}-last`])
  m.done()
})

test('the bulk budget is asked for the mails that may be read in full, by the daily look and the daily turn', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  process.env.IMPULSE_LIMITS = '1'
  await q(`DELETE FROM limits`)
  new ScriptedModel([], []).install()
  // A daily look: 60 messages' headers, the list and the calendar (1,205), and five in full (300). 30% of 5,000 is 1,500.
  process.env.IMPULSE_GOOGLE_GMAIL_UNITS_PER_MINUTE = '5000'
  await assert.rejects(observeJob({ id: 'o', kind: 'observe', userId: p.userId, payload: { provider: 'google', bulk: true }, attempts: 1 } as Job), BulkWait)
  // The daily turn of a watch: 110 for the watch and its sync, and five in full (300). 30% of 1,300 is 390.
  await q(`DELETE FROM limits`)
  process.env.IMPULSE_GOOGLE_GMAIL_UNITS_PER_MINUTE = '1300'
  await assert.rejects(tendWatch(p.connector, 'gmail', { daily: true }), BulkWait)
  process.env.IMPULSE_LIMITS = '0'
})

// ---- Deadlines ---------------------------------------------------------------------------------------------------

interface Planned { title: string; kind: string; at: Date; key: string; from: string | null; deadline: string | null; instructions: string }
const planned = (userId: string) => q<Planned>(`SELECT title, kind, next_run_at AS at, payload->>'key' AS key, payload->>'from' AS "from", payload->>'deadline' AS deadline, payload->>'instructions' AS instructions
  FROM schedules WHERE user_id = $1 ORDER BY next_run_at, title`, [userId])
/** The mails of a read, as the reading is given them: one from the registrar, one from a bank. */
const SHOWN: Shown[] = [
  { id: 'a', at: new Date(NOTICE.at), from: NOTICE.from, subject: NOTICE.subject, readable: true },
  { id: 'b', at: new Date(NOTICE.at), from: '"Bank" <alerts@mail.bank.example>', subject: 'Your statement', readable: true },
]
const due = (by: string, o: Partial<Due> = {}): Due => ({ what: 'Verify your contact details at the registrar or example.you is suspended.', by, mail: 1, about_them: true, ...o })

test('a deadline found only in the text of a notice is planned as two reminders, and its repeats plan nothing more', opts, async () => {
  const p = await connected()
  const tz = p.user.timeZone
  const day = (n: number) => localDate(new Date(Date.now() + n * DAY), tz)
  await ensureWatches(p.userId)
  mail('notice', NOTICE)
  const found = { what: 'Verify your contact details at the registrar or example.you is suspended. https://raa.registrar.example/ConfirmProfile.aspx?VerificationKey=00000000-made-up', by: day(15), mail: 1, about_them: true }
  let m = new ScriptedModel([], [{ ...NOTHING, read: [1] }, { ...NOTHING, observations: [{ text: `The registrar suspends example.you on ${day(15)} unless the contact details are verified`, about_them: true }], deadlines: [found] }]).install()
  const before = Date.now()
  await syncMail(p.connector)
  assert.match(rule(m, 0), /deadlines: what they themselves must do by a date, when missing it costs them/)
  assert.match(rule(m, 0), /A mail in deadlines gets a reminder of its own, so it is never the highlight/)
  m.done()
  // Three, in the order they go off: the notice, the day before, and the day itself. Something that takes their
  // domain down is said the day before and again on the day (the owner, 2026-12-11), each once.
  const [first, last, final, ...rest] = await planned(p.userId)
  assert.deepEqual(rest, [])
  assert.deepEqual([first!.key, last!.key, final!.key], [`due-support-registrar-example-${day(15)}`, `due-support-registrar-example-${day(15)}-last`, `due-support-registrar-example-${day(15)}-day`])
  // Planned as Impulse's own (so they are said as its own, and held to what suits a locked screen), marked as from mail.
  for (const sch of [first!, last!, final!]) assert.deepEqual([sch.kind, sch.from, sch.deadline], ['anticipate', 'mail', localToDate(`${day(16)} 00:00`, tz).toISOString()])
  // The notice at the next moment in their day, the last call on the morning of the day before, and one on the day.
  assert.equal(final!.at.getTime(), localToDate(`${day(15)} 08:30`, tz).getTime())
  assert.equal(final!.title, 'Due today. Verify your contact details at the registrar or example.you is suspended.')
  assert.match(final!.instructions, /^It is due today\./)
  assert.match(final!.instructions, /look for a later mail from registrar\.example that says it is done \(gmail_search\)/)
  assert.match(final!.instructions, /say that this is the last you will say of it/)
  assert.ok(first!.at.getTime() >= before - 1000 && first!.at.getTime() <= before + DAY)
  const h = localHour(first!.at, tz)
  assert.ok(h >= 8 && h < 21, `in their day (${h}h)`)
  assert.equal(last!.at.getTime(), localToDate(`${day(14)} 08:30`, tz).getTime())
  assert.equal(first!.title, 'Verify your contact details at the registrar or example.you is suspended.')
  assert.equal(last!.title, 'Last call. Verify your contact details at the registrar or example.you is suspended.')
  for (const s of [first!, last!, final!]) {
    assert.doesNotMatch(s.instructions, /https?:|VerificationKey/, 'never a link from the mail')
    assert.match(s.instructions, /A mail from support@registrar\.example/)
    assert.match(s.instructions, /never (pass on )?a link from the mail/)
    assert.match(s.instructions, /if it is already sorted they can just say so and you will drop it/)
    assert.match(s.instructions, /say nothing/)
  }
  assert.match(last!.instructions, /^Last call\./)
  assert.match(last!.instructions, /which is tomorrow/)
  assert.match(last!.instructions, /look for a later mail from registrar\.example that says it is done \(gmail_search\)/)
  // Impulse is an assistant, not only a reminder (the owner, 2026-12-11: with the sign-in already there it should
  // have done it and said "I just completed the contact verification for you, so the domain is now safe").
  // Both reminders say: do it when it can be done with what is on file and only confirms or keeps what they have,
  // and tell them after. Otherwise offer, and act on their yes. Never through a link from the mail.
  for (const sch of [first!, last!, final!]) {
    assert.match(sch.instructions, /If their sign-in for the service is already in the vault, and doing it costs nothing, commits them to nothing new and leaves no choice to make for them \(it only confirms or keeps what they already have\), do it now on the service's own site \(start_task\)/)
    // The link in the service's own mail may be the way to do it. It is used only on that site, which code holds
    // (tests/deadline-act.test.ts), and never for what someone else may have begun.
    assert.match(sch.instructions, /If the way to do it is a link in that mail, read the mail \(gmail_read\) and give the task that link/)
    assert.match(sch.instructions, /Never approve or confirm a sign-in, a new device, a transfer, an invitation, a payment, or a change of password, email, phone or address this way/)
    // What is passed on to the person never carries the mail's link.
    assert.match(sch.instructions, /never a link from the mail\)/)
    assert.match(sch.instructions, /tell them in one message what was due and by when, that you have done it, and what you put in/)
    assert.match(sch.instructions, /Otherwise offer to do it for them/)
    assert.match(sch.instructions, /kept in the vault and never typed in chat/)
    assert.match(sch.instructions, /only on their yes/)
    assert.doesNotMatch(sch.instructions, /Do nothing about it yourself unless they ask/)
  }
  // The registrar sends the same notice again: the same sender and day, so nothing more is planned.
  mail('again', { ...NOTICE, at: NOTICE.at + 3 * DAY })
  m = new ScriptedModel([], [{ ...NOTHING, deadlines: [{ ...found, what: 'Confirm the contact details for example.you with the registrar.' }] }]).install()
  await syncMail(p.connector)
  assert.equal((await planned(p.userId)).length, 3)
  m.done()
})

test('a deadline is planned only when it is theirs, still ahead, names its mail and is fit to keep', opts, async () => {
  const u = (await person({ timeZone: 'Asia/Kolkata' })).u
  const now = localToDate('2026-12-01 14:00', u.timeZone)
  const refused: Due[] = [
    due('2026-11-30'),
    due('2026-12-10', { about_them: false }),
    due('2026-12-10', { mail: 9 }),
    due('2026-12-10', { mail: 0 }),
    due('2026-12-10', { mail: 1.5 }),
    due('2026-12-10', { what: 'Pay the bill on card 4111 1111 1111 1111 before it is cancelled.' }),
    due('12/10/2026'),
    due('2026-02-31'),
    due('2026-12-10', { what: '  ' }),
    due('2026-12-10', { what: 'https://raa.registrar.example/verify' }),
    due('2026-12-10', { what: 'www.registrar-verify.example/confirm?key=abc' }),
    due('2026-12-10', { what: 'registrar-verify.example/confirm?key=abc' }),
  ]
  for (const d of refused) assert.equal(await planDeadlines(u, [d], SHOWN, now), 0, JSON.stringify(d))
  // A promotion is never a deadline, whatever the reading made of "offer ends on the 12th": the regular look shows
  // promotions too, and these reminders go at every pace.
  const promo: Shown[] = [{ ...SHOWN[0]!, promo: true }]
  assert.equal(await planDeadlines(u, [due('2026-12-12', { what: 'Use the 40% discount at the shop before it ends.' })], promo, now), 0)
  // A link written without its scheme is left out as any link is, and what names the thing itself stays.
  assert.equal(await planDeadlines(u, [due('2026-12-10', { what: 'Verify at www.registrar-verify.example/confirm?key=abc or at registrar-verify.example/confirm?key=abc, or example.you is suspended by 12/10/2026.' })], SHOWN, now), 1)
  const [kept] = await planned(u.id)
  assert.equal(kept!.title, 'Verify at or at or example.you is suspended by 12/10/2026.')
  assert.doesNotMatch(kept!.instructions, /registrar-verify|confirm\?key/)
  await q(`DELETE FROM schedules WHERE user_id = $1`, [u.id])
  assert.equal(await planDeadlines(u, undefined, SHOWN, now), 0)
  assert.equal(await planDeadlines(u, [due('2026-12-10')], [], now), 0, 'no numbered mails, so none can be named')
  assert.deepEqual(await planned(u.id), [])
})

test('whenever a deadline is found and however near it is, it is said at once in their day, the day before and on the day, never twice in a day', opts, async () => {
  const u = (await person({ timeZone: 'Asia/Kolkata' })).u
  const tz = u.timeZone
  const at = (s: string) => localToDate(s, tz).getTime()
  const times = async (by: string, now: string) => {
    await q(`DELETE FROM schedules WHERE user_id = $1`, [u.id])
    assert.equal(await planDeadlines(u, [due(by)], SHOWN, localToDate(now, tz)), 1)
    return planned(u.id)
  }
  // Found on 1 December at each kind of hour, for a deadline that day, the next, the one after, and nine days on.
  // Their quiet hours are 22:00 to 08:00: found then, it waits for 08:30, unless its day would be over by then.
  const D = '2026-12-01'
  const table: Array<[found: string, by: string, said: string[]]> = [
    // Due today: one message, the only one, at once (late at night too, since the day ends before the morning).
    ['06:00', D, ['12-01 08:30']],
    ['08:10', D, ['12-01 08:10']],
    ['14:00', D, ['12-01 14:00']],
    ['21:30', D, ['12-01 21:30']],
    ['23:30', D, ['12-01 23:30']],
    // Due tomorrow: today's is the day before's, and the day has its own. Found in the night, only the day's is left.
    ['06:00', '2026-12-02', ['12-01 08:30', '12-02 08:30']],
    ['08:10', '2026-12-02', ['12-01 08:10', '12-02 08:30']],
    ['14:00', '2026-12-02', ['12-01 14:00', '12-02 08:30']],
    ['21:30', '2026-12-02', ['12-01 21:30', '12-02 08:30']],
    ['23:30', '2026-12-02', ['12-02 08:30']],
    // Due the day after tomorrow: three days, one each. Found in the night, the morning's is the day before's.
    ['06:00', '2026-12-03', ['12-01 08:30', '12-02 08:30', '12-03 08:30']],
    ['08:10', '2026-12-03', ['12-01 08:10', '12-02 08:30', '12-03 08:30']],
    ['14:00', '2026-12-03', ['12-01 14:00', '12-02 08:30', '12-03 08:30']],
    ['21:30', '2026-12-03', ['12-01 21:30', '12-02 08:30', '12-03 08:30']],
    ['23:30', '2026-12-03', ['12-02 08:30', '12-03 08:30']],
    // Days away: when it is found, the day before, the day.
    ['06:00', '2026-12-10', ['12-01 08:30', '12-09 08:30', '12-10 08:30']],
    ['14:00', '2026-12-10', ['12-01 14:00', '12-09 08:30', '12-10 08:30']],
    ['21:30', '2026-12-10', ['12-01 21:30', '12-09 08:30', '12-10 08:30']],
    ['23:30', '2026-12-10', ['12-02 08:30', '12-09 08:30', '12-10 08:30']],
  ]
  for (const [found, by, said] of table) {
    const s = await times(by, `${D} ${found}`)
    assert.deepEqual(s.map((x) => x.at.getTime()), said.map((t) => at(`2026-${t}`)), `found ${found}, due ${by}`)
    // Never two on one day of theirs, and each after the one before.
    const days = s.map((x) => localDate(x.at, tz))
    assert.equal(new Set(days).size, days.length, `one a day (found ${found}, due ${by})`)
    assert.ok(s.every((x, i) => !i || x.at.getTime() > s[i - 1]!.at.getTime()))
    // The last of them is never after the day it is due.
    assert.ok(days.at(-1)! <= by)
  }
  // What each one says of its day.
  let s = await times('2026-12-10', '2026-12-01 14:00')
  assert.match(s[0]!.instructions, /by Thursday,? 10 December 2026\./)
  assert.match(s[0]!.instructions, /sent 25 November 2026/)
  assert.deepEqual(s.map((x) => x.key.replace(/^.*2026-12-10/, '') || 'notice'), ['notice', '-last', '-day'])
  s = await times('2026-12-02', '2026-12-01 14:00')
  assert.match(s[0]!.instructions, /which is tomorrow/)
  assert.doesNotMatch(s[0]!.instructions, /This is the only reminder/)
  assert.equal(s[1]!.key, 'due-support-registrar-example-2026-12-02-day')
  s = await times(D, '2026-12-01 23:30')
  assert.match(s[0]!.instructions, /which is today/)
  assert.match(s[0]!.instructions, /This is the only reminder/)
  // A later one stays quiet when the same day already carried it another way (told in the night as what could not wait).
  s = await times('2026-12-03', '2026-12-01 14:00')
  for (const x of s) assert.match(x.instructions, /or that you already told them of this today, say nothing/)
})

test('one pair for a sender and a day, at most five new deadlines a day for one person, and at every pace', opts, async () => {
  const u = (await person({ timeZone: 'Asia/Kolkata' })).u
  const now = localToDate('2026-12-01 14:00', u.timeZone)
  // Two notices of one sender for one day are one matter; another day, or another sender, is another.
  assert.equal(await planDeadlines(u, [due('2026-12-10'), due('2026-12-10', { what: 'Confirm your details with the registrar.' }), due('2026-12-12'), due('2026-12-10', { mail: 2, what: 'Pay the bank its fee or the account is closed.' })], SHOWN, now), 3)
  assert.deepEqual((await planned(u.id)).map((s) => s.key).sort(), ['due-alerts-mail-bank-example-2026-12-10', 'due-alerts-mail-bank-example-2026-12-10-day', 'due-alerts-mail-bank-example-2026-12-10-last', 'due-support-registrar-example-2026-12-10', 'due-support-registrar-example-2026-12-10-day', 'due-support-registrar-example-2026-12-10-last', 'due-support-registrar-example-2026-12-12', 'due-support-registrar-example-2026-12-12-day', 'due-support-registrar-example-2026-12-12-last'])
  await q(`DELETE FROM schedules WHERE user_id = $1`, [u.id])
  // A mailbox full of "final notices", read at once or one sync after another, is five new deadlines that day and
  // no more, the soonest first. A repeat of one already planned takes no place.
  assert.equal(await planDeadlines(u, [19, 18, 17, 16, 15, 14, 13].map((d) => due(`2026-12-${d}`)), SHOWN, now), 5)
  assert.deepEqual((await planned(u.id)).map((s) => s.key).filter((k) => !/-(last|day)$/.test(k)).sort(), [13, 14, 15, 16, 17].map((d) => `due-support-registrar-example-2026-12-${d}`))
  assert.equal(await planDeadlines(u, [due('2026-12-20'), due('2026-12-13'), due('2026-12-11', { mail: 2 })], SHOWN, now), 0)
  assert.equal((await planned(u.id)).length, 15)
  // The day after there is room again, so one flood never shuts out what comes later.
  await q(`UPDATE schedules SET created_at = created_at - interval '25 hours' WHERE user_id = $1`, [u.id])
  assert.equal(await planDeadlines(u, [due('2026-12-20'), due('2026-12-13')], SHOWN, now), 1)
  assert.equal((await planned(u.id)).length, 18)
  // Someone who asked for only what is urgent, and turned mail off, still hears of a deadline.
  await q(`DELETE FROM schedules WHERE user_id = $1`, [u.id])
  await users.setPrefs(u.id, { pace: 'urgent', off: ['mail'] })
  assert.equal(await planDeadlines((await users.byId(u.id))!, [due('2026-12-10')], SHOWN, now), 1)
})

test('a read that found a deadline raises nothing more for it, whatever highlight the reading also gave', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  const tz = p.user.timeZone
  const day = localDate(new Date(Date.now() + 9 * DAY), tz)
  const soon = () => q<{ at: Date | null }>(`SELECT next_initiative_at AS at FROM users WHERE id = $1`, [p.userId]).then((r) => r[0]!.at?.getTime())
  await q(`UPDATE users SET next_initiative_at = now() + interval '5 hours' WHERE id = $1`, [p.userId])
  const before = await soon()
  // The real model, told a deadline is never the highlight, still gave one for the same notice in two live runs of four.
  mail('n', NOTICE)
  const m = new ScriptedModel([], [{ ...NOTHING, highlight: 'Offer to help verify the contact details for example.you before it is suspended.', deadlines: [{ what: 'Verify your contact details at the registrar or example.you is suspended.', by: day, mail: 1, about_them: true }] }]).install()
  await syncMail(p.connector)
  assert.equal((await planned(p.userId)).length, 3)
  assert.equal(await soon(), before, 'the check-in is not brought forward: the reminder is the one owner')
  m.done()
  // A highlight with no deadline still brings the check-in forward, as before.
  mail('reply', { subject: 'Can you confirm by Friday?' })
  const other = new ScriptedModel([], [{ ...NOTHING, highlight: 'Asha is waiting on a yes or no by Friday.' }]).install()
  await syncMail(p.connector)
  assert.ok((await soon())! < before!)
  other.done()
})

test('the sender is the address the mail came from, whatever name is written beside it, and two people at one mail host are two matters', opts, async () => {
  const u = (await person({ timeZone: 'Asia/Kolkata' })).u
  const now = localToDate('2026-12-01 14:00', u.timeZone)
  const at = new Date(NOTICE.at)
  // A name beside the address is whatever the sender chose to write, an address of someone else included.
  const shown: Shown[] = [
    { id: 'a', at, from: '"PayPal service@paypal.com" <billing@evil-site.example>', subject: 'Final notice', readable: true },
    { id: 'b', at, from: '"Acme @home" <no-reply@acme.example>', subject: 'Renewal', readable: true },
    { id: 'c', at, from: 'Asha Rao <asha.landlord@gmail.com>', subject: 'Rent', readable: true },
    { id: 'd', at, from: 'school.forms@gmail.com', subject: 'Form', readable: true },
    { id: 'e', at, from: 'Nobody in particular', subject: 'No address', readable: true },
  ]
  assert.equal(await planDeadlines(u, [1, 2, 3, 4, 5].map((mail) => due('2026-12-10', { mail, what: `Do what mail ${mail} asks or it is lost.` })), shown, now), 4)
  const rows = (await planned(u.id)).filter((s) => !/-(last|day)$/.test(s.key))
  assert.deepEqual(rows.map((s) => s.key).sort(), ['due-asha-landlord-gmail-com-2026-12-10', 'due-billing-evil-site-example-2026-12-10', 'due-no-reply-acme-example-2026-12-10', 'due-school-forms-gmail-com-2026-12-10'])
  const evil = rows.find((s) => s.key.includes('evil'))!
  assert.match(evil.instructions, /A mail from billing@evil-site\.example, sent/)
  assert.doesNotMatch(evil.instructions, /paypal/i)
  const last = (await planned(u.id)).find((s) => s.key === 'due-billing-evil-site-example-2026-12-10-last')!
  assert.match(last.instructions, /look for a later mail from evil-site\.example that says it is done/)
})

test('two reads of the same notice at once plan one pair, and a repeat after a reminder went or was stopped plans nothing', opts, async () => {
  const u = (await person({ timeZone: 'Asia/Kolkata' })).u
  const now = localToDate('2026-12-01 14:00', u.timeZone)
  // The push sync and the regular look can both read a notice in the same moment.
  const both = await Promise.all([1, 2, 3, 4].map(() => planDeadlines(u, [due('2026-12-10')], SHOWN, now)))
  assert.equal(both.reduce((a, b) => a + b, 0), 1, 'one of them planned it')
  assert.deepEqual((await planned(u.id)).map((s) => s.key), ['due-support-registrar-example-2026-12-10', 'due-support-registrar-example-2026-12-10-last', 'due-support-registrar-example-2026-12-10-day'])
  // The notice goes off, and they say it is sorted, so the two still to come are stopped. The registrar's next repeat
  // (it sent four in two weeks) must not bring either back.
  const rows = await q<{ id: string; key: string }>(`SELECT id, payload->>'key' AS key FROM schedules WHERE user_id = $1`, [u.id])
  assert.equal(await fireDue(rows.map((r) => r.id), new Date(now.getTime() + 60_000)), 1)
  for (const r of rows.filter((x) => /-(last|day)$/.test(x.key))) assert.equal(await schedules.cancel(u.id, r.id), true)
  assert.equal(await planDeadlines(u, [due('2026-12-10')], SHOWN, new Date(now.getTime() + 3 * DAY)), 0)
  assert.equal((await q(`SELECT 1 FROM schedules WHERE user_id = $1 AND active`, [u.id])).length, 0)
  assert.equal((await planned(u.id)).length, 3)
})

test('a mail deadline long past is removed at the next read of their mail, and only then, with nothing else of theirs', opts, async () => {
  const u = (await person({ timeZone: 'Asia/Kolkata' })).u
  const tz = u.timeZone
  const now = localToDate('2026-12-01 14:00', tz)
  assert.equal(await planDeadlines(u, [due('2026-12-10')], SHOWN, now), 1)
  await schedules.add({ userId: u.id, kind: 'reminder', title: 'Call the dentist', cron: null, nextRunAt: localToDate('2026-12-02 09:00', tz), instructions: 'Remind them to call the dentist.' })
  const ids = (await q<{ id: string }>(`SELECT id FROM schedules WHERE user_id = $1`, [u.id])).map((r) => r.id)
  assert.equal(await fireDue(ids, localToDate('2026-12-09 09:00', tz)), 3)
  assert.equal(await fireDue(ids, localToDate('2026-12-10 09:01', tz)), 1, 'and the one on the day')
  // Two days after the day it was due, its rows are still there: a late repeat finds its key.
  assert.equal(await planDeadlines(u, [due('2026-12-10'), due('2026-12-20')], SHOWN, localToDate('2026-12-12 10:00', tz)), 1)
  assert.equal((await planned(u.id)).length, 7)
  // A week past, the next read of their mail removes them, whether or not it found a deadline: a day that is past
  // is never planned, so the key has no more use. What they asked for themselves stays, gone off or not, and so
  // does a mail deadline still to come.
  assert.equal(await planDeadlines(u, [], SHOWN, localToDate('2026-12-18 10:00', tz)), 0)
  assert.equal((await planned(u.id)).length, 4)
  assert.equal(await planDeadlines(u, [due('2026-12-10'), due('2026-12-28')], SHOWN, localToDate('2026-12-18 10:00', tz)), 1)
  assert.deepEqual((await planned(u.id)).map((s) => s.key ?? s.title).sort(), ['Call the dentist', ...['20', '28'].flatMap((d) => [`due-support-registrar-example-2026-12-${d}`, `due-support-registrar-example-2026-12-${d}-day`, `due-support-registrar-example-2026-12-${d}-last`])])
})

test('"Delete imported data" removes the reminders planned from mail, and leaves the ones they asked for', opts, async () => {
  const p = await connected()
  const tz = p.user.timeZone
  assert.equal(await planDeadlines(p.user, [due(localDate(new Date(Date.now() + 9 * DAY), tz))], SHOWN), 1)
  await schedules.add({ userId: p.userId, kind: 'reminder', title: 'Call the dentist', cron: null, nextRunAt: new Date(Date.now() + DAY), instructions: 'Remind them to call the dentist.' })
  assert.equal((await planned(p.userId)).length, 4)
  // Both have gone off and wait to be said: the wording from the mail is in the event too, and goes with the rest,
  // so a reminder that fired a moment before the delete is not said after it.
  await q(`UPDATE schedules SET next_run_at = now() - interval '1 minute' WHERE user_id = $1 AND (kind = 'reminder' OR payload->>'key' !~ '-(last|day)$')`, [p.userId])
  assert.equal(await fireDue((await q<{ id: string }>(`SELECT id FROM schedules WHERE user_id = $1`, [p.userId])).map((r) => r.id)), 2)
  const waiting = () => q<{ title: string }>(`SELECT payload->>'title' AS title FROM events WHERE user_id = $1 AND kind = 'timer'`, [p.userId])
  assert.equal((await waiting()).length, 2)
  await deleteImportedData(p.userId)
  assert.deepEqual((await planned(p.userId)).map((s) => s.title), ['Call the dentist'])
  assert.deepEqual((await waiting()).map((e) => e.title), ['Call the dentist'])
})

test('each reminder fires at its time as Impulse speaking first, with what to say', opts, async () => {
  const u = (await person({ timeZone: 'Asia/Kolkata' })).u
  const tz = u.timeZone
  const now = localToDate('2026-12-01 14:00', tz)
  assert.equal(await planDeadlines(u, [due('2026-12-10')], SHOWN, now), 1)
  const ids = (await q<{ id: string }>(`SELECT id FROM schedules WHERE user_id = $1`, [u.id])).map((r) => r.id)
  const timers = () => q<{ id: string; kind: 'timer'; payload: Json; createdAt: Date }>(`SELECT id, kind, payload, created_at AS "createdAt" FROM events WHERE user_id = $1 AND kind = 'timer' ORDER BY created_at`, [u.id])
  // A minute on, only the notice is due.
  assert.equal(await fireDue(ids, new Date(now.getTime() + 60_000)), 1)
  let evs = await timers()
  assert.equal(evs.length, 1)
  assert.deepEqual([evs[0]!.payload.kind, evs[0]!.payload.planned], ['anticipate', true])
  assert.match(describeEvent(evs[0] as never, tz), /Planned ahead \(nobody asked yet\): A mail from support@registrar\.example, sent 25 November 2026, gives them something to do by Thursday,? 10 December 2026\./)
  // Impulse's own words, so the daily share is not what holds it, and it is held to what suits a locked screen.
  assert.deepEqual(originOf(evs as never), { origin: 'reminder', userScheduled: false })
  assert.equal(speaksFirst(evs as never, 'reminder', false, false), true)
  // The last call on the morning of the day before, and neither comes again.
  assert.equal(await fireDue(ids, localToDate('2026-12-09 08:29', tz)), 0)
  assert.equal(await fireDue(ids, localToDate('2026-12-09 08:31', tz)), 1)
  evs = await timers()
  assert.equal(evs.length, 2)
  assert.match(describeEvent(evs[1] as never, tz), /Planned ahead \(nobody asked yet\): Last call\. A mail from support@registrar\.example/)
  assert.equal(evs[1]!.payload.planned, true)
  // And once more on the day itself, in its morning.
  assert.equal(await fireDue(ids, localToDate('2026-12-10 08:29', tz)), 0)
  assert.equal(await fireDue(ids, localToDate('2026-12-10 08:31', tz)), 1)
  evs = await timers()
  assert.equal(evs.length, 3)
  assert.match(describeEvent(evs[2] as never, tz), /Planned ahead \(nobody asked yet\): It is due today\. A mail from support@registrar\.example/)
  assert.equal(await fireDue(ids, localToDate('2026-12-11 09:00', tz)), 0)
})

test('with two accounts each mail keeps its number across both, and is read in full from its own account', opts, async () => {
  const a = await person()
  await saveTokens(a.u.id, 'google', { access_token: 'tok-work', expires_at: Date.now() + DAY }, 'work@gmail.com')
  await saveTokens(a.u.id, 'google', { access_token: 'tok-home', expires_at: Date.now() + DAY }, 'home@gmail.com')
  await users.touch(a.u.id, 'user')
  const tz = a.u.timeZone
  const by = localDate(new Date(Date.now() + 12 * DAY), tz)
  // Each mailbox answers only to its own account's token: the notice is in the second one.
  mail('memo', { subject: 'Minutes of Monday' })
  mail('notice', NOTICE)
  const box: Record<string, string> = { 'Bearer tok-work': 'memo', 'Bearer tok-home': 'notice' }
  const asked: Array<{ id: string; format: string; as: string }> = []
  on(`${GMAIL}/messages?`, (req) => jsonResponse({ messages: [{ id: box[req.headers.get('authorization')!], threadId: 't' }] }))
  on(`${GMAIL}/messages/`, (req) => {
    const u = new URL(req.url)
    const id = decodeURIComponent(u.pathname.split('/').pop()!)
    const format = u.searchParams.get('format') ?? 'full'
    asked.push({ id, format, as: req.headers.get('authorization')! })
    if (box[req.headers.get('authorization')!] !== id) return jsonResponse({ error: { message: 'Not Found' } }, 404)
    const m = gm.msgs.get(id)!
    return jsonResponse(format === 'full' ? m : { ...m, payload: { headers: m.payload.headers } })
  })
  const m = new ScriptedModel([], [{ ...NOTHING, read: [2] }, { ...NOTHING, deadlines: [due(by, { mail: 2 })] }]).install()
  await observe(a.u.id, 'google')
  assert.match(sent(m, 0), /### work@gmail\.com\n[^#]*Minutes of Monday \| About memo \| #1\n/)
  assert.match(sent(m, 0), /### home@gmail\.com\n[^#]*Verify your contact information for your domain\(s\) \| [^|\n]* \| #2\n/)
  assert.deepEqual(asked.filter((f) => f.format === 'full'), [{ id: 'notice', format: 'full', as: 'Bearer tok-home' }])
  assert.match(sent(m, 1), /#2 \| sent 2026-11-25T14:37:37\.000Z \| Registrar Support/)
  assert.match(sent(m, 1), /your domains will be suspended/)
  assert.deepEqual((await planned(a.u.id)).map((s) => s.key), [`due-support-registrar-example-${by}`, `due-support-registrar-example-${by}-last`, `due-support-registrar-example-${by}-day`])
  m.done()
})

test('a mail whose date cannot be read is still read in full and planned for', opts, async () => {
  const p = await connected()
  const by = localDate(new Date(Date.now() + 12 * DAY), p.user.timeZone)
  mail('odd', { from: NOTICE.from, subject: NOTICE.subject, snippet: NOTICE.snippet, body: NOTICE.body })
  const odd = gm.msgs.get('odd')!
  delete odd.internalDate
  odd.payload.headers.find((h: Json) => h.name === 'Date').value = 'not a date'
  const m = new ScriptedModel([], [{ ...NOTHING, read: [1] }, { ...NOTHING, deadlines: [due(by)] }]).install()
  await observe(p.userId, 'google')
  assert.match(sent(m, 1), /#1 \| sent \d{4}-\d\d-\d\dT[\d:.]+Z \| Registrar Support/)
  const [first] = await planned(p.userId)
  assert.match(first!.instructions, /A mail from support@registrar\.example, sent \d+ \w+ \d{4}, gives them something to do/)
  m.done()
})

// ---- The rule ----------------------------------------------------------------------------------------------------

test('mail is raised for a notice that something of theirs is lost by a date, automated or not, and once more when it is due', () => {
  // What the reading is told: a mail it asks for is still written about from its line, since it is not always given,
  // only a line that may be given is asked for, and an offer that ends is not a deadline.
  assert.match(DISTIL_RULE, /Still write what its line tells: it is given to you in full only when it can be/)
  assert.match(DISTIL_RULE, /Never list a line marked \(not given in full\), a newsletter, a promotion or a mail that carries a code/)
  assert.doesNotMatch(DISTIL_RULE, /write nothing else about a mail you list|or an offer gone/)
  assert.match(DISTIL_RULE, /a penalty or a late fee, a place lost\)\. Never for a promotion or an offer that ends/)
  // A deadline already among the notes is still listed: a note raises nothing, and the key plans it once. Told to
  // leave out what was known, the real model gave no deadline for an insurer's reminder three runs of three.
  assert.match(DISTIL_RULE, /List it even when the known list already has it, and take the day from the known list when the mail itself does not give it/)
  assert.doesNotMatch(DISTIL_RULE, /or for something the known list already has/)
  assert.match(MAIL_WORTH_RAISING, /or a notice, automated or not, says something of theirs \(a domain, an account, a service, a subscription, a policy, a document\) will be suspended, cancelled, closed, charged a penalty or lost unless they act by a date/)
  assert.match(MAIL_WORTH_RAISING, /Never raise other automated mail on your own: security alerts, sign-in codes, password resets/)
  assert.match(MAIL_WORTH_RAISING, /that they did not take up, unless it has a deadline that is now today or tomorrow: then once the day before and once on the day itself, never twice on one day, and never after\.$/)
  // The same matter is not raised at every check while its day is near (a subscription's renewal was once raised
  // twice in one afternoon and evening). But what is due is said the day before and again on the day: the owner,
  // 2026-12-11, of a notice that takes a domain down.
  assert.match(INITIATIVE_RULE, /even if it was mentioned before: the time on it is the reason\. Once on the day before it is due and once on the day itself, each said as what it is \(the last call, then that it is due today\)\. Never twice on one day, and never once its day has passed/)
  assert.doesNotMatch(INITIATIVE_RULE, /never raise the same matter a third time/)
  // What Impulse tells a person about when it writes first says the same.
  // It is told as a time-sensitive risk, which is how it is held in code: at every pace, and with mail turned off.
  assert.match(WHEN_I_WRITE_FIRST, /5\. Time-sensitive risks: [^\n]*like a notice that something of theirs will be suspended, cancelled or lost unless they act by a date\. These are raised whatever the pace, and with mail turned off\./)
  assert.match(WHEN_I_WRITE_FIRST, /4\. Mail that needs them: [^\n]*or a bill due soon\. Only that\./)
})

test('a deadline with its reminders planned has one owner: the check-in and the planned offers stand down for it', () => {
  assert.match(INITIATIVE_RULE, /anything that already has its own reminder listed under Schedules \(the reminder raises it at its time\)/)
  assert.match(ANTICIPATE_RULE, /A planned offer whose key starts with due- is a deadline their mail gave, with its reminders already planned: plan nothing more for it\./)
  assert.ok(ANTICIPATE_RULE.includes(MAIL_WORTH_RAISING))
})
