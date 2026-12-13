// Google by push (#304, 2C items 2 and 3): Calendar channels and Gmail watches for really active people, webhooks that
// check who sent them, store a job and answer, syncs that read only what changed, a copy of the calendar the
// background readers use while push is live, and awaited mail looked for at once. Google and the model are stand-ins.
import { api, hasDb, jsonResponse, on, opts, person, reset, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createSign, generateKeyPairSync } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { closeDb, q } from '../src/db/pool.ts'
import { events, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { syncCalendar, upcomingEvents } from '../src/connect/calsync.ts'
import { sameSecret, bucketFor, ensureWatches, queueWatchWork, SYNC_CALENDAR, SYNC_MAIL, MAIL_WAITS_NOW, TEND_WATCH, tendWatch, unwatchPerson } from '../src/connect/push.ts'
import { copyOf, gmailHook, MAIL_BUCKET_MS, syncMail } from '../src/connect/mailsync.ts'
import { BULK } from '../src/db/repo.ts'
import { forgetKeys, GOOGLE_CERTS } from '../src/connect/pubsub.ts'
import { observe } from '../src/connect/observe.ts'
import { eveningCheck } from '../src/worker.ts'
import { anticipate } from '../src/memory/patterns.ts'
import { checkMailWaits, openMailWait } from '../src/connect/mailwait.ts'
import { handlerOf } from '../src/runnow.ts'

type Json = Record<string, any>
const HOUR = 3600_000
const DAY = 24 * HOUR
const CAL = 'https://www.googleapis.com/calendar/v3'
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
const PUSH = { calendar: true, topic: 'projects/impulse-test/topics/gmail', audience: 'https://app.example/api/webhooks/google/gmail', serviceAccount: 'push@impulse-test.iam.gserviceaccount.com' }
const realPush = { ...config.google.push }

before(async () => {
  if (hasDb) await startServer()
})
beforeEach(async () => {
  reset()
  forgetKeys()
  process.env.IMPULSE_LIMITS = '0'
  Object.assign(config.google.push, PUSH)
  if (hasDb) await wipe()
  googleStandIns()
})
afterEach(() => {
  uninstall()
  Object.assign(config.google.push, realPush)
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  if (hasDb) {
    await stopServer()
    await closeDb()
  }
})

// ---- Stand-ins --------------------------------------------------------------------------------------------------

/** A calendar that keeps a version per change, so a sync token says what is new since. */
const cal = { events: new Map<string, Json>(), changes: [] as Array<{ v: number; e: Json }>, v: 1, gone: false, watches: [] as Json[], stopped: [] as Json[], reads: [] as string[] }
function calEvent(e: Json) {
  cal.v++
  if (e.status === 'cancelled') cal.events.delete(e.id)
  else cal.events.set(e.id, e)
  cal.changes.push({ v: cal.v, e })
}
const at = (ms: number) => ({ dateTime: new Date(ms).toISOString() })

/** A mailbox with a history: each mail added is one history record. */
const gm = { msgs: new Map<string, Json>(), history: [] as Array<{ id: number; m: Json }>, hid: 100, expired: false, watches: [] as Json[], stops: 0, fetched: [] as string[], failOn: '' }
function mail(id: string, o: { from?: string; subject?: string; snippet?: string; labels?: string[]; at?: number } = {}) {
  gm.hid++
  const m = { id, threadId: `t-${id}`, labelIds: o.labels ?? ['INBOX', 'UNREAD'], snippet: o.snippet ?? `About ${id}`, internalDate: String(o.at ?? Date.now()), payload: { headers: [{ name: 'From', value: o.from ?? 'Asha <asha@example.com>' }, { name: 'Subject', value: o.subject ?? `Subject ${id}` }, { name: 'Date', value: new Date(o.at ?? Date.now()).toUTCString() }] } }
  gm.msgs.set(id, m)
  gm.history.push({ id: gm.hid, m: { id, threadId: m.threadId, labelIds: m.labelIds } })
}

function googleStandIns() {
  cal.events.clear(); cal.changes.length = 0; cal.v = 1; cal.gone = false; cal.watches.length = 0; cal.stopped.length = 0; cal.reads.length = 0
  gm.msgs.clear(); gm.history.length = 0; gm.hid = 100; gm.expired = false; gm.watches.length = 0; gm.stops = 0; gm.fetched.length = 0; gm.failOn = ''
  on(`${CAL}/calendars/primary/events/watch`, async (req) => {
    const b = (await req.json()) as Json
    cal.watches.push(b)
    return jsonResponse({ kind: 'api#channel', id: b.id, resourceId: `res-${cal.watches.length}`, expiration: String(Date.now() + 7 * DAY) })
  })
  on(`${CAL}/channels/stop`, async (req) => {
    cal.stopped.push((await req.json()) as Json)
    return new Response(null, { status: 204 })
  })
  on(`${CAL}/calendars/primary/events?`, (req) => {
    const u = new URL(req.url)
    cal.reads.push(u.search)
    const token = u.searchParams.get('syncToken')
    if (token) {
      if (cal.gone) return jsonResponse({ error: { message: 'Sync token is no longer valid, a full sync is required.' } }, 410)
      return jsonResponse({ items: cal.changes.filter((c) => c.v > Number(token)).map((c) => c.e), nextSyncToken: String(cal.v) })
    }
    const items = [...cal.events.values()]
    if (u.searchParams.get('orderBy')) items.sort((a, b) => String(a.start?.dateTime ?? a.start?.date).localeCompare(String(b.start?.dateTime ?? b.start?.date)))
    return jsonResponse({ items, ...(u.searchParams.get('timeMin') && !u.searchParams.get('orderBy') ? { nextSyncToken: String(cal.v) } : {}) })
  })
  on(`${GMAIL}/history?`, (req) => {
    if (gm.expired) return jsonResponse({ error: { message: 'Requested entity was not found.' } }, 404)
    const start = Number(new URL(req.url).searchParams.get('startHistoryId'))
    const recs = gm.history.filter((h) => h.id > start)
    return jsonResponse({ ...(recs.length ? { history: recs.map((h) => ({ id: String(h.id), messagesAdded: [{ message: h.m }] })) } : {}), historyId: String(gm.hid) })
  })
  on(`${GMAIL}/messages/`, (req) => {
    const id = decodeURIComponent(new URL(req.url).pathname.split('/').pop()!)
    gm.fetched.push(id)
    if (gm.failOn === id) return jsonResponse({ error: { message: 'Backend Error' } }, 500)
    const m = gm.msgs.get(id)
    return m ? jsonResponse(m) : jsonResponse({ error: { message: 'Not Found' } }, 404)
  })
  on(`${GMAIL}/messages?`, () => jsonResponse({ messages: [...gm.msgs.values()].filter((m) => !m.labelIds.some((l: string) => /PROMOTIONS|SOCIAL/.test(l))).reverse().map((m) => ({ id: m.id, threadId: m.threadId })) }))
  on(`${GMAIL}/profile`, () => jsonResponse({ emailAddress: 'me@gmail.com', historyId: String(gm.hid) }))
  on(`${GMAIL}/watch`, async (req) => {
    gm.watches.push((await req.json()) as Json)
    return jsonResponse({ historyId: String(gm.hid), expiration: String(Date.now() + 7 * DAY) })
  })
  on(`${GMAIL}/stop`, () => {
    gm.stops++
    return new Response(null, { status: 204 })
  })
  on(GOOGLE_CERTS, () => jsonResponse({ keys: [{ ...publicJwk, kid: 'k1', alg: 'RS256', use: 'sig' }] }, 200))
}

// Pub/Sub's signing key, as Google's would be.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const publicJwk = publicKey.export({ format: 'jwk' }) as Json
function token(claims: Json = {}, o: { kid?: string; key?: typeof privateKey } = {}) {
  const b = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const body = `${b({ alg: 'RS256', kid: o.kid ?? 'k1', typ: 'JWT' })}.${b({ iss: 'https://accounts.google.com', aud: PUSH.audience, email: PUSH.serviceAccount, email_verified: true, iat: now, exp: now + 3600, sub: '1', ...claims })}`
  return `Bearer ${body}.${createSign('RSA-SHA256').update(body).sign(o.key ?? privateKey).toString('base64url')}`
}
const pushBody = (email: string, historyId: number | string) => ({ message: { data: Buffer.from(JSON.stringify({ emailAddress: email, historyId })).toString('base64'), messageId: '1', publishTime: new Date().toISOString() }, subscription: 'projects/impulse-test/subscriptions/gmail' })

/** A really active person with one Google account, its connector id. */
async function connected(account = 'me@gmail.com') {
  const a = await person()
  await saveTokens(a.u.id, 'google', { access_token: 'tok', expires_at: Date.now() + DAY }, account)
  await users.touch(a.u.id, 'user')
  const [c] = await q<{ id: string }>(`SELECT id FROM connectors WHERE user_id = $1`, [a.u.id])
  return { userId: a.u.id, connector: c!.id, user: (await users.byId(a.u.id))! }
}
/** A fake response for calling a webhook handler directly, at a chosen moment. */
function fakeRes() {
  const r = { status: 0, body: '', writeHead(s: number) { r.status = s; return r }, end(b?: string) { r.body = b ?? '' } }
  return r as typeof r & ServerResponse
}
const fakeReq = (headers: Record<string, string>) => ({ headers, url: '/api/webhooks/google/gmail' }) as unknown as IncomingMessage
const jobsOf = (kind: string) => q<{ id: string; run_at: Date; payload: Json; user_id: string; priority: number }>(`SELECT id, run_at, payload, user_id, priority FROM jobs WHERE kind = $1 AND done_at IS NULL ORDER BY created_at`, [kind])
const DISTILLED = { observations: [], highlight: '', orders: [] }

// ---- Calendar ----------------------------------------------------------------------------------------------------

test('a Calendar watch starts with a random channel and secret, and a full read of the window', opts, async () => {
  const p = await connected()
  calEvent({ id: 'e1', summary: 'Dentist', start: at(Date.now() + DAY), end: at(Date.now() + DAY + HOUR), status: 'confirmed', updated: new Date().toISOString() })
  calEvent({ id: 'far', summary: 'Too far', start: at(Date.now() + 60 * DAY), end: at(Date.now() + 60 * DAY + HOUR), status: 'confirmed' })
  const out = await ensureWatches(p.userId, { baseUrl: 'https://preview.example/' })
  assert.deepEqual(out.map((o) => [o.kind, o.status]), [['calendar', 'started'], ['gmail', 'started']])
  assert.equal(cal.watches[0]!.address, 'https://preview.example/api/webhooks/google/calendar')
  assert.equal(cal.watches[0]!.type, 'web_hook')
  assert.ok(String(cal.watches[0]!.token).length >= 24)
  const [w] = await q<Json>(`SELECT channel_id, resource_id, token, cursor, expires_at, checked_at FROM google_watches WHERE connector_id = $1 AND kind = 'calendar'`, [p.connector])
  assert.equal(w!.channel_id, cal.watches[0]!.id)
  assert.equal(w!.resource_id, 'res-1')
  assert.ok(w!.cursor && w!.checked_at, 'synced in full at once')
  assert.deepEqual((await q<{ title: string }>(`SELECT title FROM google_events WHERE connector_id = $1`, [p.connector])).map((r) => r.title), ['Dentist'], 'only the window is kept')
  assert.ok(!cal.reads.some((r) => r.includes('orderBy')), 'no orderBy beside a sync token')
  // A second call finds both live and starts nothing.
  assert.deepEqual((await ensureWatches(p.userId)).map((o) => o.status), ['live', 'live'])
})

test('the Calendar webhook refuses a missing or wrong secret, drops an unknown channel, and stores a job before it answers', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  const [w] = await q<{ channel_id: string; token: string }>(`SELECT channel_id, token FROM google_watches WHERE kind = 'calendar'`)
  const hook = (h: Record<string, string>) => api('/api/webhooks/google/calendar', { method: 'POST', headers: h })
  assert.equal((await hook({ 'x-goog-channel-id': w!.channel_id })).status, 401, 'no secret')
  assert.equal((await hook({ 'x-goog-channel-id': w!.channel_id, 'x-goog-channel-token': 'guess' + w!.token.slice(5) })).status, 401, 'a wrong secret')
  assert.equal((await hook({ 'x-goog-channel-id': 'not-ours', 'x-goog-channel-token': w!.token })).status, 200, 'a channel no longer kept is acknowledged')
  assert.equal((await hook({ 'x-goog-channel-id': w!.channel_id, 'x-goog-channel-token': w!.token, 'x-goog-resource-state': 'sync' })).status, 200)
  assert.equal((await jobsOf(SYNC_CALENDAR)).length, 0, 'nothing stored for those')
  // A burst of changes is one sync, due when its half minute ends.
  for (let i = 0; i < 3; i++) assert.equal((await hook({ 'x-goog-channel-id': w!.channel_id, 'x-goog-channel-token': w!.token, 'x-goog-resource-state': 'exists' })).status, 200)
  const queued = await jobsOf(SYNC_CALENDAR)
  assert.ok(queued.length >= 1 && queued.length <= 2, 'one sync per half minute (two only across its edge)')
  assert.equal(queued[0]!.payload.connectorId, p.connector)
  assert.ok(queued[0]!.run_at.getTime() > Date.now() - 1000 && queued[0]!.run_at.getTime() <= Date.now() + 30_000)
  assert.equal(queued[0]!.priority, BULK, 'behind replies: a person waiting on Impulse is never queued behind a sync')
})

