// A notice that something of theirs will be suspended by a date (a registrar's "verify your contact details") once
// went unraised: the date was only in the mail's text, and only its preview was read. So the model may ask for a few
// mails in full, each read once and kept nowhere. Google and the model are stand-ins.
import { hasDb, jsonResponse, on, opts, person, reset, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { users, type Job } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { ensureWatches, tendWatch } from '../src/connect/push.ts'
import { syncMail } from '../src/connect/mailsync.ts'
import { observe, observeJob } from '../src/connect/observe.ts'
import { BODY_CHARS, MOST_BODIES, pacing } from '../src/connect/google.ts'
import { BulkWait } from '../src/connect/quota.ts'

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
const gm = { msgs: new Map<string, Json>(), history: [] as Array<{ id: number; m: Json }>, hid: 100, fetched: [] as Array<{ id: string; format: string }>, failFull: '', goneFull: '' }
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
  gm.msgs.clear(); gm.history.length = 0; gm.hid = 100; gm.fetched.length = 0; gm.failFull = ''; gm.goneFull = ''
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
    { ...NOTHING, observations: [{ text: 'The registrar suspends example.you on 10 Dec 2026 unless the contact details are verified', about_them: true }] },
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
