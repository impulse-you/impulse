// Google's quotas, guarded (#304, 2C item 5): calls counted per API and written once a minute, bulk work waiting for
// a shared per-minute budget and pausing for 15 minutes after any slow-down, while live work goes on, and gauges
// that warn at 60%. Google is a stand-in.
import { hasDb, jsonResponse, on, opts, person, reset, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import type { Job } from '../src/db/repo.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { gapi, GoogleError, pacing, patiently, pauseAfterSlowDown } from '../src/connect/google.ts'
import { BulkWait, bulkTurn, personsOwnLimit, callsIn, flushCalls, gmailUnits, openPause, PAUSE_KEY, pausedUntil } from '../src/connect/quota.ts'
import { observeJob } from '../src/connect/observe.ts'
import { busyFor } from '../src/worker.ts'
import { gauges, levelOf } from '../src/capacity.ts'

const HOUR = 3600_000
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
const CAL = 'https://www.googleapis.com/calendar/v3'
const realWait = pacing.wait

beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '1'
  pacing.wait = async () => {}
  if (hasDb) await wipe()
  await flushCalls().catch(() => {})
  await q(`DELETE FROM limits`).catch(() => {})
})
afterEach(() => {
  pacing.wait = realWait
  delete process.env.IMPULSE_GOOGLE_GMAIL_UNITS_PER_MINUTE
  delete process.env.IMPULSE_GOOGLE_CALENDAR_PER_MINUTE
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await closeDb()
})

async function connected() {
  const a = await person()
  await saveTokens(a.u.id, 'google', { access_token: 'tok', expires_at: Date.now() + HOUR }, 'me@gmail.com')
  return a.u.id
}

test('each call is counted in its own unit: Gmail in quota units, Calendar in requests', () => {
  const s = (q = '') => new URLSearchParams(q)
  assert.equal(gmailUnits('GET', '/gmail/v1/users/me/messages/abc', s('format=metadata')), 20)
  assert.equal(gmailUnits('GET', '/gmail/v1/users/me/messages/abc', s()), 60, 'a full message costs more')
  assert.equal(gmailUnits('GET', '/gmail/v1/users/me/messages', s('q=x')), 5)
  assert.equal(gmailUnits('GET', '/gmail/v1/users/me/history', s('startHistoryId=1')), 2)
  assert.equal(gmailUnits('POST', '/gmail/v1/users/me/watch', s()), 100)
  assert.equal(gmailUnits('POST', '/gmail/v1/users/me/stop', s()), 50)
  assert.equal(gmailUnits('GET', '/gmail/v1/users/me/threads/t1', s('format=metadata')), 40)
  assert.equal(gmailUnits('POST', '/gmail/v1/users/me/messages/send', s()), 100)
})

test('calls are counted in memory and written once a minute, never one write per call', opts, async () => {
  const id = await connected()
  on(`${GMAIL}/messages/`, () => jsonResponse({ id: 'm1', payload: { headers: [] } }))
  on(`${GMAIL}/history`, () => jsonResponse({ historyId: '9' }))
  on(`${CAL}/`, () => jsonResponse({ items: [] }))
  await gapi(id, `${GMAIL}/messages/m1?format=metadata`)
  await gapi(id, `${GMAIL}/history?startHistoryId=1`)
  await gapi(id, `${CAL}/calendars/primary/events`)
  await gapi(id, `${CAL}/calendars/primary/events`)
  assert.equal((await q(`SELECT 1 FROM limits WHERE key LIKE 'google:calls:%'`)).length, 0, 'nothing written per call')
  const now = Date.now()
  await flushCalls(now)
  assert.equal(await callsIn('gmail', now + 60_000), 22)
  assert.equal(await callsIn('calendar', now + 60_000), 2)
  // The gauges read the last whole minute against the project's limits, and warn at 60%.
  process.env.IMPULSE_GOOGLE_CALENDAR_PER_MINUTE = '3'
  const g = gauges.find((x) => x.name === 'Google Calendar requests per minute')!
  const r = (await g.read())!
  assert.equal(r.limit, 3)
  assert.equal(levelOf(g, { ...r, used: 2 }), 'warn', '67% warns, where another ceiling would wait for 70%')
  assert.equal(levelOf(g, { ...r, used: 1.7 }), 'ok')
  assert.equal((await gauges.find((x) => x.name === 'Google Gmail quota units per minute')!.read())!.limit, 1_200_000)
  // Calendar has no daily limit, so nothing counts or watches one.
  assert.equal(gauges.find((x) => /per day/.test(x.name)), undefined)
  assert.deepEqual(await q(`SELECT key FROM limits WHERE key LIKE 'google:calls:%:d%'`), [])
})