test('two secrets of the same length in characters but not in bytes are unequal, not an error', () => {
  // Comparing lengths as text and then bytes threw, so a crafted token got a 500 where it should be refused.
  assert.equal(sameSecret('abcé', 'abcd'), false)
  assert.equal(sameSecret('abcd', 'abcé'), false)
  assert.equal(sameSecret('abcé', 'abcé'), true)
  assert.equal(sameSecret('', ''), true)
  assert.equal(sameSecret('abcd', 'abc'), false)
})

test('an incremental sync applies adds, changes and cancellations; a 410 clears the copy and reads it all again', opts, async () => {
  const p = await connected()
  calEvent({ id: 'a', summary: 'Standup', start: at(Date.now() + HOUR), end: at(Date.now() + 2 * HOUR) })
  calEvent({ id: 'b', summary: 'Lunch', start: at(Date.now() + DAY), end: at(Date.now() + DAY + HOUR) })
  assert.deepEqual(await syncCalendar(p.connector), { full: true, changed: 2 }, 'no token yet: a full read')
  calEvent({ id: 'c', summary: 'Flight to Lisbon', location: 'Terminal 2', start: at(Date.now() + 3 * DAY), end: at(Date.now() + 3 * DAY + 2 * HOUR) })
  calEvent({ id: 'b', summary: 'Lunch with Asha', start: at(Date.now() + DAY), end: at(Date.now() + DAY + HOUR) })
  calEvent({ id: 'a', status: 'cancelled' })
  calEvent({ id: 'allday', summary: 'Holiday', start: { date: new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10) }, end: { date: new Date(Date.now() + 6 * DAY).toISOString().slice(0, 10) } })
  assert.deepEqual(await syncCalendar(p.connector), { full: false, changed: 4 })
  const rows = async () => (await q<{ event_id: string; title: string; location: string | null; all_day: boolean }>(`SELECT event_id, title, location, all_day FROM google_events WHERE connector_id = $1 ORDER BY event_id`, [p.connector]))
  assert.deepEqual((await rows()).map((r) => [r.event_id, r.title]), [['allday', 'Holiday'], ['b', 'Lunch with Asha'], ['c', 'Flight to Lisbon']])
  assert.equal((await rows()).find((r) => r.event_id === 'allday')!.all_day, true)
  // Running it again changes nothing.
  await syncCalendar(p.connector)
  assert.equal((await rows()).length, 3)
  // The token is too old: the copy is cleared and read in full.
  await q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, title, status, updated) VALUES ($1, $2, 'me@gmail.com', 'stale', now(), now() + interval '1 hour', 'Stale', 'confirmed', now())`, [p.connector, p.userId])
  cal.gone = true
  assert.equal((await syncCalendar(p.connector))!.full, true)
  assert.deepEqual((await rows()).map((r) => r.event_id), ['allday', 'b', 'c'])
})

test('the readers use the copy only while the watch is live and fully synced within a day', opts, async () => {
  const p = await connected()
  calEvent({ id: 'e1', summary: 'Board meeting', location: 'Room 4', start: at(Date.now() + 2 * HOUR), end: at(Date.now() + 3 * HOUR) })
  calEvent({ id: 'w_20261208T090000Z', summary: 'Weekly review', start: at(Date.now() + 20 * HOUR), end: at(Date.now() + 21 * HOUR), recurringEventId: 'w' })
  const from = new Date()
  const to = new Date(Date.now() + 36 * HOUR)
  // No watch: Google is read, as before.
  let n = cal.reads.length
  assert.deepEqual((await upcomingEvents(p.userId, from, to, { max: 20 })).map((e) => e.title), ['Board meeting', 'Weekly review'])
  assert.equal(cal.reads.length, n + 1)
  await ensureWatches(p.userId)
  n = cal.reads.length
  const got = await upcomingEvents(p.userId, from, to, { max: 20, timeZone: 'Asia/Kolkata' })
  assert.equal(cal.reads.length, n, 'from the copy: no request')
  assert.deepEqual(got.map((e) => [e.title, e.location, e.repeats]), [['Board meeting', 'Room 4', undefined], ['Weekly review', undefined, true]])
  assert.match(got[0]!.start, /\+05:30$/, 'in the person\'s own zone')
  // A copy not fully synced for over a day is not trusted.
  await q(`UPDATE google_watches SET checked_at = now() - interval '27 hours' WHERE kind = 'calendar'`)
  await upcomingEvents(p.userId, from, to, { max: 20 })
  assert.equal(cal.reads.length, n + 1)
  // Nor is one whose watch has ended.
  await q(`UPDATE google_watches SET checked_at = now(), expires_at = now() - interval '1 minute' WHERE kind = 'calendar'`)
  await upcomingEvents(p.userId, from, to, { max: 20 })
  assert.equal(cal.reads.length, n + 2)

  // The three background readers read the copy while it is live.
  await q(`UPDATE google_watches SET expires_at = now() + interval '6 days' WHERE kind = 'calendar'`)
  n = cal.reads.length
  const m = new ScriptedModel([], [{ worth: false, kind: 'none', reason: 'nothing' }, { offers: [] }, DISTILLED]).install()
  await eveningCheck(p.userId, new Date())
  assert.match(JSON.stringify(m.decisions[0]), /Board meeting @ Room 4/)
  assert.match(JSON.stringify(m.decisions[0]), /Weekly review \(repeats\)/)
  await anticipate(p.userId)
  assert.match(JSON.stringify(m.decisions[1]), /Board meeting/)
  on(`${GMAIL}/messages?`, () => jsonResponse({ messages: [] }))
  await observe(p.userId, 'google')
  assert.match(JSON.stringify(m.decisions[2]), /Board meeting @ Room 4/)
  assert.equal(cal.reads.length, n, 'none of them asked Google for the calendar')
  m.done()
})

test('the watches pass renews before Google ends a watch, stops it for someone no longer really active, and resyncs daily', opts, async () => {
  const p = await connected()
  const q2 = await connected('quiet@gmail.com')
  await ensureWatches(p.userId)
  await ensureWatches(q2.userId)
  await q(`DELETE FROM jobs`)
  // Nothing due yet: nothing queued.
  assert.deepEqual(await queueWatchWork(new Date()), { renewals: 0, daily: 0 })
  // Within a day of their end, and a day since the last daily turn.
  await q(`UPDATE google_watches SET expires_at = now() + interval '12 hours', daily_at = now() - interval '25 hours'`)
  const r = await queueWatchWork(new Date())
  assert.equal(r.renewals, 4)
  assert.equal(r.daily, 4)
  assert.deepEqual(await queueWatchWork(new Date()), { renewals: 0, daily: 0 }, 'never queued twice')
  // The quiet person stopped writing a while ago.
  await q(`UPDATE users SET last_user_msg_at = now() - interval '10 days', last_used_at = now() - interval '10 days' WHERE id = $1`, [q2.userId])
  const before = cal.watches.length
  for (const j of await jobsOf(TEND_WATCH)) await handlerOf(TEND_WATCH)!({ id: j.id, kind: TEND_WATCH, userId: j.user_id, payload: j.payload, attempts: 1 } as never, async () => {})
  assert.equal((await q(`SELECT 1 FROM google_watches w JOIN connectors c ON c.id = w.connector_id WHERE c.user_id = $1`, [q2.userId])).length, 0, 'their watches are stopped and removed')
  assert.equal(cal.stopped.length, 2, 'their channel, and the active one\'s old channel once renewed')
  assert.equal(gm.stops, 1)
  assert.equal(cal.watches.length, before + 1, 'the active one renewed with a new channel')
  assert.equal(gm.watches.length, 4, 'its Gmail watch renewed, and again on its daily turn, as Google advises')
  const [w] = await q<{ expires_at: Date; checked_at: Date }>(`SELECT expires_at, checked_at FROM google_watches WHERE kind = 'calendar'`)
  assert.ok(w!.expires_at.getTime() > Date.now() + 6 * DAY && w!.checked_at.getTime() > Date.now() - 60_000, 'renewed, and fully read again')
  // A watch already past its end is marked dead, out of the pass's way.
  await q(`UPDATE google_watches SET expires_at = now() - interval '1 hour'`)
  await queueWatchWork(new Date())
  assert.equal((await q(`SELECT 1 FROM google_watches WHERE expires_at IS NOT NULL`)).length, 0)
})

test('a calendar copy whose daily full read keeps failing stops being trusted after 26 hours, and the readers go to Google', opts, async () => {
  const p = await connected()
  calEvent({ id: 'e1', summary: 'Dentist', start: at(Date.now() + 2 * HOUR), end: at(Date.now() + 3 * HOUR) })
  await ensureWatches(p.userId)
  await q(`DELETE FROM jobs`)
  // The last full read that worked was 25 hours ago, and the daily turn is due.
  await q(`UPDATE google_watches SET checked_at = now() - interval '25 hours', daily_at = now() - interval '25 hours' WHERE kind = 'calendar'`)
  // Every full read fails from now on.
  on(`${CAL}/calendars/primary/events?`, () => jsonResponse({ error: { message: 'Backend Error' } }, 500))
  const fail = async () => {
    for (const j of await jobsOf(TEND_WATCH)) await handlerOf(TEND_WATCH)!({ id: j.id, kind: TEND_WATCH, userId: j.user_id, payload: j.payload, attempts: 1 } as never, async () => {}).catch(() => {})
    await q(`DELETE FROM jobs`)
  }
  assert.ok((await queueWatchWork(new Date())).daily >= 1)
  await fail()
  // The pass marks what it took with its own marker, never with the time of a read that worked.
  const [w] = await q<{ checked_at: Date; daily_at: Date }>(`SELECT checked_at, daily_at FROM google_watches WHERE kind = 'calendar'`)
  assert.ok(w!.checked_at.getTime() < Date.now() - 24 * HOUR, 'checked_at is the last read that worked')
  assert.ok(w!.daily_at.getTime() > Date.now() - 24 * HOUR, 'daily_at says it was taken, and to try again in an hour')
  // An hour later it is taken again, and fails again.
  assert.ok((await queueWatchWork(new Date(Date.now() + HOUR + 60_000))).daily >= 1)
  await fail()
  // Over 26 hours since a read worked: the copy is not trusted, and the readers ask Google.
  await q(`UPDATE google_watches SET checked_at = now() - interval '27 hours' WHERE kind = 'calendar'`)
  let asked = 0
  on(`${CAL}/calendars/primary/events?`, () => (asked++, jsonResponse({ items: [] })))
  await upcomingEvents(p.userId, new Date(), new Date(Date.now() + DAY), { max: 10 })
  assert.equal(asked, 1)
  // A daily read that works marks both.
  await q(`UPDATE google_watches SET daily_at = now() - interval '25 hours' WHERE kind = 'calendar'`)
  on(`${CAL}/calendars/primary/events?`, () => jsonResponse({ items: [], nextSyncToken: 's2' }))
  await queueWatchWork(new Date())
  for (const j of await jobsOf(TEND_WATCH)) await handlerOf(TEND_WATCH)!({ id: j.id, kind: TEND_WATCH, userId: j.user_id, payload: j.payload, attempts: 1 } as never, async () => {})
  const [ok] = await q<{ checked_at: Date; daily_at: Date }>(`SELECT checked_at, daily_at FROM google_watches WHERE kind = 'calendar'`)
  assert.ok(ok!.checked_at.getTime() > Date.now() - 60_000 && ok!.daily_at.getTime() > Date.now() - 60_000)
})

test('the renewal pass moves on past what it took: the watches behind a failing batch are reached, and a failed one is tried an hour later', opts, async () => {
  const people = [await connected('a@gmail.com'), await connected('b@gmail.com'), await connected('c@gmail.com')]
  for (const [i, p] of people.entries()) await q(`INSERT INTO google_watches (connector_id, kind, channel_id, resource_id, token, cursor, expires_at, checked_at, daily_at) VALUES ($1, 'calendar', $2, 'r', 't', 's', now() + $3 * interval '1 hour', now(), now())`, [p.connector, `ch${i}`, 2 + i])
  const queued = async () => (await jobsOf(TEND_WATCH)).map((j) => String(j.payload.connectorId))
  const now = new Date()
  assert.equal((await queueWatchWork(now, 2)).renewals, 2, 'the two that end soonest')
  assert.deepEqual((await queued()).sort(), [people[0]!.connector, people[1]!.connector].sort())
  // Their jobs fail for good. The next pass, a minute on, takes the one behind them.
  await q(`UPDATE jobs SET done_at = now(), attempts = 5`)
  assert.equal((await queueWatchWork(new Date(now.getTime() + 60_000), 2)).renewals, 1)
  assert.deepEqual(await queued(), [people[2]!.connector])
  // An hour on, the two that failed are tried again, under new job ids.
  await q(`UPDATE jobs SET done_at = now()`)
  assert.equal((await queueWatchWork(new Date(now.getTime() + HOUR + 60_000), 2)).renewals, 2)
  assert.deepEqual((await queued()).sort(), [people[0]!.connector, people[1]!.connector].sort())
})

test("an all-day event from the copy is read by the person's own date, whatever their distance from UTC", opts, async () => {
  const p = await connected()
  await q(`INSERT INTO google_watches (connector_id, kind, channel_id, resource_id, token, cursor, expires_at, checked_at, daily_at) VALUES ($1, 'calendar', 'ch', 'r', 't', 's', now() + interval '6 days', now(), now())`, [p.connector])
  const allDay = (id: string, date: string, next: string, title: string) => q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, all_day, title, status, updated) VALUES ($1, $2, 'me@gmail.com', $3, $4, $5, true, $6, 'confirmed', now())`, [p.connector, p.userId, id, new Date(`${date}T00:00:00Z`), new Date(`${next}T00:00:00Z`), title])
  const titles = async (zone: string, from: string, hours: number) => {
    await q(`UPDATE users SET time_zone = $2 WHERE id = $1`, [p.userId, zone])
    const f = new Date(from)
    return (await upcomingEvents(p.userId, f, new Date(f.getTime() + hours * HOUR), { max: 20, timeZone: zone, now: f })).map((e) => e.title)
  }
  await allDay('d7', '2026-12-07', '2026-12-08', 'Holiday on the 7th')
  await allDay('d9', '2026-12-09', '2026-12-10', 'Conference on the 9th')
  await allDay('n1', '2026-11-01', '2026-11-02', 'Fair on 1 November')
  await allDay('n2', '2026-11-02', '2026-11-03', 'Trip on 2 November')
  // Los Angeles at 17:00 on the 7th (01:00 UTC on the 8th): the 7th is still today.
  assert.deepEqual(await titles('America/Los_Angeles', '2026-12-08T01:00:00Z', 2), ['Holiday on the 7th'])
  // Sydney at 20:00 on the 7th (09:00 UTC): the evening check's 36 hours reach 08:00 on the 9th, so the 9th is in.
  assert.ok((await titles('Australia/Sydney', '2026-12-07T09:00:00Z', 36)).includes('Conference on the 9th'))
  assert.ok(!(await titles('Australia/Sydney', '2026-12-07T09:00:00Z', 2)).includes('Conference on the 9th'), 'and not in a window that ends before it')
  // New York on 1 November 2026, the day the clocks go back (a 25-hour day): at 23:30 it is still the 1st.
  assert.deepEqual(await titles('America/New_York', '2026-11-02T04:30:00Z', 0.25), ['Fair on 1 November'])
  assert.deepEqual(await titles('America/New_York', '2026-11-02T05:00:00Z', 0.25), ['Trip on 2 November'], 'and at midnight the 2nd begins')
})

