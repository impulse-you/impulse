// Times claiming the next job (repo.ts jobs.claim) against a queue already holding many jobs, by what those jobs
// are doing. Never point this at production: it only runs on a database whose name contains impulse_load, and it
// empties the jobs table first.
//
//   createdb impulse_load_x && DATABASE_URL=<.../impulse_load_x> npm run db:migrate
//   LOAD_DATABASE_URL=<.../impulse_load_x> node --env-file=.env scripts/load/claim.ts [--sizes=1000,10000,100000]
//
// For each size n, three queues, each with one job a free worker could take, behind which or beside which sit:
//  - running: n replies being answered now (claimed, heartbeat fresh), one per person;
//  - waiting: n replies, each queued behind that person's own running reply (so 2n rows);
//  - open:    n replies anyone could take.
// Each claim runs in a transaction that is rolled back, so every one finds the same queue. The median of 30 is shown.
import { performance } from 'node:perf_hooks'
const url = process.env.LOAD_DATABASE_URL
if (!url || !/impulse_load/.test(url)) throw new Error('set LOAD_DATABASE_URL to a database whose name contains impulse_load')
process.env.DATABASE_URL = url
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
const sizes = (arg('sizes') ?? '1000,10000,100000').split(',').map(Number)
const { q, db, closeDb } = await import('../../src/db/pool.ts')
const { jobs } = await import('../../src/db/repo.ts')

/** Whether the table the claim keeps running replies in exists (it does from migration 0038). */
const turnsTable = !!(await q(`SELECT 1 FROM pg_tables WHERE tablename = 'running_turns'`)).length

async function fill(kind: 'running' | 'waiting' | 'open', n: number) {
  await q(`TRUNCATE jobs`)
  if (turnsTable) await q(`TRUNCATE running_turns`)
  const running = `INSERT INTO jobs (id, kind, user_id, payload, run_at, attempts, locked_at, heartbeat_at, locked_by, created_at)
    SELECT 'r' || g, 'agent_turn', 'u' || g, '{}', now() - interval '1 minute', 1, now(), now(), 'copy/r' || g, now() FROM generate_series(1, ${n}) g`
  if (kind === 'running' || kind === 'waiting') {
    await q(running)
    if (turnsTable) await q(`INSERT INTO running_turns (user_id, job_id, holder, heartbeat_at) SELECT 'u' || g, 'r' || g, 'copy/r' || g, now() FROM generate_series(1, ${n}) g`)
  }
  if (kind === 'waiting') await q(`INSERT INTO jobs (id, kind, user_id, payload, run_at) SELECT 'w' || g, 'agent_turn', 'u' || g, '{}', now() - interval '30 seconds' FROM generate_series(1, ${n}) g`)
  if (kind === 'open') await q(`INSERT INTO jobs (id, kind, user_id, payload, run_at) SELECT 'o' || g, 'agent_turn', 'o' || g, '{}', now() - interval '30 seconds' FROM generate_series(1, ${n}) g`)
  // The one a free worker should get: the newest, so a claim that walks the queue in order reaches it last.
  await q(`INSERT INTO jobs (id, kind, user_id, payload, run_at) VALUES ('free', 'agent_turn', 'someone', '{}', now())`)
  await q(`ANALYZE jobs`)
  if (turnsTable) await q(`ANALYZE running_turns`)
}

/** Claims once in a transaction that is rolled back; returns the time taken and what it got. */
async function once(take: (c: import('pg').PoolClient) => Promise<unknown>): Promise<{ ms: number; got: unknown }> {
  const c = await db().connect()
  try {
    await c.query('BEGIN')
    const t0 = performance.now()
    const got = await take(c)
    const ms = performance.now() - t0
    await c.query('ROLLBACK')
    return { ms, got }
  } finally {
    c.release()
  }
}

const claimers: Record<string, (c: import('pg').PoolClient) => Promise<unknown>> = {
  'claim one': (c) => jobs.claim('load-copy', 2, {}, c),
}
const batch = (jobs as unknown as { claimMany?: (w: string, n: number, o: Record<string, unknown>, c: unknown) => Promise<unknown[]> }).claimMany
if (batch) claimers['claim 16 at once'] = (c) => batch('load-copy', 16, {}, c)

console.log(`${'queue'.padEnd(10)} ${'size'.padStart(8)}  ${Object.keys(claimers).map((k) => k.padStart(18)).join('')}`)
for (const n of sizes) {
  for (const kind of ['running', 'waiting', 'open'] as const) {
    await fill(kind, n)
    const cells: string[] = []
    for (const take of Object.values(claimers)) {
      for (let i = 0; i < 3; i++) await once(take) // warm
      const times: number[] = []
      for (let i = 0; i < 30; i++) {
        const r = await once(take)
        if (!r.got || (Array.isArray(r.got) && !r.got.length)) throw new Error(`${kind} ${n}: the claim found nothing`)
        times.push(r.ms)
      }
      times.sort((a, b) => a - b)
      cells.push(`${times[15]!.toFixed(2)} ms`.padStart(18))
    }
    console.log(`${kind.padEnd(10)} ${n.toLocaleString().padStart(8)}  ${cells.join('')}`)
  }
}
await q(`TRUNCATE jobs`)
if (turnsTable) await q(`TRUNCATE running_turns`)
await closeDb()
