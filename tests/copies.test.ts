// Running as more than one copy of the app. Each test is a thing that used to live in one process's memory,
// or that every copy would otherwise do, checked as two copies would meet it.
import { hasDb, wipe } from './helpers/testdb.ts'
import { dayZone } from './helpers/zones.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { REPLICA } from '../src/replica.ts'
import pg from 'pg'
import { closeDb, q } from '../src/db/pool.ts'
import { PgSandboxRegistry, events, identities, jobs, schedules, tasks, users } from '../src/db/repo.ts'
import { leading, stopLeading } from '../src/leader.ts'
import { LEADER_LOCK } from '../src/db/locks.ts'
import { alive, beat, leave } from '../src/replicas.ts'
import { fireSchedules, reportOrphans, sendNudges, NUDGE_AFTER_MS } from '../src/worker.ts'
import { leaving } from '../src/replica.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const person = (phone: string, mail: string) => users.create(phone, { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: `${mail}@mail.impulse.you` })

beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
})
afterEach(async () => {
  uninstall()
  leaving.now = false
  await stopLeading()
})
after(async () => {
  if (hasDb) await closeDb()
})

test('one copy leads at a time, and another takes over the moment it lets go or dies', opts, async () => {
  // Another copy of the app, as far as the database can tell: a separate connection wanting the same lock.
  const other = new pg.Client({ connectionString: process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL })
  await other.connect()
  const otherLeads = async () => (await other.query<{ got: boolean }>('SELECT pg_try_advisory_lock($1) AS got', [LEADER_LOCK])).rows[0]!.got
  try {
    assert.equal(await leading(), true)
    assert.equal(await leading(), true, 'asked again, it still leads')
    assert.equal(await otherLeads(), false, 'the other copy cannot lead while this one does')
    await stopLeading()
    assert.equal(await otherLeads(), true, 'let go: the other leads at once')
    assert.equal(await leading(), false, 'and this copy is told no while it does')
    // The other copy dies. Nothing has to notice: the database frees the lock with its connection.
    await other.end()
    assert.equal(await leading(), true)
  } finally {
    await other.end().catch(() => {})
  }
})

test('a reminder, a nudge and a report of an interrupted task each go out once, even when two copies try at the same moment', opts, async () => {
  const u = await person('+12025550901', 'copy1')
  // In their day: at night a reminder waits for the morning (tests/quiet-hours.test.ts).
  await q(`UPDATE users SET time_zone = $1`, [dayZone()])
  const due = new Date(Date.now() - 60_000)
  await schedules.add({ userId: u.id, kind: 'reminder', title: 'Call the bank', cron: null, nextRunAt: due, instructions: 'Remind them' })
  const fired = await Promise.all([fireSchedules(), fireSchedules(), fireSchedules()])
  assert.equal(fired.reduce((a, b) => a + b, 0) >= 1, true)
  assert.equal((await events.pending(u.id)).filter((e) => e.kind === 'timer').length, 1, 'three copies saw it due; one fired it')

  const t = await tasks.create(u.id, 'Order tea', null, 'whatsapp', 'Order it')
  await q(`UPDATE tasks SET status = 'waiting_on_user', waiting_for = 'an address', updated_at = now() - $2::interval WHERE id = $1`, [t.id, `${Math.round(NUDGE_AFTER_MS / 1000) + 60} seconds`])
  await Promise.all([sendNudges(), sendNudges(), sendNudges()])
  assert.equal((await events.pending(u.id)).filter((e) => e.kind === 'nudge').length, 1)

  const t2 = await tasks.create(u.id, 'Book a table', null, 'whatsapp', 'Book it')
  const job = await jobs.add('task_run', u.id, { taskId: t2.id })
  await q(`UPDATE jobs SET locked_at = now() - interval '10 minutes', heartbeat_at = now() - interval '10 minutes', locked_by = 'a-copy-that-died', attempts = 1 WHERE id = $1`, [job])
  await Promise.all([reportOrphans(), reportOrphans(), reportOrphans()])
  assert.equal((await events.pending(u.id)).filter((e) => e.kind === 'task_failed').length, 1)
})

test('a person\'s browser is held by one task at a time across copies, and a dead holder does not hold it for ever', opts, async () => {
  const a = new PgSandboxRegistry()
  const b = new PgSandboxRegistry()
  assert.equal(await a.lease('user-1', 'copy-a:1', 60_000), true)
  assert.equal(await b.lease('user-1', 'copy-b:1', 60_000), false, 'the other copy is refused')
  assert.equal(await b.lease('user-2', 'copy-b:1', 60_000), true, 'someone else\'s browser is free')
  await b.unlease('user-1', 'copy-b:1')
  assert.equal(await b.lease('user-1', 'copy-b:2', 60_000), false, 'letting go of a lease you do not hold frees nothing')
  await a.unlease('user-1', 'copy-a:1')
  assert.equal(await b.lease('user-1', 'copy-b:3', 60_000), true, 'free once its holder lets go')
  // Its holder dies without letting go: after it has been silent long enough, another may take it.
  await q(`UPDATE browser_leases SET heartbeat_at = now() - interval '5 minutes' WHERE user_id = 'user-1'`)
  assert.equal(await a.lease('user-1', 'copy-a:2', 60_000), true)
  // A holder that is alive keeps saying so, and keeps it.
  await q(`UPDATE browser_leases SET heartbeat_at = now() - interval '50 seconds' WHERE user_id = 'user-1'`)
  await a.renew('user-1', 'copy-a:2')
  await q(`UPDATE browser_leases SET heartbeat_at = heartbeat_at - interval '50 seconds' WHERE user_id = 'user-1'`)
  assert.equal(await b.lease('user-1', 'copy-b:4', 60_000), false)
})