test('a Gmail watch is stopped at Google only when no other person with the same mailbox still has one', opts, async () => {
  const a = await connected('shared@example.com')
  const b = await connected('shared@example.com')
  await ensureWatches(a.userId)
  await ensureWatches(b.userId)
  await unwatchPerson(a.userId)
  assert.equal(gm.stops, 0, 'still wanted by the other person')
  await unwatchPerson(b.userId)
  assert.equal(gm.stops, 1)
})

test('disconnecting Google stops its watches', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  const r = await api('/api/connectors/google/disconnect', { cookie: `imp_s=tok-${p.userId}`, body: { account: 'me@gmail.com' }, headers: { origin: config.appUrl } })
  assert.equal(r.status, 200)
  assert.equal(cal.stopped.length, 1)
  assert.equal(gm.stops, 1)
})

test('deleting imported data or the account stops its watches at Google first, and a Google that hangs never holds it up', opts, async () => {
  const { deleteImportedData, eraseAccount } = await import('../src/web/account.ts')
  const a = await connected()
  await ensureWatches(a.userId)
  await deleteImportedData(a.userId)
  assert.deepEqual([cal.stopped.length, gm.stops], [1, 1])
  assert.equal((await q(`SELECT 1 FROM connectors WHERE user_id = $1`, [a.userId])).length, 0)
  const b = await connected('b@gmail.com')
  await ensureWatches(b.userId)
  await eraseAccount(b.userId)
  assert.deepEqual([cal.stopped.length, gm.stops], [2, 2])
  // Google not answering: the stop is given up on after its few seconds, and the erase goes on.
  const c = await connected('c@gmail.com')
  await ensureWatches(c.userId)
  const { stopWatchesFirst } = await import('../src/connect/push.ts')
  // Both stops answer late; the test waits for them so nothing runs on into the next test.
  let answered = 0
  let bothAnswered!: () => void
  const late = new Promise<void>((r) => (bothAnswered = r))
  const slow = () => new Promise<Response>((r) => setTimeout(() => {
    r(new Response(null, { status: 204 }))
    if (++answered === 2) bothAnswered()
  }, 300))
  on(`${CAL}/channels/stop`, slow)
  on(`${GMAIL}/stop`, slow)
  const t0 = Date.now()
  await stopWatchesFirst(c.userId, undefined, 50)
  assert.ok(Date.now() - t0 < 250, 'not held up by Google')
  await late
  // The row goes once the stop is done.
  for (let i = 0; i < 50 && (await q(`SELECT 1 FROM google_watches`)).length; i++) await new Promise((r) => setTimeout(r, 20))
  assert.equal((await q(`SELECT 1 FROM google_watches`)).length, 0)
})

