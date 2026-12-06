// Who has their Google accounts read in the background, and how often (#304, 2C item 4). Only people who are
// really active (writing on 8 of the last 30 days, or new this month, and writing this week) have them read every 6
// hours; people who wrote this month but are not really active once a day; everyone else not at all, until their
// next message brings them back. Version reruns of the first read go only to people really active, and a first read
// is never held back.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { jobs, reallyActive, users } from '../src/db/repo.ts'
import { queueObservations } from '../src/connect/observe.ts'
import { queueReads, readGen, readsBehind, READ_JOB, READ_STEPS, resumeReads } from '../src/connect/read.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const HOUR = 3600_000
const DAY = 24 * HOUR

beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
})
after(async () => {
  if (hasDb) await closeDb()
})

let made = 0
/** A person with one Google account, as the fields say. Times are how long ago, in days (null for never). */
async function person(o: { wrote: number | null; activeDays?: number; counted?: boolean; joined?: number }): Promise<{ id: string; connector: string }> {
  made++
  const [u] = await q<{ id: string }>(`INSERT INTO users (id, phone, status, time_zone, agent_email, created_at, last_user_msg_at, active_days, active_at)
    VALUES (gen_random_uuid()::text, $1, 'active', 'UTC', $2, now() - $3 * interval '1 day', $4, $5, $6) RETURNING id`,
  [`+1404555${String(1000 + made)}`, `g${made}@mail.impulse.you`, o.joined ?? 400, o.wrote === null ? null : new Date(Date.now() - o.wrote * DAY), o.activeDays ?? 0, o.counted ? new Date(Date.now() - HOUR) : null])
  const [c] = await q<{ id: string }>(`INSERT INTO connectors (id, user_id, provider, account, sealed) VALUES (gen_random_uuid()::text, $1, 'google', $2, '\\x00') RETURNING id`, [u!.id, `g${made}@gmail.com`])
  return { id: u!.id, connector: c!.id }
}

const observeJobs = async (userId: string) => (await jobs.pending(userId, 'observe')).length
const indexedAt = async (connector: string) => (await q<{ at: Date | null }>(`SELECT indexed_at AS at FROM connectors WHERE id = $1`, [connector]))[0]!.at

test('really active: 8 days this month and a message this week, or new this month and a message this week', opts, async () => {
  const now = new Date()
  const regular = await person({ wrote: 1, activeDays: 12, counted: true })
  const fresh = await person({ wrote: 2, activeDays: 1, counted: true, joined: 7 })
  const staleCount = await person({ wrote: 10, activeDays: 20, counted: true })
  const light = await person({ wrote: 1, activeDays: 3, counted: true })
  const uncounted = await person({ wrote: 3, activeDays: 0, counted: false })
  const never = await person({ wrote: null })
  assert.equal(await reallyActive(regular.id, now), true, 'a regular who wrote yesterday')
  assert.equal(await reallyActive(fresh.id, now), true, 'a week-old account counts whenever it wrote this week')
  assert.equal(await reallyActive(staleCount.id, now), false, 'a stale count never keeps a quiet person in')
  assert.equal(await reallyActive(light.id, now), false, 'three days of thirty is not really active')
  assert.equal(await reallyActive(uncounted.id, now), true, 'never counted yet: judged by their last message alone, so deploy day takes nothing away')
  assert.equal(await reallyActive(never.id, now), false)
})

test('the six-hourly read: really active every 6 hours, this month once a day, dormant not at all', opts, async () => {
  const now = new Date()
  const active = await person({ wrote: 1, activeDays: 10, counted: true })
  const month = await person({ wrote: 12, activeDays: 2, counted: true })
  const dormant = await person({ wrote: 45, activeDays: 0, counted: true })
  const never = await person({ wrote: null })
  await queueObservations(now)
  assert.equal(await observeJobs(active.id), 1)
  assert.equal(await observeJobs(month.id), 1, 'this month: read, once a day')
  assert.equal(await observeJobs(dormant.id), 0, 'dormant: not read')
  assert.equal(await observeJobs(never.id), 0, 'never wrote: not read')
  const [m] = await jobs.pending(month.id, 'observe')
  assert.equal((m!.payload as { bulk?: boolean }).bulk, true, 'the daily read is bulk work')
  const [a] = await jobs.pending(active.id, 'observe')
  assert.equal((a!.payload as { bulk?: boolean }).bulk, undefined, 'the six-hourly read of a really active person is not')
  // Each is moved along the index so a pass does not take it again before its time.
  assert.ok((await indexedAt(month.connector))!.getTime() > now.getTime() + 17 * HOUR, 'next looked at a day on')
  assert.ok((await indexedAt(dormant.connector))!.getTime() > now.getTime() + 6 * DAY, 'a dormant account is looked at weekly, for nothing')
  await q(`DELETE FROM jobs`)
  // Six hours and a minute on, only the really active person is read again.
  await queueObservations(new Date(now.getTime() + 6 * HOUR + 60_000))
  assert.equal(await observeJobs(active.id), 1)
  assert.equal(await observeJobs(month.id), 0)
  await q(`DELETE FROM jobs`)
  await queueObservations(new Date(now.getTime() + DAY + 60_000))
  assert.equal(await observeJobs(month.id), 1, 'a day on, read again')
  assert.equal(await observeJobs(dormant.id), 0)
})