test('the watches gauge counts watches the renewal pass missed', opts, async () => {
  const id = await connected()
  const [c] = await q<{ id: string }>(`SELECT id FROM connectors WHERE user_id = $1`, [id])
  await q(`INSERT INTO google_watches (connector_id, kind, channel_id, token, cursor, expires_at) VALUES ($1, 'calendar', 'ch', 'tk', 's', now() + interval '2 hours'), ($1, 'gmail', NULL, NULL, '1', now() + interval '5 days')`, [c!.id])
  const g = gauges.find((x) => x.name === 'Google push watches overdue for renewal')!
  assert.equal((await g.read())!.used, 1)
})

test('bulk work takes from a shared per-minute budget and waits when it is spent', opts, async () => {
  process.env.IMPULSE_GOOGLE_GMAIL_UNITS_PER_MINUTE = '10000'
  // 30% of 10,000 units: 3,000 a minute for bulk work.
  await bulkTurn('gmail', 2_000)
  await assert.rejects(bulkTurn('gmail', 2_000), (e: unknown) => e instanceof BulkWait && e.waitMs >= 5_000 && e.waitMs <= 95_000)
  // The worker puts such a job back for that long, without counting a try.
  const e = await bulkTurn('gmail', 1).catch((x: unknown) => x)
  assert.equal(busyFor(e), (e as BulkWait).waitMs)
  await bulkTurn('calendar', 5)
})

test("a slow-down from Google for the project pauses bulk work for 15 minutes on every copy, and live work goes on", opts, async () => {
  const id = await connected()
  let n = 0
  on(`${GMAIL}/messages/`, () => (++n === 1 ? jsonResponse({ error: { code: 403, message: 'Rate Limit Exceeded', errors: [{ domain: 'usageLimits', reason: 'rateLimitExceeded', message: 'Rate Limit Exceeded' }] } }, 403) : jsonResponse({ id: 'm1', payload: { headers: [] } })))
  await gapi(id, `${GMAIL}/messages/m1?format=metadata`)
  const until = await pausedUntil()
  assert.ok(until && until.getTime() > Date.now() + 14 * 60_000, 'paused for about 15 minutes')
  assert.ok((await q(`SELECT 1 FROM limits WHERE key = $1`, [PAUSE_KEY])).length, 'held in Postgres, so every copy sees it')
  await assert.rejects(bulkTurn('gmail', 1), BulkWait)
  await assert.rejects(bulkTurn(null), BulkWait, 'work on other APIs respects the pause too')
  // A person's own request is never held.
  assert.equal((await gapi(id, `${GMAIL}/messages/m1?format=metadata`)).id, 'm1')
  // A daily read waits meanwhile; one every six hours of someone really active does not ask.
  const daily = { id: 'o', kind: 'observe', userId: id, payload: { provider: 'google', bulk: true }, attempts: 1 } as Job
  await assert.rejects(observeJob(daily), BulkWait)
  // A second slow-down does not lengthen the pause: the stored end stays as it was. (pausedUntil reads time left
  // and adds it to this process's clock, so two readings a moment apart differ by the moment; the row does not.)
  const end = async () => (await q<{ at: Date }>(`SELECT reset_at AS at FROM limits WHERE key = $1`, [PAUSE_KEY]))[0]!.at.getTime()
  const was = await end()
  await openPause(Date.now() + 120_000)
  assert.equal(await end(), was)
  // Once it ends, bulk work goes on.
  await q(`UPDATE limits SET reset_at = now() - interval '1 second' WHERE key = $1`, [PAUSE_KEY])
  await bulkTurn('gmail', 1)
})