test('nothing is watched while push is off, and an account without a watch is read the old way', opts, async () => {
  Object.assign(config.google.push, { calendar: false, topic: undefined, audience: undefined, serviceAccount: undefined })
  const p = await connected()
  assert.deepEqual(await ensureWatches(p.userId), [])
  assert.equal(cal.watches.length + gm.watches.length, 0)
  assert.equal(await tendWatch(p.connector, 'calendar'), 'stopped')
})

// ---- Gmail -------------------------------------------------------------------------------------------------------

test('the Gmail webhook refuses a token that is missing, forged, for another audience or sender, or expired', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  const hook = (auth?: string) => api('/api/webhooks/google/gmail', { body: pushBody('me@gmail.com', 200), headers: auth ? { authorization: auth } : {} })
  const { privateKey: other } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  assert.equal((await hook()).status, 401)
  assert.equal((await hook(token({}, { key: other }))).status, 401, 'signed by someone else')
  assert.equal((await hook(token({ aud: 'https://elsewhere.example' }))).status, 401)
  assert.equal((await hook(token({ email: 'someone@evil.example' }))).status, 401)
  assert.equal((await hook(token({ email_verified: false }))).status, 401)
  assert.equal((await hook(token({ iss: 'https://evil.example' }))).status, 401)
  assert.equal((await hook(token({ exp: Math.floor(Date.now() / 1000) - 3600 }))).status, 401)
  assert.equal((await jobsOf(SYNC_MAIL)).length, 0)
  // Signed right: stored, then answered.
  assert.equal((await hook(token())).status, 200)
  assert.equal((await jobsOf(SYNC_MAIL)).length, 1)
  // A mailbox no longer watched is acknowledged and dropped.
  assert.equal((await api('/api/webhooks/google/gmail', { body: pushBody('nobody@example.com', 5), headers: { authorization: token() } })).status, 200)
  assert.equal((await jobsOf(SYNC_MAIL)).length, 1)
})

