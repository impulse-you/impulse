// The autoscaler: how many copies of the app to run. The decision is a plain function, tested on its own;
// then one look is run against the real database with a stand-in for the host.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { jobs, users } from '../src/db/repo.ts'
import { beat } from '../src/replicas.ts'
import { decide, forgetMismatch, look, scaleOnce, type Sight, type State } from '../src/autoscaler.ts'
import { setChannels } from '../src/gateway/channels.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const K = { min: 1, max: 5, upAt: 0.75, downAt: 0.4, quietMs: 10 * 60_000, waitMs: 20_000, settleMs: 180_000, convergeMs: 10 * 60_000 }
const NOW = new Date('2026-11-28T10:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const sight = (o: Partial<Sight>): Sight => ({ copies: 1, perCopy: 16, running: 0, waiting: 0, oldestMs: 0, ...o })
const state = (o: Partial<State>): State => ({ target: 1, changedAt: ago(3600_000), lowSince: null, ...o })

beforeEach(async () => {
  if (hasDb) await wipe()
  process.env.IMPULSE_LIMITS = '0'
  setChannels({ get: () => undefined })
})
afterEach(() => setChannels(undefined))
after(async () => {
  if (hasDb) await closeDb()
})

test('with little to do, one copy runs and nothing changes', () => {
  assert.deepEqual(decide(sight({}), state({}), NOW, K), { target: 1, lowSince: null })
  assert.deepEqual(decide(sight({ running: 12 }), state({}), NOW, K), { target: 1, lowSince: null }, 'twelve of sixteen workers busy is what one copy is for')
  // A person's own job waiting a moment for a free worker is not a reason either.
  assert.equal(decide(sight({ running: 10, waiting: 2, oldestMs: 3000 }), state({}), NOW, K).reason, undefined)
})

test('more copies are asked for at once when there is more work than the copies can take', () => {
  const up = decide(sight({ running: 16, waiting: 14, oldestMs: 4000 }), state({}), NOW, K)
  assert.equal(up.target, 3, 'thirty jobs at a comfortable load need three copies of sixteen')
  assert.match(up.reason!, /more work than the copies can take: 30 job\(s\) for 16 workers/)
  // Work that has waited too long means too few copies, even when the arithmetic says there are enough.
  const slow = decide(sight({ running: 6, waiting: 1, oldestMs: 45_000 }), state({}), NOW, K)
  assert.equal(slow.target, 2)
  assert.match(slow.reason!, /1 job\(s\) waiting, the oldest for 45 s/)
  // Never beyond the maximum, which is the cost ceiling.
  assert.equal(decide(sight({ copies: 5, running: 80, waiting: 400, oldestMs: 90_000 }), state({ target: 5 }), NOW, K).reason, undefined)
  assert.equal(decide(sight({ running: 16, waiting: 900 }), state({}), NOW, K).target, 5)
})

test('a copy is given back only after a long quiet, one at a time, and never below the minimum', () => {
  const three = state({ target: 3 })
  // Quiet has just begun: note when, and wait.
  const first = decide(sight({ copies: 3, running: 4 }), three, NOW, K)
  assert.deepEqual(first, { target: 3, lowSince: NOW })
  // Nine minutes in: still waiting.
  assert.equal(decide(sight({ copies: 3, running: 4 }), { ...three, lowSince: ago(9 * 60_000) }, NOW, K).reason, undefined)
  // Ten minutes: one copy fewer, not two.
  const down = decide(sight({ copies: 3, running: 4 }), { ...three, lowSince: ago(10 * 60_000) }, NOW, K)
  assert.equal(down.target, 2)
  assert.match(down.reason!, /quiet for 10 minutes/)
  // Load comes back during the quiet: the clock starts again.
  assert.deepEqual(decide(sight({ copies: 3, running: 20 }), { ...three, lowSince: ago(9 * 60_000) }, NOW, K), { target: 3, lowSince: null })
  // Not quiet enough: two copies would be more than lightly loaded.
  assert.equal(decide(sight({ copies: 3, running: 14 }), { ...three, lowSince: ago(20 * 60_000) }, NOW, K).reason, undefined)
  // Something is waiting: never a moment to give a copy back.
  assert.deepEqual(decide(sight({ copies: 3, running: 2, waiting: 1 }), { ...three, lowSince: ago(20 * 60_000) }, NOW, K), { target: 3, lowSince: null })
  // At the minimum there is nothing to give back.
  assert.deepEqual(decide(sight({}), state({ lowSince: ago(3600_000) }), NOW, K), { target: 1, lowSince: null })
})

test('nothing is changed while the last change is still settling, so the copies are not replaced over and over', () => {
  const fresh = state({ target: 2, changedAt: ago(60_000) })
  assert.equal(decide(sight({ copies: 1, running: 16, waiting: 60, oldestMs: 50_000 }), fresh, NOW, K).reason, undefined, 'not up again')
  assert.equal(decide(sight({ copies: 2 }), { ...fresh, lowSince: ago(3600_000) }, NOW, K).reason, undefined, 'not down either')
  assert.equal(decide(sight({ copies: 2, running: 16, waiting: 60, oldestMs: 50_000 }), state({ target: 2, changedAt: ago(181_000) }), NOW, K).target, 5, 'once settled, it acts')
})

test('a number outside the limits is brought back inside them', () => {
  assert.deepEqual(decide(sight({ copies: 8 }), state({ target: 8 }), NOW, K), { target: 5, lowSince: null, reason: 'the limits are 1 to 5 copies' })
  assert.equal(decide(sight({ copies: 1 }), state({ target: 1 }), NOW, { ...K, min: 2 }).target, 2)
})

test('one look reads the real queue and copies, asks the host, and remembers what it asked for', opts, async () => {
  const asked: number[] = []
  const host = { set: async (n: number) => void asked.push(n) }
  const u = await users.create('+12025550951', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'scale1@mail.impulse.you' })
  await beat({ running: 0, capacity: 4, calls: 0, draining: false }, 'copy-a')
  // Quiet: the first look records the one copy that is running, and asks for nothing.
  assert.match(await scaleOnce(host, new Date(), K), /^1 copies; 0 running, 0 waiting; no change$/)
  assert.deepEqual(asked, [])
  assert.deepEqual(await look(), { copies: 1, perCopy: 4, running: 0, waiting: 0, oldestMs: 0 })
  await q(`UPDATE scaling SET changed_at = now() - interval '1 hour'`)

  // Work arrives: the copy is full and ten replies from ten people are waiting.
  await beat({ running: 4, capacity: 4, calls: 0, draining: false }, 'copy-a')
  for (let i = 0; i < 10; i++) {
    const p = await users.create(`+1202555096${i}`, { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: `scq${i}@mail.impulse.you` })
    await jobs.add('agent_turn', p.id, {}, new Date(Date.now() - 30_000))
  }
  // Work that more copies would not help is not counted: a slow reply set for later, and a person's third task.
  await jobs.add('agent_turn', u.id, { slow: true }, new Date(Date.now() + 300_000))
  for (const id of ['t1', 't2']) await q(`INSERT INTO jobs (id, kind, user_id, payload, run_at, locked_at, heartbeat_at, locked_by, attempts) VALUES (gen_random_uuid(), 'task_run', $1, $2, now(), now(), now(), 'copy-a', 1)`, [u.id, JSON.stringify({ taskId: id })])
  await jobs.add('task_run', u.id, { taskId: 't3' }, new Date(Date.now() - 60_000))
  const seen = await look()
  assert.deepEqual([seen.copies, seen.running, seen.waiting], [1, 4, 10])
  assert.ok(seen.oldestMs >= 30_000)
  const did = await scaleOnce(host, new Date(), K)
  assert.match(did, /^1 -> 5 copies: more work than the copies can take/)
  assert.deepEqual(asked, [5], 'fourteen jobs at a comfortable load on copies of four workers: five')
  const [row] = await q<{ target: number; reason: string }>(`SELECT target, reason FROM scaling`)
  assert.equal(row!.target, 5)

  // A copy that is on its way out does not count as a copy.
  await beat({ running: 1, capacity: 4, calls: 0, draining: true }, 'copy-old')
  assert.equal((await look()).copies, 1)

  // The host refuses: nothing is recorded as changed, and the next look tries again.
  await q(`UPDATE scaling SET target = 1, changed_at = now() - interval '1 hour'`)
  const refused = await scaleOnce({ set: async () => { throw new Error('the host is down') } }, new Date(), K)
  assert.match(refused, /^wanted 5 copies .*the host refused: the host is down$/)
  assert.equal((await q<{ target: number }>(`SELECT target FROM scaling`))[0]!.target, 1)
})