test("Google's answer says whose limit it is: a person's own, or the project's (and when it cannot tell, the project's)", () => {
  const body = (code: number, message: string, reason?: string, extra: Record<string, unknown> = {}) => ({ error: { code, message, ...(reason ? { errors: [{ domain: 'usageLimits', reason, message }] } : {}), ...extra } })
  // A person's own limits (Gmail's and Calendar's error pages): their per-minute rate, their concurrent requests,
  // their sending.
  assert.equal(personsOwnLimit(body(403, 'User Rate Limit Exceeded', 'userRateLimitExceeded')), true)
  assert.equal(personsOwnLimit(body(429, 'Too many concurrent requests for user.')), true)
  assert.equal(personsOwnLimit(body(429, 'User-rate limit exceeded (Mail sending)')), true)
  assert.equal(personsOwnLimit(body(429, 'Quota exceeded', undefined, { details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'RATE_LIMIT_EXCEEDED', metadata: { quota_limit: 'QueriesPerMinutePerUser' } }] })), true)
  // Gmail's per-user 429s carry reason rateLimitExceeded too: the per-user signal decides, whatever the reason.
  assert.equal(personsOwnLimit(body(429, 'Too many concurrent requests for user.', 'rateLimitExceeded')), true)
  assert.equal(personsOwnLimit(body(429, 'User-rate limit exceeded.  Retry after 2026-12-07T10:00:00.000Z', 'rateLimitExceeded')), true)
  assert.equal(personsOwnLimit(body(429, "Quota exceeded for quota metric 'Queries' and limit 'Queries per minute per user' of service 'gmail.googleapis.com'", 'rateLimitExceeded')), true)
  assert.equal(personsOwnLimit(body(429, 'Quota exceeded', 'rateLimitExceeded', { details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'RATE_LIMIT_EXCEEDED', metadata: { quota_limit: 'QueriesPerMinutePerUser', quota_metric: 'gmail.googleapis.com/default' } }] })), true)
  // Calendar's usage limits are the person's own (they guard against one user's abuse, its error page says).
  assert.equal(personsOwnLimit(body(403, 'Calendar usage limits exceeded.', 'quotaExceeded')), true)
  // The project's, or not said: treated as the project's, the cautious reading.
  assert.equal(personsOwnLimit(body(403, 'Rate Limit Exceeded', 'rateLimitExceeded')), false)
  assert.equal(personsOwnLimit(body(403, 'Quota exceeded for quota metric \'Queries\' and limit \'Queries per minute\' of service \'gmail.googleapis.com\'', 'quotaExceeded')), false)
  assert.equal(personsOwnLimit(body(403, 'Daily Limit Exceeded', 'dailyLimitExceeded')), false)
  assert.equal(personsOwnLimit(body(429, 'Too many requests')), false)
  assert.equal(personsOwnLimit({}), false)
})

test("one person's own limit pauses bulk work for that account only; everyone else's goes on", opts, async () => {
  const id = await connected()
  const other = await person()
  await saveTokens(other.u.id, 'google', { access_token: 'tok2', expires_at: Date.now() + HOUR }, 'friend@gmail.com')
  let n = 0
  on(`${GMAIL}/messages/`, () => (++n === 1 ? jsonResponse({ error: { code: 403, message: 'User Rate Limit Exceeded', errors: [{ domain: 'usageLimits', reason: 'userRateLimitExceeded', message: 'User Rate Limit Exceeded' }] } }, 403) : jsonResponse({ id: 'm1', payload: { headers: [] } })))
  await gapi(id, `${GMAIL}/messages/m1?format=metadata`)
  assert.equal(await pausedUntil(), undefined, 'no pause for everyone')
  const until = await pausedUntil({ userId: id, account: 'me@gmail.com' })
  assert.ok(until && until.getTime() > Date.now() + 14 * 60_000, 'that account paused for about 15 minutes')
  await assert.rejects(bulkTurn('gmail', 1, [{ userId: id, account: 'me@gmail.com' }]), BulkWait)
  await bulkTurn('gmail', 1, [{ userId: other.u.id, account: 'friend@gmail.com' }])
  await bulkTurn('gmail', 1)
  // What the person asks for is never held.
  assert.equal((await gapi(id, `${GMAIL}/messages/m1?format=metadata`)).id, 'm1')
  // A daily read of that person waits; one of someone else does not ask about them.
  await assert.rejects(observeJob({ id: 'o', kind: 'observe', userId: id, payload: { provider: 'google', bulk: true }, attempts: 1 } as Job), BulkWait)
})

test("the bookkeeping of a pause never fails the person's own request", opts, async () => {
  // The account a pause is for is looked up in the database; that failing (a pool timeout) is logged, never thrown.
  const failing = async (): Promise<string> => { throw new Error('timeout exceeded when trying to connect') }
  const own = { error: { message: 'User Rate Limit Exceeded', errors: [{ reason: 'userRateLimitExceeded' }] } }
  await pauseAfterSlowDown('someone', own, failing)
  await pauseAfterSlowDown('someone', { error: { message: 'Rate Limit Exceeded' } }, failing)
})

test('only an answer from Google opens the pause: patiently itself never touches the database', opts, async () => {
  // patiently is used by code with no database at all (tests/inflight.test.ts); a pause written from it once kept
  // such a process waiting on a database connection for minutes.
  let n = 0
  await patiently(async () => {
    if (++n === 1) throw new GoogleError(429, 'Too many requests')
    return 'ok'
  })
  assert.equal(await pausedUntil(), undefined)
})

test("busyFor treats Google's quota 403 as busy, and any other 403 as a failure", () => {
  assert.ok(busyFor(new GoogleError(403, 'Quota exceeded for quota metric \'Queries\' and limit \'Queries per minute per user\'')))
  assert.ok(busyFor(new GoogleError(403, 'User Rate Limit Exceeded')))
  assert.equal(busyFor(new GoogleError(403, 'Request had insufficient authentication scopes.')), undefined, 'a missing permission never loops')
  assert.equal(busyFor(new GoogleError(404, 'Requested entity was not found. quota')), undefined)
})