test("a push that cannot be checked because Google's keys cannot be read is answered 503, so Pub/Sub sends it again", opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  on(GOOGLE_CERTS, () => jsonResponse({ error: 'down' }, 500))
  const r = await api('/api/webhooks/google/gmail', { body: pushBody('me@gmail.com', 200), headers: { authorization: token() } })
  assert.equal(r.status, 503)
})

test('two pushes ten minutes apart are both synced by the half hour\'s one job, and only the new mail is read', opts, async () => {
  const p = await connected()
  mail('old', { subject: 'Read before the watch' })
  await ensureWatches(p.userId)
  // This account's half hours start at its own moment (bucketFor), so the start of one plus a minute.
  const t0 = bucketFor(p.connector, Date.now(), MAIL_BUCKET_MS).end.getTime() - MAIL_BUCKET_MS + 60_000
  const push = async (now: number) => {
    const res = fakeRes()
    await gmailHook(fakeReq({ authorization: token({ iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600 }) }), res, JSON.stringify(pushBody('me@gmail.com', gm.hid)), now)
    return res.status
  }
  mail('first', { subject: 'Your table for two is booked', at: t0 })
  assert.equal(await push(t0), 200)
  mail('second', { subject: 'Invoice 4411 is due Friday', at: t0 + 10 * 60_000 })
  assert.equal(await push(t0 + 10 * 60_000), 200)
  const queued = await jobsOf(SYNC_MAIL)
  assert.equal(queued.length, 1, 'one job for the half hour')
  assert.equal(queued[0]!.run_at.getTime(), t0 - 60_000 + MAIL_BUCKET_MS, 'run when the half hour ends, after every push in it')
  assert.equal(queued[0]!.priority, BULK, 'behind replies')
  const m = new ScriptedModel([], [{ observations: [{ text: 'Invoice 4411 due Friday' }], highlight: '', orders: [] }]).install()
  const out = await syncMail(p.connector)
  assert.deepEqual(out, { read: 2, stored: 2, distilled: true, fallback: false })
  const input = JSON.stringify(m.decisions[0])
  assert.match(input, /table for two/)
  assert.match(input, /Invoice 4411/)
  assert.doesNotMatch(input, /Read before the watch/, 'only the mail new since the cursor')
  assert.equal((await q<{ cursor: string }>(`SELECT cursor FROM google_watches WHERE kind = 'gmail'`))[0]!.cursor, String(gm.hid))
  m.done()
  // Nothing new: one history request, no model, no fetch.
  const fetched = gm.fetched.length
  assert.deepEqual(await syncMail(p.connector), { read: 0, stored: 0, distilled: false, fallback: false })
  assert.equal(gm.fetched.length, fetched)
})