test('the quiet clock survives the copies being replaced, because it is kept in the database', opts, async () => {
  const asked: number[] = []
  const host = { set: async (n: number) => void asked.push(n) }
  for (const id of ['copy-a', 'copy-b', 'copy-c']) await beat({ running: 0, capacity: 4, calls: 0, draining: false }, id)
  await q(`INSERT INTO scaling (id, target, changed_at) VALUES ('app', 3, now() - interval '1 hour')`)
  const t0 = new Date()
  assert.match(await scaleOnce(host, t0, K), /no change/)
  assert.ok((await q<{ low_since: Date | null }>(`SELECT low_since FROM scaling`))[0]!.low_since, 'the start of the quiet is written down')
  // Nine minutes later, as if asked by a different copy: still waiting.
  await scaleOnce(host, new Date(t0.getTime() + 9 * 60_000), K)
  assert.deepEqual(asked, [])
  // The copies kept saying they were alive in the meantime.
  for (const id of ['copy-a', 'copy-b', 'copy-c']) await q(`UPDATE replicas SET heartbeat_at = $2 WHERE id = $1`, [id, new Date(t0.getTime() + 10 * 60_000)])
  assert.match(await scaleOnce(host, new Date(t0.getTime() + 10 * 60_000 + 1000), K), /^3 -> 2 copies: quiet for 10 minutes/)
  assert.deepEqual(asked, [2])
})

