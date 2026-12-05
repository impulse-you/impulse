// What one copy's workers cost the database while there is nothing to do, and how long a job waits from being queued
// to being started. Never point this at production: it only runs on a database whose name contains impulse_load.
//
//   LOAD_DATABASE_URL=<.../impulse_load_x> node --env-file=.env scripts/load/idle.ts [--seconds=20] [--jobs=20]
//
// Idle cost is every statement the copy sends, on every connection it holds (the pool, the leader's, the passes'
// locks, the listening one), over the time given, by kind. The copy's own periodic passes run as they do in production
// (the leader's passes and the heartbeat), but not the passes and per-copy checks other modules add, which would
// call real providers.
// The latency is measured for jobs queued by this copy and, where the code has wakes, by another copy (written and
// announced on a connection of its own).
import { performance } from 'node:perf_hooks'
import pg from 'pg'
const url = process.env.LOAD_DATABASE_URL
if (!url || !/impulse_load/.test(url)) throw new Error('set LOAD_DATABASE_URL to a database whose name contains impulse_load')
process.env.DATABASE_URL = url
process.env.IMPULSE_INITIATIVE = '0'
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
const seconds = Number(arg('seconds') ?? 20)
const count = Number(arg('jobs') ?? 20)

// Counted at the driver, below every connection.
const sent = new Map<string, number>()
let counting = false
const send = pg.Client.prototype.query as (...a: unknown[]) => unknown
pg.Client.prototype.query = function (this: unknown, ...a: unknown[]) {
  if (counting) {
    const text = typeof a[0] === 'string' ? a[0] : String((a[0] as { text?: string })?.text ?? '?')
    const kind = text.replace(/\s+/g, ' ').trim().slice(0, 60)
    sent.set(kind, (sent.get(kind) ?? 0) + 1)
  }
  return send.apply(this, a)
} as typeof pg.Client.prototype.query
const { q, closeDb } = await import('../../src/db/pool.ts')
const { jobs } = await import('../../src/db/repo.ts')
const { copyTicks, ticks } = await import('../../src/ticks.ts')
ticks.splice(0)
const { onJob, stopWorker, workLoop } = await import('../../src/worker.ts')
const wake = await import('../../src/db/wake.ts').catch(() => undefined)
await q(`TRUNCATE jobs`)

const started = new Map<string, number>()
onJob('idle_probe', async (job) => void started.set(job.id, performance.now()))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// The checks every copy makes of its own (capacity, providers' balances) would ask real providers with the .env's
// keys: they go too, after the worker has registered its own.
copyTicks.splice(0)
const loop = workLoop(4)
await sleep(3_000) // settled: the first claim and the first passes are behind it
counting = true
await sleep(seconds * 1000)
counting = false
const total = [...sent.values()].reduce((a, b) => a + b, 0)
console.log(`idle: ${(total / seconds).toFixed(2)} statements a second over ${seconds} s`)
for (const [kind, n] of [...sent].sort((a, b) => b[1] - a[1])) console.log(`  ${(n / seconds).toFixed(2)}/s  ${kind}`)

async function latency(what: string, queue: () => Promise<string>) {
  const waits: number[] = []
  for (let i = 0; i < count; i++) {
    // Spread over the copy's quarter-second turn, as jobs arrive at any moment.
    await sleep(100 + Math.random() * 400)
    const t0 = performance.now()
    const id = await queue()
    while (!started.has(id)) await sleep(1)
    waits.push(started.get(id)! - t0)
  }
  waits.sort((a, b) => a - b)
  const at = (p: number) => waits[Math.min(waits.length - 1, Math.floor(p * waits.length))]!.toFixed(1)
  console.log(`${what}: median ${at(0.5)} ms, p90 ${at(0.9)} ms, max ${at(1)} ms`)
}

await latency('queued here, to started', () => jobs.add('idle_probe', null, {}))
if (wake) {
  const other = new pg.Client({ connectionString: url })
  await other.connect()
  await latency('queued on another copy, to started', async () => {
    const { rows: [r] } = await other.query<{ id: string }>(`INSERT INTO jobs (id, kind, user_id, payload) VALUES (gen_random_uuid()::text, 'idle_probe', NULL, '{}') RETURNING id`)
    await other.query(`SELECT pg_notify($1, '')`, [wake.JOBS_CHANNEL])
    return r!.id
  })
  await other.end()
}
stopWorker()
await loop
await q(`TRUNCATE jobs`)
await closeDb()