test("pushed mailboxes come due spread over the half hour, each at its own steady moment, never all at once", opts, async () => {
  // Every account's half hour starts at a moment of its own, fixed by its id: the same account lands on the same
  // moment every time, and a thousand accounts do not all come due on the hour and the half hour together.
  const ids = Array.from({ length: 200 }, (_, i) => `connector-${i}`)
  const now = Date.parse('2026-12-07T10:00:05Z')
  const ends = ids.map((id) => bucketFor(id, now, MAIL_BUCKET_MS).end.getTime())
  assert.ok(new Set(ends).size > 190, 'spread, not one moment')
  assert.ok(ends.every((e) => e > now && e <= now + MAIL_BUCKET_MS), 'each within the next half hour')
  for (const id of ids.slice(0, 5)) {
    const a = bucketFor(id, now, MAIL_BUCKET_MS)
    const start = a.end.getTime() - MAIL_BUCKET_MS
    assert.deepEqual(bucketFor(id, start, MAIL_BUCKET_MS), a, 'from its start')
    assert.deepEqual(bucketFor(id, a.end.getTime() - 1, MAIL_BUCKET_MS), a, 'to its last moment: the same half hour, the same job')
    assert.equal(bucketFor(id, a.end.getTime(), MAIL_BUCKET_MS).n, a.n + 1, 'its end starts the next')
  }
  // A person waiting on mail is not put behind: the look at awaited mail keeps the priority of a reply.
  const p = await connected()
  await ensureWatches(p.userId)
  await openMailWait(p.userId, { about: 'a code', from: 'shop@example.com' })
  await gmailHook(fakeReq({ authorization: token() }), fakeRes(), JSON.stringify(pushBody('me@gmail.com', gm.hid)))
  assert.deepEqual((await jobsOf(MAIL_WAITS_NOW)).map((j) => j.priority), [0])
  assert.deepEqual((await jobsOf(SYNC_MAIL)).map((j) => j.priority), [BULK])
})

test('awaited mail is looked for at once, whenever its wait was last looked at', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  mail('m1', { from: 'Shop <help@shop.example>', subject: 'Re: refund' })
  const thread = gm.msgs.get('m1')!.threadId
  on(`${GMAIL}/threads/`, () => jsonResponse({ messages: [{ ...gm.msgs.get('m1')!, internalDate: String(Date.now() + 1000) }] }))
  const id = await openMailWait(p.userId, { about: 'the refund', thread })
  const res = fakeRes()
  await gmailHook(fakeReq({ authorization: token() }), res, JSON.stringify(pushBody('me@gmail.com', gm.hid)))
  const looks = await jobsOf(MAIL_WAITS_NOW)
  assert.equal(looks.length, 1)
  assert.ok(looks[0]!.run_at.getTime() <= Date.now() + 10_000, 'within seconds, not the half hour')
  // The wait was opened a moment ago, so the hourly look would skip it; a push does not.
  await handlerOf(MAIL_WAITS_NOW)!({ id: looks[0]!.id, kind: MAIL_WAITS_NOW, userId: p.userId, payload: looks[0]!.payload, attempts: 1 } as never, async () => {})
  const ev = (await events.pending(p.userId)).find((e) => e.kind === 'mail_reply')
  assert.ok(ev, 'the agent is told')
  assert.equal((ev!.payload as { scheduleId: string }).scheduleId, id)
  // A person with no wait gets only the sync.
  await q(`UPDATE schedules SET active = false`)
  await q(`DELETE FROM jobs`)
  await gmailHook(fakeReq({ authorization: token() }), fakeRes(), JSON.stringify(pushBody('me@gmail.com', gm.hid)))
  assert.equal((await jobsOf(MAIL_WAITS_NOW)).length, 0)
  assert.equal((await jobsOf(SYNC_MAIL)).length, 1)
})

test('Promotions and Social never reach the model, nor are they fetched', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  mail('promo', { subject: '50% off everything', labels: ['INBOX', 'CATEGORY_PROMOTIONS'] })
  mail('social', { subject: 'Someone liked your photo', labels: ['INBOX', 'CATEGORY_SOCIAL'] })
  mail('real', { subject: 'Your passport appointment' })
  const m = new ScriptedModel([], [DISTILLED]).install()
  await syncMail(p.connector)
  assert.deepEqual(gm.fetched, ['real'])
  assert.doesNotMatch(JSON.stringify(m.decisions[0]), /50% off|liked your photo/)
  assert.deepEqual((await q<{ message_id: string }>(`SELECT message_id FROM google_mail`)).map((r) => r.message_id), ['real'])
  m.done()
})

test('a bank code never reaches a stored copy, and no copy keeps a snippet; only the model reads it, codes hidden', opts, async () => {
  const c = copyOf({ id: 'x', threadId: 't', labelIds: ['INBOX'], snippet: '482911 is your OTP for a payment of USD 40 at Store', internalDate: String(Date.now()), payload: { headers: [{ name: 'Subject', value: 'OTP 482911 for your card ending 1234' }, { name: 'From', value: 'Bank <alerts@bank.example>' }] } })!
  assert.doesNotMatch(c.subject, /482911/)
  assert.equal(c.snippet, null)
  const signin = copyOf({ id: 'y', threadId: 't', labelIds: ['INBOX'], snippet: 'Your sign-in code is 1234', payload: { headers: [{ name: 'Subject', value: 'Sign in' }] } })!
  assert.equal(signin.snippet, 'Your sign-in code is 1234', 'a sign-in code is not a bank code')
  const p = await connected()
  await ensureWatches(p.userId)
  mail('otp', { subject: 'Your OTP for a payment', snippet: '482911 is your one-time password for a payment of USD 40 at Store' })
  mail('plain', { subject: 'Lunch on Friday?', snippet: 'Are you free for lunch on Friday at Rossi?' })
  const m = new ScriptedModel([], [DISTILLED]).install()
  await syncMail(p.connector)
  const rows = await q<{ message_id: string; snippet: string | null }>(`SELECT message_id, snippet FROM google_mail ORDER BY message_id`)
  assert.deepEqual(rows.map((r) => [r.message_id, r.snippet]), [['otp', null], ['plain', null]], 'never a snippet, payment code or not')
  assert.doesNotMatch(JSON.stringify(m.decisions[0]), /482911/)
  assert.match(JSON.stringify(m.decisions[0]), /free for lunch on Friday/, 'the model still reads the snippet, in this sync only')
  m.done()
})