test('it waits for the copies it asked for before deciding again, adopts a count changed by hand, and a dry run changes nothing', opts, async () => {
  const asked: number[] = []
  let configured: number | undefined = 3
  const host = { read: async () => configured, set: async (n: number) => void asked.push(n) }
  await beat({ running: 4, capacity: 4, calls: 0, draining: false }, 'copy-a')
  // Three copies were asked for two minutes ago; one is running so far, and it is full with work waiting.
  await q(`INSERT INTO scaling (id, target, changed_at) VALUES ('app', 3, now() - interval '4 minutes')`)
  const u = await users.create('+12025550971', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'scale9@mail.impulse.you' })
  for (let i = 0; i < 9; i++) await jobs.add('agent_turn', (await users.create(`+1202555098${i}`, { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: `scw${i}@mail.impulse.you` })).id, {}, new Date(Date.now() - 60_000))
  assert.equal(await scaleOnce(host, new Date(), K), '3 copies asked for, 1 running; waiting for them')
  assert.deepEqual([...asked], [], 'nothing is decided on a half-made change')
  // The other two arrive: now it decides, on what is really there.
  await beat({ running: 4, capacity: 4, calls: 0, draining: false }, 'copy-b')
  await beat({ running: 4, capacity: 4, calls: 0, draining: false }, 'copy-c')
  assert.match(await scaleOnce(host, new Date(), K), /^3 -> 5 copies: more work than the copies can take/)
  assert.deepEqual([...asked], [5])
  // Someone sets the count to 2 by hand. Once the last change has settled, that is taken as the starting point.
  await q(`UPDATE scaling SET changed_at = now() - interval '20 minutes'`)
  configured = 2
  assert.equal(await scaleOnce(host, new Date(), K), '5 -> 2 copies: changed outside the autoscaler; taken as the new starting point')
  assert.deepEqual([...asked], [5], 'and the host is not told anything')
  assert.equal((await q<{ target: number }>(`SELECT target FROM scaling`))[0]!.target, 2)
  // If the host cannot say what it is set to, the look goes on with what is known.
  await q(`DELETE FROM replicas WHERE id = 'copy-c'`)
  await q(`UPDATE scaling SET changed_at = now() - interval '20 minutes'`)
  const blind = { read: async (): Promise<number | undefined> => { throw new Error('unreachable') }, set: async (n: number) => void asked.push(n) }
  assert.match(await scaleOnce(blind, new Date(), K), /^2 -> 5 copies/)
  // A dry run says what it would do and does none of it.
  await q(`UPDATE scaling SET target = 2, changed_at = now() - interval '20 minutes'`)
  configured = 2
  process.env.IMPULSE_AUTOSCALE = 'dry'
  try {
    assert.match(await scaleOnce(host, new Date(), K), /^dry run: would go 2 -> 5 copies: more work than the copies can take/)
  } finally {
    delete process.env.IMPULSE_AUTOSCALE
  }
  assert.deepEqual([...asked], [5, 5])
  assert.equal((await q<{ target: number }>(`SELECT target FROM scaling`))[0]!.target, 2)
  void u
})