test('a really active person with a live Gmail watch is read once a day, as a safety read', opts, async () => {
  const now = new Date()
  const p = await person({ wrote: 1, activeDays: 10, counted: true })
  await q(`INSERT INTO google_watches (connector_id, kind, cursor, expires_at, checked_at) VALUES ($1, 'gmail', '100', now() + interval '6 days', now())`, [p.connector])
  await queueObservations(now)
  const [j] = await jobs.pending(p.id, 'observe')
  assert.equal((j!.payload as { bulk?: boolean }).bulk, true)
  assert.ok((await indexedAt(p.connector))!.getTime() > now.getTime() + 17 * HOUR)
  // A watch that has run out is no watch: read every six hours again.
  await q(`DELETE FROM jobs`)
  await q(`UPDATE google_watches SET expires_at = now() - interval '1 minute'`)
  await q(`UPDATE connectors SET indexed_at = NULL`)
  await queueObservations(now)
  const [k] = await jobs.pending(p.id, 'observe')
  assert.equal((k!.payload as { bulk?: boolean }).bulk, undefined)
})

test('a dormant person who writes again is read within the pass, and an active one costs nothing more', opts, async () => {
  const now = new Date()
  const dormant = await person({ wrote: 45, counted: true })
  const active = await person({ wrote: 0.1, activeDays: 10, counted: true })
  await queueObservations(now)
  assert.equal(await observeJobs(dormant.id), 0)
  const parked = await indexedAt(dormant.connector)
  const activeAt = await indexedAt(active.connector)
  await users.touch(active.id, 'user')
  assert.deepEqual(await indexedAt(active.connector), activeAt, 'writing again changes nothing for someone already read')
  await users.touch(dormant.id, 'user')
  assert.notDeepEqual(await indexedAt(dormant.connector), parked)
  await queueObservations(new Date())
  assert.equal(await observeJobs(dormant.id), 1, 'their next message brings them back')
})

test('a person quiet for a week who writes again is read at once, and a message from one never counted still counts', opts, async () => {
  const week = await person({ wrote: 9, activeDays: 12, counted: true })
  await queueObservations(new Date())
  await q(`DELETE FROM jobs`)
  await users.touch(week.id, 'user')
  await queueObservations(new Date())
  assert.equal(await observeJobs(week.id), 1)
  const [j] = await jobs.pending(week.id, 'observe')
  assert.equal((j!.payload as { bulk?: boolean }).bulk, undefined, 'back and really active again: read as live work')
})

test('version reruns go to really active people only; a first read is never held back; parked reruns resume', opts, async () => {
  const now = new Date()
  const active = await person({ wrote: 1, activeDays: 10, counted: true })
  const quiet = await person({ wrote: 20, activeDays: 1, counted: true })
  const fresh = await person({ wrote: null })
  // active and quiet have read every step at an older version; fresh has never been read.
  for (const p of [active, quiet]) {
    await q(`INSERT INTO google_reads (connector_id, step, version, done_at) SELECT $1, s, 0, now() FROM unnest($2::text[]) s`, [p.connector, Object.keys(READ_STEPS)])
    await q(`UPDATE connectors SET read_gen = 1 WHERE id = $1`, [p.connector])
  }
  assert.equal(await readsBehind(now), 2, 'behind and due: the really active rerun and the first read')
  await queueReads(now)
  const pending = async (id: string) => (await jobs.pending(id, READ_JOB)).length
  assert.equal(await pending(active.id), 1)
  assert.equal(await pending(fresh.id), 1, 'a first read is never gated')
  assert.equal(await pending(quiet.id), 0, 'no rerun for someone not really active')
  const [r] = await jobs.pending(active.id, READ_JOB)
  assert.equal((r!.payload as { rerun?: boolean }).rerun, true, 'a rerun is marked, so it asks the bulk budget')
  const [f] = await jobs.pending(fresh.id, READ_JOB)
  assert.equal((f!.payload as { rerun?: boolean }).rerun, undefined)
  // The quiet one is parked: out of the pass's way, and not counted as behind.
  assert.equal((await q<{ g: number }>(`SELECT read_gen AS g FROM connectors WHERE id = $1`, [quiet.connector]))[0]!.g, readGen())
  assert.equal(await readsBehind(now), 0)
  // Once they are really active again, their rerun resumes.
  await q(`UPDATE users SET last_user_msg_at = now(), active_days = 9 WHERE id = $1`, [quiet.id])
  assert.equal(await resumeReads(quiet.id), 1)
  await queueReads(new Date())
  assert.equal(await pending(quiet.id), 1)
  assert.equal(await resumeReads(fresh.id), 0, 'nothing to resume for an account never read')
})

test('the reads pass takes a wide batch so parking the many is quick, and queues at most a batch of reads', opts, async () => {
  const now = new Date()
  const ps: Array<{ id: string; connector: string }> = []
  for (let i = 0; i < 12; i++) ps.push(await person({ wrote: i < 4 ? 1 : 20, activeDays: i < 4 ? 10 : 1, counted: true }))
  await q(`INSERT INTO google_reads (connector_id, step, version, done_at) SELECT c, 'mail', 0, now() FROM unnest($1::text[]) c`, [ps.map((p) => p.connector)])
  await q(`UPDATE connectors SET read_gen = 1`)
  await queueReads(now, 2)
  assert.equal((await q<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE kind = $1`, [READ_JOB]))[0]!.n, 2, 'a batch of reads')
  assert.equal((await q<{ n: number }>(`SELECT count(*)::int AS n FROM connectors WHERE read_gen < $1`, [readGen()]))[0]!.n, 2, 'the other two really active ones wait for the next pass; the quiet ones are parked')
})