test('a cursor Gmail no longer knows falls back to a read of the last week and starts again from a fresh one', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  mail('a', { subject: 'Flight confirmed' })
  gm.expired = true
  const m = new ScriptedModel([], [DISTILLED]).install()
  const out = await syncMail(p.connector)
  assert.equal(out!.fallback, true)
  assert.match(JSON.stringify(m.decisions[0]), /Flight confirmed/)
  assert.equal((await q<{ cursor: string }>(`SELECT cursor FROM google_watches WHERE kind = 'gmail'`))[0]!.cursor, String(gm.hid))
  // From the fresh cursor, the next sync reads normally again.
  gm.expired = false
  mail('b', { subject: 'Seat 12A' })
  new ScriptedModel([], [DISTILLED]).install()
  assert.equal((await syncMail(p.connector))!.fallback, false)
  m.done()
})

test('the cursor does not move when the sync fails midway, and the retry reads the same mail once', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  const cursor = (await q<{ cursor: string }>(`SELECT cursor FROM google_watches WHERE kind = 'gmail'`))[0]!.cursor
  mail('a', { subject: 'Parcel arriving today' })
  mail('b', { subject: 'Parcel delivered' })
  gm.failOn = 'b'
  new ScriptedModel([], []).install()
  await assert.rejects(syncMail(p.connector), /Google 500/)
  assert.equal((await q<{ cursor: string }>(`SELECT cursor FROM google_watches WHERE kind = 'gmail'`))[0]!.cursor, cursor, 'not moved')
  // The model fails after the copies are kept: still not moved.
  gm.failOn = ''
  const { REFUSE } = await import('./helpers/model.ts')
  new ScriptedModel([], [REFUSE]).install()
  await assert.rejects(syncMail(p.connector))
  assert.equal((await q<{ cursor: string }>(`SELECT cursor FROM google_watches WHERE kind = 'gmail'`))[0]!.cursor, cursor)
  const fetched = gm.fetched.length
  const m = new ScriptedModel([], [DISTILLED]).install()
  assert.deepEqual(await syncMail(p.connector), { read: 2, stored: 0, distilled: true, fallback: false })
  assert.equal(gm.fetched.length, fetched, 'what was kept is not fetched again')
  assert.match(JSON.stringify(m.decisions[0]), /Parcel arriving today[\s\S]*|Parcel delivered/)
  assert.equal((await q(`SELECT 1 FROM google_mail`)).length, 2)
  m.done()
})

test('more new mail than one sync reads is never skipped: the cursor stops after the last read, and the rest follow at once', opts, async () => {
  const { MOST } = await import('../src/connect/mailsync.ts')
  const p = await connected()
  await ensureWatches(p.userId)
  const start = gm.hid
  for (let i = 0; i < MOST + 5; i++) mail(`m${i}`, { subject: `Order ${i} shipped` })
  const m = new ScriptedModel([], [DISTILLED, DISTILLED]).install()
  const first = await syncMail(p.connector)
  assert.deepEqual([first!.read, first!.more], [MOST, true])
  assert.equal((await q<{ cursor: string }>(`SELECT cursor FROM google_watches WHERE kind = 'gmail'`))[0]!.cursor, String(start + MOST), 'stopped after the last one read')
  const next = await jobsOf(SYNC_MAIL)
  assert.equal(next.length, 1, 'the rest queued at once')
  assert.equal(next[0]!.priority, BULK)
  assert.ok(next[0]!.run_at.getTime() <= Date.now())
  const second = await syncMail(p.connector)
  assert.deepEqual([second!.read, second!.more], [5, undefined])
  assert.equal((await q(`SELECT 1 FROM google_mail`)).length, MOST + 5, 'every one kept')
  m.done()
})

test('the read without push keeps the same copies as the push sync, once each', opts, async () => {
  const p = await connected()
  mail('real', { subject: 'Your passport appointment' })
  mail('promo', { subject: '50% off everything', labels: ['INBOX', 'CATEGORY_PROMOTIONS'] })
  mail('otp', { subject: 'Your OTP for a payment', snippet: '482911 is your one-time password for a payment of USD 40 at Store' })
  // The six-hourly read asks Gmail for a week of mail (not only the inbox): Gmail lists the promotion too.
  on(`${GMAIL}/messages?`, () => jsonResponse({ messages: [...gm.msgs.values()].map((m) => ({ id: m.id, threadId: m.threadId })) }))
  const m = new ScriptedModel([], [DISTILLED, DISTILLED]).install()
  await observe(p.userId, 'google')
  const rows = async () => q<{ message_id: string; subject: string; snippet: string | null }>(`SELECT message_id, subject, snippet FROM google_mail WHERE connector_id = $1 ORDER BY message_id`, [p.connector])
  assert.deepEqual((await rows()).map((r) => r.message_id), ['otp', 'real'], 'Promotions never kept')
  assert.ok((await rows()).every((r) => r.snippet === null), 'never a snippet')
  await observe(p.userId, 'google')
  assert.equal((await rows()).length, 2, 'read again, kept once')
  m.done()
})

test('syncMailNow on an account with no watch fills its copies from the last week, with no model', opts, async () => {
  const p = await connected()
  mail('a', { subject: 'Flight confirmed' })
  mail('b', { subject: 'Weekly deals', labels: ['INBOX', 'CATEGORY_PROMOTIONS'] })
  mail('c', { subject: 'Rent receipt' })
  new ScriptedModel([], []).install()
  const { syncMailNow } = await import('../src/connect/mailsync.ts')
  assert.deepEqual(await syncMailNow(p.connector), { read: 2, stored: 2, distilled: false, fallback: true })
  assert.deepEqual((await q<{ message_id: string; snippet: string | null }>(`SELECT message_id, snippet FROM google_mail ORDER BY message_id`)).map((r) => [r.message_id, r.snippet]), [['a', null], ['c', null]])
  assert.equal((await q(`SELECT 1 FROM google_watches`)).length, 0, 'no watch, and no cursor, is made by it')
  assert.deepEqual(await syncMailNow(p.connector), { read: 2, stored: 0, distilled: false, fallback: true }, 'again: nothing new kept')
})

test('something worth raising in new mail brings the check-in forward, under its own rules', opts, async () => {
  const p = await connected()
  await ensureWatches(p.userId)
  await q(`UPDATE users SET next_initiative_at = now() + interval '3 hours' WHERE id = $1`, [p.userId])
  mail('a', { from: 'Priya <priya@client.example>', subject: 'Need your sign-off by 5pm today' })
  new ScriptedModel([], [{ observations: [{ text: 'Priya needs sign-off by 17:00 today' }], highlight: 'Reply to Priya before 17:00', orders: [] }]).install()
  await syncMail(p.connector)
  const [u] = await q<{ at: Date }>(`SELECT next_initiative_at AS at FROM users WHERE id = $1`, [p.userId])
  assert.ok(u!.at.getTime() <= Date.now())
})

