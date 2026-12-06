// Google's quotas, guarded (#304, 2C item 5): calls counted per API and written once a minute, bulk work waiting for
// a shared per-minute budget and pausing for 15 minutes after any slow-down, while live work goes on, and gauges
// that warn at 60%. Google is a stand-in.
import { hasDb, jsonResponse, on, opts, person, reset, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { jobs, users, type Job } from '../src/db/repo.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { gapi, GoogleError, pacing, patiently } from '../src/connect/google.ts'
import { BulkWait, bulkTurn, callsIn, flushCalls, gmailUnits, openPause, PAUSE_KEY, pausedUntil } from '../src/connect/quota.ts'
import { queueReads, readJob, READ_JOB } from '../src/connect/read.ts'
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
  delete process.env.IMPULSE_GOOGLE_CALENDAR_PER_DAY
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
  assert.equal(await callsIn('gmail', 'minute', now + 60_000), 22)
  assert.equal(await callsIn('calendar', 'minute', now + 60_000), 2)
  assert.equal(await callsIn('calendar', 'day', now), 2)
  // The gauges read them, and warn at 60% of a limit set from the console.
  process.env.IMPULSE_GOOGLE_CALENDAR_PER_DAY = '3'
  const g = gauges.find((x) => x.name === 'Google Calendar requests per day')!
  const r = (await g.read())!
  assert.deepEqual([r.used, r.limit], [2, 3])
  assert.equal(levelOf(g, r), 'warn', '67% warns, where another ceiling would wait for 70%')
  assert.equal(levelOf(g, { ...r, used: 1.7 }), 'ok')
  assert.ok(gauges.find((x) => x.name === 'Google Gmail quota units per minute'))
  assert.ok(gauges.find((x) => x.name === 'Google Calendar requests per minute'))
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

test('a slow-down from Google pauses bulk work for 15 minutes on every copy, and live work goes on', opts, async () => {
  const id = await connected()
  let n = 0
  on(`${GMAIL}/messages/`, () => (++n === 1 ? jsonResponse({ error: { message: 'User-rate limit exceeded' } }, 429) : jsonResponse({ id: 'm1', payload: { headers: [] } })))
  await gapi(id, `${GMAIL}/messages/m1?format=metadata`)
  const until = await pausedUntil()
  assert.ok(until && until.getTime() > Date.now() + 14 * 60_000, 'paused for about 15 minutes')
  assert.ok((await q(`SELECT 1 FROM limits WHERE key = $1`, [PAUSE_KEY])).length, 'held in Postgres, so every copy sees it')
  await assert.rejects(bulkTurn('gmail', 1), BulkWait)
  await assert.rejects(bulkTurn(null), BulkWait, 'work on other APIs respects the pause too')
  // A person's own request is never held.
  assert.equal((await gapi(id, `${GMAIL}/messages/m1?format=metadata`)).id, 'm1')
  // The reruns pass takes nothing meanwhile, and a rerun job waits.
  await q(`INSERT INTO google_reads (connector_id, step, version, done_at) SELECT id, 'mail', 0, now() FROM connectors WHERE user_id = $1`, [id])
  await users.touch(id, 'user')
  assert.equal(await queueReads(), 0)
  const rerun = { id: 'r', kind: READ_JOB, userId: id, payload: { account: 'me@gmail.com', rerun: true }, attempts: 1 } as Job
  await assert.rejects(readJob(rerun), BulkWait)
  // So does a daily read; one every six hours of someone really active does not ask.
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
  assert.equal((await jobs.pending(id, READ_JOB)).length, 0)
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