test('two copies side by side during a deploy raise no alert; a mismatch that lasts does', opts, async () => {
  // Seen live: "1 copies of the app were asked for, and 2 are running, 3643 minutes after the change", sent at
  // every deploy, because the old copy and the new one overlap for some seconds. The count had been right for
  // days; what was measured was the time since the last change, not how long the mismatch had lasted.
  forgetMismatch()
  const said: string[] = []
  const log = console.error
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(' '))
  const alerts = () => said.filter((x) => x.startsWith('[alert]') && x.includes('asked for'))
  const host = { read: async () => 1, set: async () => {} }
  const settle = () => new Promise((r) => setTimeout(r, 60))
  try {
    await q(`INSERT INTO scaling (id, target, changed_at) VALUES ('app', 1, now() - interval '3 days')`)
    const t0 = new Date()
    await beat({ running: 0, capacity: 4, calls: 0, draining: false }, 'old-copy')
    await beat({ running: 0, capacity: 4, calls: 0, draining: false }, 'new-copy')
    await scaleOnce(host, t0, K)
    await settle()
    assert.deepEqual(alerts(), [], 'the overlap of a deploy is not a fault')
    // The old copy leaves, as it does a few seconds into every deploy: the count is right again.
    await q(`DELETE FROM replicas WHERE id = 'old-copy'`)
    await scaleOnce(host, new Date(t0.getTime() + 30_000), K)
    // Later, a second copy appears and stays: after ten minutes of it, the owner is told, with how long it has lasted.
    const t1 = new Date(t0.getTime() + 3600_000)
    const both = (at: Date) => q(`INSERT INTO replicas (id, started_at, heartbeat_at, running, capacity, calls, draining) VALUES ('stray', $1, $1, 0, 4, 0, false) ON CONFLICT (id) DO UPDATE SET heartbeat_at = $1`, [at]).then(() => q(`UPDATE replicas SET heartbeat_at = $1`, [at]))
    await both(t1)
    await scaleOnce(host, t1, K)
    const t2 = new Date(t1.getTime() + 5 * 60_000)
    await both(t2)
    await scaleOnce(host, t2, K)
    await settle()
    assert.deepEqual(alerts(), [], 'five minutes is still within the time allowed')
    const t3 = new Date(t1.getTime() + 11 * 60_000)
    await both(t3)
    await scaleOnce(host, t3, K)
    await settle()
    assert.equal(alerts().length, 1)
    assert.match(alerts()[0]!, /1 copy of the app was asked for, and 2 have been running for 11 minutes\. Check the host\./)
  } finally {
    console.error = log
    forgetMismatch()
  }
})

test('check-ins and evening notes waiting add copies; bulk background work does not, and replies are still claimed first', opts, async () => {
  const p = await users.create('+12025550971', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'scp1@mail.impulse.you' })
  const r = await users.create('+12025550972', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'scp2@mail.impulse.you' })
  await beat({ running: 4, capacity: 4, calls: 0, draining: false }, 'copy-a')
  const old = new Date(Date.now() - 60_000)
  await jobs.add('evening', p.id, { at: Date.now() }, old, 1)
  await jobs.add('initiative', p.id, { at: Date.now() }, old, 1)
  await jobs.add('habits', p.id, { at: Date.now() }, old, 2)
  await jobs.add('observe', p.id, { provider: 'google' }, old, 2)
  assert.equal((await look()).waiting, 2, 'the two with an hour to keep')
  // A reply that arrives after them is still the first taken.
  const reply = await jobs.add('agent_turn', r.id, {}, new Date(Date.now() - 1000))
  assert.equal((await jobs.claim('copy-a'))?.id, reply)
})
