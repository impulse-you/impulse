// Ready for a connection pooler (config.ts databaseUrls): ordinary queries go to DATABASE_URL, which may be a
// PgBouncer in transaction mode, and whatever keeps state on its connection goes to DATABASE_URL_DIRECT (the
// leader's lock, the passes' locks, LISTEN). Without a pooler at hand, the two addresses are told apart by a name
// each connection gives itself. With TEST_POOLER_URL set to a PgBouncer in transaction mode in front of the test
// database's server (docs/setup.md shows one), the app's queries run through it.
import { hasDb } from './helpers/testdb.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const pooler = process.env.TEST_POOLER_URL
const viaPooler = { skip: !hasDb ? 'TEST_DATABASE_URL not set' : !pooler ? 'TEST_POOLER_URL not set: no PgBouncer to run through' : false }

/** The test database at another address, or with a name its connections show in pg_stat_activity. */
function at(base: string, o: { name?: string; via?: string } = {}) {
  const u = new URL(base)
  if (o.via) {
    const p = new URL(o.via)
    u.host = p.host
    if (p.username) u.username = p.username
    if (p.password) u.password = p.password
  }
  if (o.name) u.searchParams.set('application_name', o.name)
  return u.toString()
}

const real = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL!
before(() => {
  if (!hasDb) return
  // Set before the first query: the pool and every direct connection read them when they are made.
  process.env.DATABASE_URL = at(real, { name: 'impulse-pooled', via: pooler })
  process.env.DATABASE_URL_DIRECT = at(real, { name: 'impulse-direct' })
})
after(async () => {
  if (!hasDb) return
  const { closeDb } = await import('../src/db/pool.ts')
  const { listener } = await import('../src/db/listen.ts')
  const { closePassLocks } = await import('../src/passes.ts')
  await listener.close()
  await closePassLocks()
  await closeDb()
  process.env.DATABASE_URL = real
  delete process.env.DATABASE_URL_DIRECT
})

test('without DATABASE_URL_DIRECT both addresses are DATABASE_URL, and with it they differ', () => {
  const saved = { pooled: process.env.DATABASE_URL, direct: process.env.DATABASE_URL_DIRECT }
  return import('../src/config.ts').then(({ databaseUrls }) => {
    try {
      process.env.DATABASE_URL = 'postgres://a@pooler:6432/x'
      delete process.env.DATABASE_URL_DIRECT
      assert.deepEqual(databaseUrls(), { pooled: 'postgres://a@pooler:6432/x', direct: 'postgres://a@pooler:6432/x', pooler: false })
      process.env.DATABASE_URL_DIRECT = 'postgres://a@db:5432/x'
      assert.deepEqual(databaseUrls(), { pooled: 'postgres://a@pooler:6432/x', direct: 'postgres://a@db:5432/x', pooler: true })
    } finally {
      process.env.DATABASE_URL = saved.pooled
      if (saved.direct === undefined) delete process.env.DATABASE_URL_DIRECT
      else process.env.DATABASE_URL_DIRECT = saved.direct
    }
  })
})

/** The application names of the sessions holding something on the test database, seen from a connection of its own. */
async function sessions(sql: string): Promise<string[]> {
  const c = new pg.Client({ connectionString: real })
  await c.connect()
  try {
    return (await c.query<{ name: string }>(sql)).rows.map((r) => r.name).sort()
  } finally {
    await c.end()
  }
}

test('the leader\'s lock, the passes\' locks and LISTEN are held on the direct address, never the pooled one', opts, async () => {
  const { leading } = await import('../src/leader.ts')
  const { runPass } = await import('../src/passes.ts')
  const { listener } = await import('../src/db/listen.ts')
  const { LEADER_LOCK, PASS_LOCKS } = await import('../src/db/locks.ts')
  assert.equal(await leading(), true)
  const off = listener.subscribe('pooler_probe', () => {})
  await listener.ready()
  let lockHolders: string[] = []
  await runPass('pooler-probe', async () => {
    lockHolders = await sessions(`SELECT a.application_name AS name FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory' AND l.granted AND a.datname = current_database() AND l.classid = ${PASS_LOCKS}`)
  })
  const leader = await sessions(`SELECT a.application_name AS name FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
    WHERE l.locktype = 'advisory' AND l.granted AND a.datname = current_database() AND l.objid = ${LEADER_LOCK} AND l.classid = 0`)
  const listening = await sessions(`SELECT application_name AS name FROM pg_stat_activity WHERE datname = current_database() AND query LIKE 'LISTEN%'`)
  assert.deepEqual(leader, ['impulse-direct'])
  assert.deepEqual(lockHolders, ['impulse-direct'])
  assert.deepEqual(listening, ['impulse-direct'])
  await off()
})