test('a passkey challenge can be answered on any copy, once, and not after it has expired', opts, async () => {
  const { keepChallenge, takeChallenge } = await import('../src/web/passkeys.ts')
  await keepChallenge('auth:abc', 'challenge-1')
  assert.deepEqual(await takeChallenge('auth:abc'), { challenge: 'challenge-1' })
  assert.equal(await takeChallenge('auth:abc'), undefined, 'used: a replay finds nothing')
  await keepChallenge('reg:u1', 'challenge-2', 'u1')
  await q(`UPDATE passkey_challenges SET expires_at = now() - interval '1 second' WHERE key = 'reg:u1'`)
  assert.equal(await takeChallenge('reg:u1'), undefined, 'too late')
  assert.equal(await takeChallenge('auth:never-issued'), undefined)
})

test('a task goes to the copy that holds the person\'s card security code; if that copy is gone, any copy takes it', opts, async () => {
  const { holdCvv, dropCvv } = await import('../src/vault/vault.ts')
  const u = await person('+12025550902', 'copy2')
  const other = await person('+12025550903', 'copy3')
  await beat({ running: 0, capacity: 4, calls: 0, draining: false }, 'copy-a')
  await beat({ running: 0, capacity: 4, calls: 0, draining: false }, 'copy-b')
  assert.deepEqual((await alive()).map((r) => r.id).sort(), ['copy-a', 'copy-b'])
  // The code arrives on this copy. Only who holds it is written down, never the code.
  await holdCvv(u.id, 'card-1', '123')
  const [row] = await q<Record<string, unknown>>(`SELECT * FROM cvv_holders WHERE user_id = $1`, [u.id])
  assert.deepEqual(Object.keys(row!).sort(), ['card_id', 'replica', 'until', 'user_id'])
  // The text fields are the only ones that could hold it (until is a time, and its digits can read 123). Each holds
  // exactly what it should, so none holds the code. Asking that none contains "123" failed now and then, since a
  // process id or a random user id can contain those digits by chance.
  assert.deepEqual([row!.card_id, row!.replica, row!.user_id], ['card-1', REPLICA, u.id])
  await q(`UPDATE cvv_holders SET replica = 'copy-a' WHERE user_id = $1`, [u.id]) // as if copy-a had received it
  const mine = await jobs.add('task_run', u.id, { taskId: 't1' }, new Date(Date.now() - 2000))
  const theirs = await jobs.add('task_run', other.id, { taskId: 't2' }, new Date(Date.now() - 1000))
  assert.equal((await jobs.claim('copy-b'))?.id, theirs, 'copy-b leaves the first person\'s task alone and takes the other')
  assert.equal(await jobs.claim('copy-b'), undefined)
  assert.equal((await jobs.claim('copy-a'))?.id, mine, 'the copy holding the code takes it')
  // Copy-a goes away (stops, or is asked to stop) before picking it up: the task is not stranded.
  const again = await jobs.add('task_run', u.id, { taskId: 't3' })
  await beat({ running: 0, capacity: 4, calls: 0, draining: true }, 'copy-a')
  assert.equal((await jobs.claim('copy-b'))?.id, again)
  dropCvv(u.id, 'card-1')
  await leave('copy-a')
  await leave('copy-b')
})

test('a task on a copy that is asked to stop ends between two steps and is carried on elsewhere, not reported as interrupted', opts, async () => {
  const { runTask, setBrowserFactory } = await import('../src/agent/task.ts')
  const u = await person('+12025550904', 'copy4')
  await identities.upsert(u.id, 'whatsapp', '+12025550904')
  const t = await tasks.create(u.id, 'Compare three kettles', null, 'whatsapp', 'Compare three kettles and report.')
  setBrowserFactory(async () => { throw new Error('no browser is needed for this') })
  // The model takes one step (a progress note). While it does, the copy is asked to stop.
  const m = new ScriptedModel([{ calls: [{ name: 'note', input: { text: 'Found two of the three kettles.' } }] }, { text: 'this second step must not be asked for on this copy' }]).install()
  leaving.now = true
  try {
    await runTask({ id: 'j1', kind: 'task_run', userId: u.id, payload: { taskId: t.id }, attempts: 1 })
  } finally {
    setBrowserFactory(undefined)
  }
  assert.equal(m.requests.length, 1, 'it stopped after the step it was on')
  const now = (await tasks.byId(t.id))!
  assert.equal(now.status, 'running', 'still in progress, not failed')
  assert.match(now.notes ?? '', /Found two of the three kettles\.\n\[handed over\] the server running this task was stopped between two steps/)
  assert.equal((await events.pending(u.id)).filter((e) => e.kind === 'task_failed').length, 0, 'the person is told nothing: nothing went wrong')
  const [next] = await q<{ kind: string; payload: { taskId: string; resume: string }; attempts: number }>(`SELECT kind, payload, attempts FROM jobs WHERE done_at IS NULL`)
  assert.deepEqual([next!.kind, next!.payload.taskId, next!.attempts], ['task_run', t.id, 0])
  assert.match(next!.payload.resume, /never pay or order a second time/)
})