// ---- The awaited-mail fix ----------------------------------------------------------------------------------------

test("a bank code in awaited mail never reaches the agent", opts, async () => {
  const p = await connected()
  const otp = { ...gmMessage('m9', '829104 is your OTP for a payment of USD 60 at Store. Do not share it.', 'OTP 829104 for your payment'), internalDate: String(Date.now() + 1000) }
  on(`${GMAIL}/threads/`, () => jsonResponse({ messages: [otp] }))
  await openMailWait(p.userId, { about: 'the payment', thread: 't9' }, new Date(Date.now() - 2 * HOUR))
  await checkMailWaits(p.userId)
  const ev = (await events.pending(p.userId)).find((e) => e.kind === 'mail_reply')!
  const sent = JSON.stringify(ev.payload)
  assert.doesNotMatch(sent, /829104/)
  assert.match(sent, /a bank code, which only the person gives/)
})
function gmMessage(id: string, snippet: string, subject: string) {
  return { id, threadId: 't9', labelIds: ['INBOX'], snippet, payload: { headers: [{ name: 'From', value: 'Bank <alerts@bank.example>' }, { name: 'Subject', value: subject }] } }
}

test('connecting Google reads nothing up front, tells the agent what the 7-day look found, and starts watches for someone really active', opts, async () => {
  const { observeJob } = await import('../src/connect/observe.ts')
  const p = await connected()
  mail('m1', { subject: 'Your flight to Lisbon on Friday' })
  calEvent({ id: 'e1', summary: 'Dentist', start: at(Date.now() + DAY), end: at(Date.now() + DAY + HOUR) })
  const m = new ScriptedModel([], [{ observations: [{ text: 'Flight to Lisbon on Friday', about_them: true }], highlight: '', orders: [] }]).install()
  await observeJob({ id: 'j', kind: 'observe', userId: p.userId, payload: { provider: 'google', announce: true, account: 'me@gmail.com' }, attempts: 1 } as never)
  m.done()
  assert.deepEqual(await q(`SELECT kind FROM jobs WHERE kind IN ('google_read', 'google_read_step', 'observe_backfill')`), [], 'no read queued')
  assert.deepEqual(await q(`SELECT 1 FROM google_reads`), [], 'no step ran')
  const told = (await events.pending(p.userId)).find((e) => e.kind === 'connection')
  assert.match(String((told!.payload as { summary: string }).summary), /Flight to Lisbon on Friday/)
  assert.deepEqual((await q<{ kind: string }>(`SELECT kind FROM google_watches ORDER BY kind`)).map((r) => r.kind), ['calendar', 'gmail'])
})

test('jobs of the retired read left in the queue finish quietly and write nothing', opts, async () => {
  const p = await connected()
  const count = async () => (await q<{ n: number }>(`SELECT (SELECT count(*) FROM memory_notes) + (SELECT count(*) FROM jobs) + (SELECT count(*) FROM google_reads) + (SELECT count(*) FROM schedules) AS n`))[0]!.n
  const before = await count()
  for (const kind of ['google_read', 'google_read_step', 'observe_backfill']) {
    const h = handlerOf(kind)
    assert.ok(h, `${kind} still has a handler, so a leftover job never fails with "no handler"`)
    await h!({ id: `left-${kind}`, kind, userId: p.userId, payload: { account: 'me@gmail.com', ran: true, step: 'mail' }, attempts: 1 } as never, async () => {})
  }
  assert.equal(await count(), before)
  assert.deepEqual(stray, [], 'and asks no one')
})

test('the job kinds push adds each have a handler', opts, () => {
  for (const k of [SYNC_CALENDAR, SYNC_MAIL, MAIL_WAITS_NOW, TEND_WATCH]) assert.ok(handlerOf(k), k)
})


test('an event a doc was made for that moves or is cancelled wakes Impulse once, to bring the doc up to date (R9.24)', opts, async () => {
  const { pages } = await import('../src/pages/pages.ts')
  const p = await connected()
  calEvent({ id: 'chat', summary: 'Mentor chat with Prateek', start: at(Date.now() + 6 * HOUR), end: at(Date.now() + 7 * HOUR) })
  calEvent({ id: 'pitch', summary: 'Pitch to Nexus', start: at(Date.now() + 2 * DAY), end: at(Date.now() + 2 * DAY + HOUR) })
  calEvent({ id: 'lunch', summary: 'Lunch', start: at(Date.now() + DAY), end: at(Date.now() + DAY + HOUR) })
  await syncCalendar(p.connector)
  const doc = { lede: 'Notes.', sections: [{ heading: 'H', items: [{ text: 't' }] }] }
  const chatDoc = await pages.saveDoc(p.userId, { title: 'Notes for your mentor chat', doc, unasked: true, sourceRef: 'chat' }) as { id: string }
  const pitchDoc = await pages.saveDoc(p.userId, { title: 'Notes for the pitch', doc, unasked: true, sourceRef: 'pitch' }) as { id: string }
  // A doc they never opened is not worth a message about: lunch has one, unread.
  await pages.saveDoc(p.userId, { title: 'Notes for lunch', doc, unasked: true, sourceRef: 'lunch' })
  await pages.opened(chatDoc.id)
  await pages.opened(pitchDoc.id)
  const raised = async () => (await q<{ payload: Record<string, unknown> }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'initiative' ORDER BY payload->>'eventId'`, [p.userId])).map((r) => r.payload)
  // The chat moves to tomorrow, the pitch is cancelled, lunch (its doc unread) moves, and nothing else changes.
  const moved = Date.now() + DAY + 4 * HOUR
  calEvent({ id: 'chat', summary: 'Mentor chat with Prateek', start: at(moved), end: at(moved + HOUR) })
  calEvent({ id: 'pitch', status: 'cancelled' })
  calEvent({ id: 'lunch', summary: 'Lunch', start: at(Date.now() + DAY + HOUR), end: at(Date.now() + DAY + 2 * HOUR) })
  await syncCalendar(p.connector)
  const got = await raised()
  assert.deepEqual(got.map((x) => [x.kind, x.eventId, x.cancelled ?? false]), [['changed', 'chat', false], ['changed', 'pitch', true]])
  assert.equal(got[0]!.docId, chatDoc.id)
  assert.equal(new Date(String(got[0]!.now)).getTime(), new Date(at(moved).dateTime).getTime())
  // Read again with nothing new: nothing more.
  await syncCalendar(p.connector)
  assert.equal((await raised()).length, 2)
  // Someone who turned prep docs off hears nothing of it.
  await q(`UPDATE users SET proactive = '{"off":["prep_docs"]}' WHERE id = $1`, [p.userId])
  calEvent({ id: 'chat', summary: 'Mentor chat with Prateek', start: at(moved + HOUR), end: at(moved + 2 * HOUR) })
  await syncCalendar(p.connector)
  assert.equal((await raised()).length, 2)
})