test('through a pooler the pool sends no session settings, and says which the database role lacks', opts, async () => {
  const { db, checkPooledSession } = await import('../src/db/pool.ts')
  // Under TEST_POOLER_URL the test database carries the settings itself (helpers/testdb.ts), as the role does in
  // production; otherwise it has none, and none was sent when connecting.
  const { rows: [own] } = await db().query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_db_role_setting WHERE setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())`)
  const carries = own!.n > 0
  const { rows: [s] } = await db().query<{ st: string }>(`SELECT current_setting('statement_timeout') AS st`)
  assert.equal(s!.st, carries ? '30s' : '0')
  const errors: string[] = []
  const log = console.error
  console.error = (...a: unknown[]) => void errors.push(a.map(String).join(' '))
  try {
    assert.deepEqual(await checkPooledSession(db()), carries ? [] : ['no statement_timeout', 'no lock_timeout'])
  } finally {
    console.error = log
  }
  if (!carries) assert.match(errors.join('\n'), /set them on the database role, see docs\/setup\.md/)
  else assert.deepEqual(errors, [])
})

test('a job queued through the pooled address wakes a listener on the direct one', opts, async () => {
  const { createListener } = await import('../src/db/listen.ts')
  const { JOBS_CHANNEL, sentWakes } = await import('../src/db/wake.ts')
  const { jobs } = await import('../src/db/repo.ts')
  const l = createListener()
  const heard: string[] = []
  const off = l.subscribe(JOBS_CHANNEL, (p) => heard.push(p))
  await l.ready()
  try {
    await jobs.add('pooler_probe', null, {})
    await sentWakes()
    for (let i = 0; i < 100 && !heard.length; i++) await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(heard, [''])
  } finally {
    await off()
    await l.close()
  }
})

test('through PgBouncer in transaction mode, claims, transactions and typed queries all work', viaPooler, async () => {
  const { db, orm, tx, q } = await import('../src/db/pool.ts')
  const { jobs } = await import('../src/db/repo.ts')
  const t = await import('../src/db/schema.ts')
  const { rows: [via] } = await db().query<{ port: string }>(`SELECT current_setting('application_name') AS port`)
  assert.equal(via?.port, 'impulse-pooled')
  await q(`DELETE FROM jobs WHERE kind IN ('pooler_probe', 'agent_turn')`)
  // Many at once, so the pooler hands them out over its server connections.
  const ids = await Promise.all(Array.from({ length: 20 }, (_, i) => jobs.add('agent_turn', `pooler-${i}`, {})))
  const got = (await Promise.all(Array.from({ length: 5 }, () => jobs.claimMany('copy-p', 8)))).flat()
  assert.deepEqual(got.map((j) => j.id).sort(), [...ids].sort(), 'every job claimed once')
  for (const j of got) assert.equal(await jobs.done(j.id, j.holder), true)
  // A transaction keeps its own settings, and its lock, to itself.
  await tx(async (c) => {
    await c.query(`SET LOCAL statement_timeout = 1234`)
    await c.query(`SELECT pg_advisory_xact_lock(1, 2)`)
    assert.equal((await c.query<{ st: string }>(`SELECT current_setting('statement_timeout') AS st`)).rows[0]?.st, '1234ms')
  })
  // The typed query builder sends no named prepared statements, which a pooler would lose between transactions.
  const rows = await Promise.all(Array.from({ length: 20 }, () => orm().select({ id: t.jobs.id }).from(t.jobs).limit(1)))
  assert.equal(rows.length, 20)
})
